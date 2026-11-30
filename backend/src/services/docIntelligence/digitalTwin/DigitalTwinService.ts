import type { Prisma, PrismaClient } from '@prisma/client';
import { extractDocumentSha256 } from '../../../routes/oneshipDocuments.js';
import {
  buildShipmentDigitalTwin,
  computeTwinStructuralDiff,
  TWIN_SCHEMA_VERSION,
  type CanonicalDigitalTwinPayload,
  type TwinBuilderInput,
  type TwinStructuralDiff,
} from './DigitalTwinBuilder.js';

/**
 * DigitalTwinService — Stateful orchestration around pure `DigitalTwinBuilder`.
 *
 * Guarantees:
 * - Never mutates authoritative business records (Shipment, DocumentVersion,
 *   ComplianceSnapshot, Issue, etc.).
 * - Persists ONLY canonical (unredacted) state into `ShipmentDigitalTwinState`
 *   and append-only `ShipmentTwinCheckpoint`.
 * - Optimistic concurrency control via atomic `updateMany({ where: { shipmentId, orgId, twinVersion } })`.
 * - Protects against stale concurrent builds (`built.lastSourceUpdatedAt < existing.lastSourceUpdatedAt`).
 * - Idempotent reconciliation: unchanged `stateHashSha256` never creates duplicate checkpoints.
 * - Exposes `projectedAt` (last successful projection) and `lastSourceUpdatedAt` (source freshness) separately.
 */

const CHECKPOINT_RETENTION_YEARS = 7;
const MAX_CAS_RETRIES = 3;

export class DigitalTwinNotFoundError extends Error {
  public readonly statusCode = 404;
  constructor(message = 'Shipment not found') {
    super(message);
    this.name = 'DigitalTwinNotFoundError';
  }
}

export class DigitalTwinConcurrencyError extends Error {
  public readonly statusCode = 409;
  constructor(message = 'Concurrent Digital Twin projection update conflict; please retry') {
    super(message);
    this.name = 'DigitalTwinConcurrencyError';
  }
}

export interface ProjectTwinOptions {
  triggerEventType: string;
  triggerEventId?: string | null;
  actorId?: string | null;
  correlationId?: string | null;
  maxRetries?: number;
  now?: Date;
}

export interface DigitalTwinRecordView {
  shipmentId: string;
  orgId: string;
  twinVersion: number;
  twinSchemaVersion: string;
  stateHashSha256: string;
  lastEventId: string | null;
  lastTriggerType: string | null;
  projectedAt: string;
  lastSourceUpdatedAt: string | null;
  isStale: boolean;
  canonicalState: CanonicalDigitalTwinPayload;
}

export interface ReconcileTwinResult {
  record: DigitalTwinRecordView;
  createdCheckpoint: boolean;
  idempotentNoOp: boolean;
  staleRejected: boolean;
  previousVersion: number | null;
}

function isUniqueConstraintError(err: unknown): boolean {
  const code = (err as any)?.code;
  return code === 'P2002';
}

function addYears(base: Date, years: number): Date {
  const out = new Date(base.getTime());
  out.setUTCFullYear(out.getUTCFullYear() + years);
  return out;
}

export async function loadAuthoritativeTwinInput(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
): Promise<TwinBuilderInput | null> {
  const shipment = await prisma.shipment.findFirst({
    where: { id: shipmentId, orgId: ownerOrgId },
    include: {
      origin: { select: { name: true, city: true, country: true } },
      destination: { select: { name: true, city: true, country: true } },
      externalReferences: { orderBy: { createdAt: 'asc' } },
      partners: { orderBy: { createdAt: 'asc' } },
    },
  });

  if (!shipment) return null;

  const participantOrgIds = Array.from(
    new Set([ownerOrgId, ...shipment.partners.map((p) => p.partnerOrgId)]),
  );

  const [
    orgs,
    users,
    documentVersions,
    discrepancies,
    tasks,
    complianceSnapshots,
    complianceOverrides,
    events,
    integrationEvents,
    auditLogs,
  ] = await Promise.all([
    prisma.organization.findMany({
      where: { id: { in: participantOrgIds } },
      select: { id: true, name: true },
    }),
    prisma.user?.findMany
      ? prisma.user.findMany({
          where: { organizationId: { in: participantOrgIds }, active: true },
          select: { id: true, organizationId: true, email: true, firstName: true, lastName: true },
        })
      : Promise.resolve([]),
    prisma.documentVersion.findMany({
      where: { orgId: ownerOrgId, shipmentId },
      include: {
        attachment: { select: { fileName: true, description: true } },
        processingJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } },
        extractionResults: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: [{ createdAt: 'asc' }],
    }),
    prisma.documentDiscrepancy.findMany({
      where: { orgId: ownerOrgId, shipmentId },
      orderBy: [{ createdAt: 'asc' }],
    }),
    prisma.issue.findMany({
      where: { orgId: ownerOrgId, sourceEntityType: 'shipment', sourceEntityId: shipmentId },
      orderBy: [{ createdAt: 'asc' }],
    }),
    prisma.shipmentComplianceSnapshot.findMany({
      where: { orgId: ownerOrgId, shipmentId },
      select: {
        id: true,
        rulePackId: true,
        rulePackVersion: true,
        evaluatorVersion: true,
        overallStatus: true,
        complianceScore: true,
        evaluatedAt: true,
      },
      orderBy: [{ evaluatedAt: 'desc' }],
    }),
    prisma.complianceFindingOverride.findMany({
      where: { orgId: ownerOrgId, shipmentId },
      orderBy: [{ createdAt: 'desc' }],
    }),
    prisma.shipmentEvent.findMany({
      where: { shipmentId, shipment: { orgId: ownerOrgId } },
      orderBy: [{ eventTime: 'desc' }],
      take: 100,
    }),
    prisma.integrationEvent.findMany({
      where: { orgId: ownerOrgId, shipmentId },
      select: { id: true, source: true, eventType: true, status: true, receivedAt: true },
      orderBy: [{ receivedAt: 'desc' }],
      take: 50,
    }),
    prisma.auditLog.findMany({
      where: {
        orgId: ownerOrgId,
        OR: [
          { entityType: 'shipment', entityId: shipmentId },
          { changes: { path: ['shipmentId'], equals: shipmentId } },
        ],
      },
      select: { id: true, action: true, entityType: true, entityId: true, userId: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }],
      take: 50,
    }),
  ]);

  const orgNameById = new Map(orgs.map((o) => [o.id, o.name]));

  return {
    shipment: {
      id: shipment.id,
      orgId: shipment.orgId,
      reference: shipment.reference,
      status: shipment.status,
      createdAt: shipment.createdAt,
      updatedAt: shipment.updatedAt,
      pickupDate: shipment.pickupDate,
      deliveryDate: shipment.deliveryDate,
      trackingNumber: shipment.trackingNumber,
      origin: shipment.origin,
      destination: shipment.destination,
    },
    ownerOrgName: orgNameById.get(ownerOrgId) ?? null,
    externalReferences: shipment.externalReferences.map((r) => ({
      id: r.id,
      refType: r.refType,
      refValue: r.refValue,
      source: r.source,
      createdAt: r.createdAt,
    })),
    partners: shipment.partners.map((p) => ({
      id: p.id,
      partnerOrgId: p.partnerOrgId,
      partnerOrgName: orgNameById.get(p.partnerOrgId) ?? null,
      partnerRole: p.partnerRole,
      status: p.status,
      invitedEmail: p.invitedEmail,
      acceptedAt: p.acceptedAt,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })),
    authorizedUsers: users.map((u) => ({
      id: u.id,
      organizationId: u.organizationId,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
    })),
    documentVersions: documentVersions.map((d) => {
      const latestEx = d.extractionResults?.[0] ?? null;
      return {
        id: d.id,
        documentGroupId: d.documentGroupId,
        documentType: d.documentType,
        version: d.version,
        isLatest: d.isLatest,
        uploadedByOrgId: d.uploadedByOrgId,
        uploadedBy: d.uploadedBy,
        approvalStatus: d.approvalStatus,
        approvedBy: d.approvedBy,
        approvedAt: d.approvedAt,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        fileName: d.attachment?.fileName ?? null,
        sha256: extractDocumentSha256(d.attachment?.description),
        latestJobStatus: d.processingJobs?.[0]?.status ?? null,
        extraction: latestEx
          ? {
              id: latestEx.id,
              schemaVersion: latestEx.schemaVersion,
              fields: (latestEx.fields ?? {}) as Record<string, unknown>,
              warnings: Array.isArray(latestEx.warnings) ? (latestEx.warnings as unknown[]) : [],
              model: latestEx.model,
              isCachedFallback: latestEx.isCachedFallback,
              verificationStatus: latestEx.verificationStatus,
              verifiedBy: latestEx.verifiedBy,
              verifiedAt: latestEx.verifiedAt,
              updatedAt: latestEx.updatedAt,
            }
          : null,
      };
    }),
    discrepancies: discrepancies.map((d) => ({
      id: d.id,
      documentIds: d.documentIds,
      fieldName: d.fieldName,
      discrepancyType: d.discrepancyType,
      valueA: d.valueA,
      valueB: d.valueB,
      valueShipment: d.valueShipment,
      severity: d.severity,
      explanation: d.explanation,
      recommendedAction: d.recommendedAction,
      reviewStatus: d.reviewStatus,
      correctionTaskId: d.correctionTaskId,
      resolvedBy: d.resolvedBy,
      resolvedAt: d.resolvedAt,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    })),
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      assigneeName: t.assigneeName,
      assigneeId: t.assigneeId,
      dueDate: (t as any).dueDate ?? null,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    })),
    complianceSnapshots,
    complianceOverrides: complianceOverrides.map((ov) => ({
      id: ov.id,
      ruleId: ov.ruleId,
      ruleVersion: ov.ruleVersion,
      overrideDecision: ov.overrideDecision,
      justification: ov.justification,
      reviewerId: ov.reviewerId,
      reviewerRole: ov.reviewerRole,
      createdAt: ov.createdAt instanceof Date ? ov.createdAt.toISOString() : String(ov.createdAt),
      expiresAt: ov.expiresAt instanceof Date ? ov.expiresAt.toISOString() : (ov.expiresAt ?? null),
    })),
    events: events.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      description: e.description,
      source: e.source ?? 'system',
      eventTime: e.eventTime,
      createdAt: (e as any).createdAt ?? e.eventTime,
      address: e.address,
      rawPayload: (e.rawPayload ?? null) as Record<string, unknown> | null,
    })),
    integrationEvents,
    auditLogs,
  };
}

/**
 * Lightweight freshness probe across ALL 12 projected authoritative sources.
 * Uses indexed single-row `findFirst` queries (zero full-table scans) and probes
 * `ShipmentEvent.createdAt` (persistence time) in addition to `eventTime` so
 * backdated webhook events are never missed.
 */
export async function detectStaleProjection(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
  projectedSourceUpdatedAt: Date | null,
): Promise<{ isStale: boolean; latestAuthoritativeUpdatedAt: Date | null }> {
  const [
    shipment,
    latestPartner,
    latestDoc,
    latestExtraction,
    latestExtRef,
    latestDisc,
    latestSnap,
    latestOv,
    latestTask,
    latestEvtByCreated,
    latestEvtByTime,
    latestIntegrationEvt,
    latestAudit,
  ] = await Promise.all([
    prisma.shipment.findFirst({
      where: { id: shipmentId, orgId: ownerOrgId },
      select: { updatedAt: true },
    }),
    prisma.shipmentPartner?.findFirst
      ? prisma.shipmentPartner.findFirst({
          where: { orgId: ownerOrgId, shipmentId },
          orderBy: { updatedAt: 'desc' },
          select: { updatedAt: true },
        })
      : Promise.resolve(null),
    prisma.documentVersion.findFirst({
      where: { orgId: ownerOrgId, shipmentId },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.documentExtractionResult?.findFirst
      ? prisma.documentExtractionResult.findFirst({
          where: { orgId: ownerOrgId, shipmentId },
          orderBy: { updatedAt: 'desc' },
          select: { updatedAt: true },
        })
      : Promise.resolve(null),
    prisma.shipmentExternalReference?.findFirst
      ? prisma.shipmentExternalReference.findFirst({
          where: { orgId: ownerOrgId, shipmentId },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        })
      : Promise.resolve(null),
    prisma.documentDiscrepancy.findFirst({
      where: { orgId: ownerOrgId, shipmentId },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.shipmentComplianceSnapshot.findFirst({
      where: { orgId: ownerOrgId, shipmentId },
      orderBy: { evaluatedAt: 'desc' },
      select: { evaluatedAt: true },
    }),
    prisma.complianceFindingOverride.findFirst({
      where: { orgId: ownerOrgId, shipmentId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    prisma.issue.findFirst({
      where: { orgId: ownerOrgId, sourceEntityType: 'shipment', sourceEntityId: shipmentId },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.shipmentEvent.findFirst({
      where: { shipmentId, shipment: { orgId: ownerOrgId } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    prisma.shipmentEvent.findFirst({
      where: { shipmentId, shipment: { orgId: ownerOrgId } },
      orderBy: { eventTime: 'desc' },
      select: { eventTime: true },
    }),
    prisma.integrationEvent?.findFirst
      ? prisma.integrationEvent.findFirst({
          where: { orgId: ownerOrgId, shipmentId },
          orderBy: { receivedAt: 'desc' },
          select: { receivedAt: true },
        })
      : Promise.resolve(null),
    prisma.auditLog?.findFirst
      ? prisma.auditLog.findFirst({
          where: {
            orgId: ownerOrgId,
            OR: [
              { entityType: 'shipment', entityId: shipmentId },
              { changes: { path: ['shipmentId'], equals: shipmentId } },
            ],
          },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        })
      : Promise.resolve(null),
  ]);

  const candidates = [
    shipment?.updatedAt,
    latestPartner?.updatedAt,
    latestDoc?.updatedAt,
    latestExtraction?.updatedAt,
    latestExtRef?.createdAt,
    latestDisc?.updatedAt,
    latestSnap?.evaluatedAt,
    latestOv?.createdAt,
    latestTask?.updatedAt,
    latestEvtByCreated?.createdAt,
    latestEvtByTime?.eventTime,
    latestIntegrationEvt?.receivedAt,
    latestAudit?.createdAt,
  ].filter((d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()));

  if (candidates.length === 0) {
    return { isStale: false, latestAuthoritativeUpdatedAt: null };
  }

  const latestMs = Math.max(...candidates.map((d) => d.getTime()));
  const latestDate = new Date(latestMs);
  const projectedMs = projectedSourceUpdatedAt ? projectedSourceUpdatedAt.getTime() : -1;

  return {
    isStale: latestMs > projectedMs,
    latestAuthoritativeUpdatedAt: latestDate,
  };
}

function toRecordView(
  row: {
    shipmentId: string;
    orgId: string;
    twinVersion: number;
    twinSchemaVersion: string;
    stateHashSha256: string;
    lastEventId: string | null;
    lastTriggerType: string | null;
    projectedAt: Date;
    lastSourceUpdatedAt: Date | null;
    stateJson: unknown;
  },
  isStale: boolean,
): DigitalTwinRecordView {
  return {
    shipmentId: row.shipmentId,
    orgId: row.orgId,
    twinVersion: row.twinVersion,
    twinSchemaVersion: row.twinSchemaVersion,
    stateHashSha256: row.stateHashSha256,
    lastEventId: row.lastEventId,
    lastTriggerType: row.lastTriggerType,
    projectedAt: row.projectedAt.toISOString(),
    lastSourceUpdatedAt: row.lastSourceUpdatedAt ? row.lastSourceUpdatedAt.toISOString() : null,
    isStale,
    canonicalState: row.stateJson as CanonicalDigitalTwinPayload,
  };
}

/**
 * Rebuilds the canonical Digital Twin from authoritative records and persists
 * using optimistic CAS on `twinVersion`, appending an immutable `ShipmentTwinCheckpoint`
 * ONLY when `stateHashSha256` changed.
 */
export async function reconcileShipmentDigitalTwin(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
  options: ProjectTwinOptions,
): Promise<ReconcileTwinResult> {
  const maxRetries = Math.max(1, options.maxRetries ?? MAX_CAS_RETRIES);
  const now = options.now ?? new Date();

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const input = await loadAuthoritativeTwinInput(prisma, ownerOrgId, shipmentId);
    if (!input) {
      throw new DigitalTwinNotFoundError(`Shipment ${shipmentId} not found`);
    }

    const built = buildShipmentDigitalTwin(input);
    const existing = await prisma.shipmentDigitalTwinState.findFirst({
      where: { shipmentId, orgId: ownerOrgId },
    });

    // Stale concurrent worker protection: never overwrite a newer authoritative projection with older source state
    if (
      existing?.lastSourceUpdatedAt &&
      built.lastSourceUpdatedAt &&
      built.lastSourceUpdatedAt.getTime() < existing.lastSourceUpdatedAt.getTime()
    ) {
      return {
        record: toRecordView(existing, false),
        createdCheckpoint: false,
        idempotentNoOp: false,
        staleRejected: true,
        previousVersion: existing.twinVersion,
      };
    }

    // Idempotent no-op when canonical state hash is unchanged
    if (existing && existing.stateHashSha256 === built.stateHashSha256) {
      const touched = await prisma.shipmentDigitalTwinState.updateMany({
        where: { shipmentId, orgId: ownerOrgId, twinVersion: existing.twinVersion },
        data: { projectedAt: now },
      });
      if (touched.count === 0) {
        if (attempt < maxRetries) continue;
        throw new DigitalTwinConcurrencyError();
      }
      return {
        record: toRecordView({ ...existing, projectedAt: now }, false),
        createdCheckpoint: false,
        idempotentNoOp: true,
        staleRejected: false,
        previousVersion: existing.twinVersion,
      };
    }

    const provenanceJson = {
      triggerEventType: options.triggerEventType,
      triggerEventId: options.triggerEventId ?? null,
      actorId: options.actorId ?? null,
      correlationId: options.correlationId ?? null,
      lastSourceUpdatedAt: built.lastSourceUpdatedAt ? built.lastSourceUpdatedAt.toISOString() : null,
      projectedAt: now.toISOString(),
    };

    try {
      if (!existing) {
        // Initial lazy build (twinVersion = 1)
        const created = await prisma.$transaction(async (tx) => {
          const stateRow = await tx.shipmentDigitalTwinState.create({
            data: {
              shipmentId,
              orgId: ownerOrgId,
              twinVersion: 1,
              twinSchemaVersion: TWIN_SCHEMA_VERSION,
              stateHashSha256: built.stateHashSha256,
              lastEventId: options.triggerEventId ?? null,
              lastTriggerType: options.triggerEventType,
              lastSourceUpdatedAt: built.lastSourceUpdatedAt,
              projectedAt: now,
              stateJson: built.payload as unknown as Prisma.InputJsonValue,
            },
          });

          await tx.shipmentTwinCheckpoint.create({
            data: {
              orgId: ownerOrgId,
              shipmentId,
              twinVersion: 1,
              twinSchemaVersion: TWIN_SCHEMA_VERSION,
              triggerEventId: options.triggerEventId ?? null,
              triggerEventType: options.triggerEventType,
              provenanceJson: provenanceJson as unknown as Prisma.InputJsonValue,
              stateHashSha256: built.stateHashSha256,
              stateJson: built.payload as unknown as Prisma.InputJsonValue,
              diffFromPrevJson: null as unknown as Prisma.InputJsonValue,
              retentionUntil: addYears(now, CHECKPOINT_RETENTION_YEARS),
            },
          });

          return stateRow;
        });

        return {
          record: toRecordView(created, false),
          createdCheckpoint: true,
          idempotentNoOp: false,
          staleRejected: false,
          previousVersion: null,
        };
      }

      // Optimistic CAS update (twinVersion -> twinVersion + 1)
      const nextVersion = existing.twinVersion + 1;
      const diff = computeTwinStructuralDiff(
        existing.twinVersion,
        existing.stateJson as unknown as CanonicalDigitalTwinPayload,
        nextVersion,
        built.payload,
      );

      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.shipmentDigitalTwinState.updateMany({
          where: {
            shipmentId,
            orgId: ownerOrgId,
            twinVersion: existing.twinVersion,
          },
          data: {
            twinVersion: nextVersion,
            twinSchemaVersion: TWIN_SCHEMA_VERSION,
            stateHashSha256: built.stateHashSha256,
            lastEventId: options.triggerEventId ?? null,
            lastTriggerType: options.triggerEventType,
            lastSourceUpdatedAt: built.lastSourceUpdatedAt,
            projectedAt: now,
            stateJson: built.payload as unknown as Prisma.InputJsonValue,
          },
        });

        if (claimed.count === 0) {
          return null;
        }

        await tx.shipmentTwinCheckpoint.create({
          data: {
            orgId: ownerOrgId,
            shipmentId,
            twinVersion: nextVersion,
            twinSchemaVersion: TWIN_SCHEMA_VERSION,
            triggerEventId: options.triggerEventId ?? null,
            triggerEventType: options.triggerEventType,
            provenanceJson: provenanceJson as unknown as Prisma.InputJsonValue,
            stateHashSha256: built.stateHashSha256,
            stateJson: built.payload as unknown as Prisma.InputJsonValue,
            diffFromPrevJson: diff as unknown as Prisma.InputJsonValue,
            retentionUntil: addYears(now, CHECKPOINT_RETENTION_YEARS),
          },
        });

        return {
          ...existing,
          twinVersion: nextVersion,
          twinSchemaVersion: TWIN_SCHEMA_VERSION,
          stateHashSha256: built.stateHashSha256,
          lastEventId: options.triggerEventId ?? null,
          lastTriggerType: options.triggerEventType,
          lastSourceUpdatedAt: built.lastSourceUpdatedAt,
          projectedAt: now,
          stateJson: built.payload,
        };
      });

      if (!updated) {
        if (attempt < maxRetries) continue;
        throw new DigitalTwinConcurrencyError();
      }

      return {
        record: toRecordView(updated, false),
        createdCheckpoint: true,
        idempotentNoOp: false,
        staleRejected: false,
        previousVersion: existing.twinVersion,
      };
    } catch (err) {
      if (isUniqueConstraintError(err) && attempt < maxRetries) {
        continue;
      }
      if (isUniqueConstraintError(err)) {
        throw new DigitalTwinConcurrencyError();
      }
      throw err;
    }
  }

  throw new DigitalTwinConcurrencyError();
}

/**
 * Retrieves the canonical Digital Twin state for a shipment, lazily building it
 * on first access if no projection exists yet, and reporting staleness separately.
 */
export async function getOrBuildDigitalTwin(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
  actorId?: string | null,
): Promise<DigitalTwinRecordView> {
  const existing = await prisma.shipmentDigitalTwinState.findFirst({
    where: { shipmentId, orgId: ownerOrgId },
  });

  if (!existing) {
    const built = await reconcileShipmentDigitalTwin(prisma, ownerOrgId, shipmentId, {
      triggerEventType: 'twin.lazy_build',
      actorId: actorId ?? null,
    });
    return built.record;
  }

  const { isStale } = await detectStaleProjection(
    prisma,
    ownerOrgId,
    shipmentId,
    existing.lastSourceUpdatedAt,
  );

  return toRecordView(existing, isStale);
}

export async function listTwinCheckpoints(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
  options: { limit: number; cursorVersion?: number },
) {
  const safeLimit = Math.max(1, Math.min(100, options.limit));
  const rows = await prisma.shipmentTwinCheckpoint.findMany({
    where: {
      orgId: ownerOrgId,
      shipmentId,
      ...(options.cursorVersion !== undefined ? { twinVersion: { lt: options.cursorVersion } } : {}),
    },
    select: {
      id: true,
      shipmentId: true,
      twinVersion: true,
      twinSchemaVersion: true,
      triggerEventId: true,
      triggerEventType: true,
      provenanceJson: true,
      stateHashSha256: true,
      diffFromPrevJson: true,
      retentionUntil: true,
      createdAt: true,
    },
    orderBy: [{ twinVersion: 'desc' }],
    take: safeLimit + 1,
  });

  const hasMore = rows.length > safeLimit;
  const items = hasMore ? rows.slice(0, safeLimit) : rows;
  const nextCursorVersion = hasMore ? items[items.length - 1].twinVersion : null;

  return {
    items,
    hasMore,
    nextCursorVersion,
  };
}

export async function getTwinCheckpointByVersion(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
  twinVersion: number,
) {
  return prisma.shipmentTwinCheckpoint.findFirst({
    where: { orgId: ownerOrgId, shipmentId, twinVersion },
  });
}

export async function diffTwinCheckpoints(
  prisma: PrismaClient,
  ownerOrgId: string,
  shipmentId: string,
  fromVersion: number,
  toVersion: number,
): Promise<TwinStructuralDiff | null> {
  const [fromCp, toCp] = await Promise.all([
    prisma.shipmentTwinCheckpoint.findFirst({
      where: { orgId: ownerOrgId, shipmentId, twinVersion: fromVersion },
    }),
    prisma.shipmentTwinCheckpoint.findFirst({
      where: { orgId: ownerOrgId, shipmentId, twinVersion: toVersion },
    }),
  ]);

  if (!fromCp || !toCp) return null;

  return computeTwinStructuralDiff(
    fromCp.twinVersion,
    fromCp.stateJson as unknown as CanonicalDigitalTwinPayload,
    toCp.twinVersion,
    toCp.stateJson as unknown as CanonicalDigitalTwinPayload,
  );
}
