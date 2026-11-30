/**
 * DiscrepancyOrchestrator — loads latest shipment documents and extraction results,
 * runs the deterministic DiscrepancyEngine, enforces idempotency, auto-creates
 * Issue correction tasks, writes AuditLog entries, and appends ShipmentEvent
 * timeline entries.
 */

import { Prisma, PrismaClient } from '@prisma/client';
import { ONESHIP_TWIN_EVENT_TYPES } from './digitalTwin/eventContracts.js';
import {
  buildOneShipDomainEvent,
  fanOutOneShipOutboxEvent,
  persistOneShipOutboxEvent,
} from './digitalTwin/OneShipEventEmitter.js';
import {
  compareShipmentDocuments,
  type ComparisonDocument,
  type DiscrepancyCandidate,
  type DiscrepancySeverity,
  type ExtractedFieldsMap,
  type ShipmentContext,
} from './DiscrepancyEngine.js';

export interface RunShipmentComparisonParams {
  orgId: string;
  shipmentId: string;
  triggeredBy?: string | null;
  triggeredByOrgId?: string | null;
  weightTolerancePercent?: number;
}

export interface CreatedDiscrepancySummary {
  id: string;
  fieldName: string;
  discrepancyType: string;
  severity: string;
  correctionTaskId: string | null;
}

export interface AutoCorrectedDiscrepancySummary {
  id: string;
  fieldName: string;
  discrepancyType: string;
  correctionTaskId: string | null;
}

export interface RunShipmentComparisonResult {
  created: CreatedDiscrepancySummary[];
  autoCorrected: AutoCorrectedDiscrepancySummary[];
  existingCount: number;
  totalOpen: number;
}

const PRIORITY_MAP: Record<DiscrepancySeverity, string> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
};

function sameDocumentIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((id, idx) => id === sortedB[idx]);
}

function asOptionalNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asOptionalString(val: unknown): string | null {
  if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  return null;
}

/**
 * Builds the `ShipmentContext` passed into `DiscrepancyEngine`.
 *
 * `model Location` in `prisma/schema/core.prisma` defines `city`, `state`, `country`,
 * `name`, and `customFieldValues` (no dedicated UN/LOCODE or code column exists on `Location`).
 * We populate `destinationCity` from `shipment.destination.city`, `destinationCountry` from
 * `shipment.destination.country`, and optional `destinationUnLocode` from custom fields
 * (`shipment.customFieldValues.destinationUnLocode` or `destination.customFieldValues.unLocode`).
 * `DiscrepancyEngine` prefers these structured fields over `Location.name` whenever present.
 */
function buildShipmentContext(shipment: {
  reference: string;
  pickupDate?: Date | null;
  deliveryDate?: Date | null;
  customFieldValues?: unknown;
  customer?: { name: string } | null;
  origin?: { name: string; city?: string | null; state?: string | null; country?: string | null; customFieldValues?: unknown } | null;
  destination?: { name: string; city?: string | null; state?: string | null; country?: string | null; customFieldValues?: unknown } | null;
}): ShipmentContext {
  const cf =
    shipment.customFieldValues && typeof shipment.customFieldValues === 'object'
      ? (shipment.customFieldValues as Record<string, unknown>)
      : {};
  const destCf =
    shipment.destination?.customFieldValues && typeof shipment.destination.customFieldValues === 'object'
      ? (shipment.destination.customFieldValues as Record<string, unknown>)
      : {};

  return {
    reference: shipment.reference ?? null,
    exporter: asOptionalString(cf.exporter),
    consignee: asOptionalString(cf.consignee) ?? shipment.customer?.name ?? null,
    destination: asOptionalString(cf.destination) ?? shipment.destination?.name ?? null,
    destinationCity: asOptionalString(cf.destinationCity) ?? asOptionalString(shipment.destination?.city),
    destinationCountry: asOptionalString(cf.destinationCountry) ?? asOptionalString(shipment.destination?.country),
    destinationUnLocode: asOptionalString(cf.destinationUnLocode) ?? asOptionalString(destCf.unLocode),
    originCountry: asOptionalString(cf.originCountry) ?? asOptionalString(shipment.origin?.country),
    quantity: asOptionalNumber(cf.quantity),
    currency: asOptionalString(cf.currency),
    declaredValue: asOptionalNumber(cf.declaredValue),
    grossWeight: asOptionalNumber(cf.grossWeight),
    netWeight: asOptionalNumber(cf.netWeight),
    pickupDate: shipment.pickupDate ?? null,
    deliveryDate: shipment.deliveryDate ?? null,
  };
}

function discrepancyKey(fieldName: string, discrepancyType: string): string {
  return `${fieldName}::${discrepancyType}`;
}

function isDuplicateDiscrepancy(
  existing: {
    fieldName: string;
    discrepancyType: string;
    documentIds: string[];
    reviewStatus: string;
    valueA: string | null;
    valueB: string | null;
    valueShipment: string | null;
  },
  candidate: DiscrepancyCandidate,
): boolean {
  if (existing.fieldName !== candidate.fieldName) return false;
  if (existing.discrepancyType !== candidate.discrepancyType) return false;

  // Any active (OPEN or ACKNOWLEDGED) discrepancy for the same (fieldName, discrepancyType)
  // prevents duplicates even across newly uploaded document versions.
  if (existing.reviewStatus === 'OPEN' || existing.reviewStatus === 'ACKNOWLEDGED') {
    return true;
  }

  if (!sameDocumentIds(existing.documentIds, candidate.documentIds)) return false;

  return (
    existing.valueA === candidate.valueA &&
    existing.valueB === candidate.valueB &&
    existing.valueShipment === candidate.valueShipment
  );
}

export async function runShipmentComparison(
  prisma: PrismaClient,
  params: RunShipmentComparisonParams,
): Promise<RunShipmentComparisonResult> {
  const { orgId, shipmentId, triggeredBy = null, triggeredByOrgId = null, weightTolerancePercent } = params;

  const shipment = await prisma.shipment.findFirst({
    where: { id: shipmentId, orgId },
    include: {
      customer: true,
      origin: true,
      destination: true,
    },
  });

  if (!shipment) {
    return { created: [], autoCorrected: [], existingCount: 0, totalOpen: 0 };
  }

  const latestVersions = await prisma.documentVersion.findMany({
    where: {
      orgId,
      shipmentId,
      isLatest: true,
    },
    include: {
      extractionResults: {
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  // Select the latest DocumentVersion per documentType that has an extraction result
  const docsByType = new Map<string, ComparisonDocument>();
  let fallbackOrgId: string | null = triggeredByOrgId;

  for (const version of latestVersions) {
    const latestExtraction = version.extractionResults?.[0];
    if (!latestExtraction) continue;

    if (!fallbackOrgId && version.uploadedByOrgId) {
      fallbackOrgId = version.uploadedByOrgId;
    }

    if (!docsByType.has(version.documentType)) {
      const rawFields =
        latestExtraction.fields && typeof latestExtraction.fields === 'object'
          ? (latestExtraction.fields as unknown as ExtractedFieldsMap)
          : {};
      docsByType.set(version.documentType, {
        documentVersionId: version.id,
        documentType: version.documentType,
        fields: rawFields,
        uploadedByOrgId: version.uploadedByOrgId,
      });
    }
  }

  const documents = Array.from(docsByType.values());
  if (documents.length === 0) {
    const existingOpen = await prisma.documentDiscrepancy.count({
      where: { orgId, shipmentId, reviewStatus: 'OPEN' },
    });
    return { created: [], autoCorrected: [], existingCount: 0, totalOpen: existingOpen };
  }

  const shipmentContext = buildShipmentContext(shipment);
  const candidates = compareShipmentDocuments({
    documents,
    shipment: shipmentContext,
    weightTolerancePercent,
  });

  let assigneeName: string | null = null;
  if (fallbackOrgId) {
    const org = await prisma.organization.findUnique({
      where: { id: fallbackOrgId },
      select: { name: true },
    });
    assigneeName = org?.name ?? null;
  }

  const existingDiscrepancies = await prisma.documentDiscrepancy.findMany({
    where: { orgId, shipmentId },
  });

  // Auto-resolve any OPEN or ACKNOWLEDGED discrepancy whose (fieldName, discrepancyType)
  // is no longer present in the newly computed candidates for the latest document versions.
  const activeCandidateKeys = new Set(
    candidates.map((c) => discrepancyKey(c.fieldName, c.discrepancyType)),
  );
  const autoCorrected: AutoCorrectedDiscrepancySummary[] = [];
  const resolver = triggeredBy ?? 'system';

  for (const existing of existingDiscrepancies) {
    if (existing.reviewStatus !== 'OPEN' && existing.reviewStatus !== 'ACKNOWLEDGED') {
      continue;
    }

    const key = discrepancyKey(existing.fieldName, existing.discrepancyType);
    if (activeCandidateKeys.has(key)) {
      continue;
    }

    const now = new Date();
    const description = `Discrepancy on ${existing.fieldName} (${existing.discrepancyType}) auto-resolved after corrected document version upload`;

    const autoResolveEvt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_UPDATED,
      orgId,
      shipmentId,
      sourceRevision: `discrepancy:${existing.id}:CORRECTED:${now.toISOString()}`,
      actorId: triggeredBy ?? null,
      source: 'system',
      payload: {
        discrepancyId: existing.id,
        fieldName: existing.fieldName,
        reviewStatus: 'CORRECTED',
        autoResolved: true,
      },
    });

    const autoResolvePersisted = await prisma.$transaction(async (tx) => {
      await tx.documentDiscrepancy.update({
        where: { id: existing.id, orgId },
        data: {
          reviewStatus: 'CORRECTED',
          resolvedBy: resolver,
          resolvedAt: now,
        },
      });

      if (existing.correctionTaskId) {
        await tx.issue.updateMany({
          where: { id: existing.correctionTaskId, orgId },
          data: {
            status: 'resolved',
            resolvedAt: now,
            resolvedBy: resolver,
            resolution: 'Auto-resolved after corrected document version upload',
          },
        });
      }

      await tx.auditLog.create({
        data: {
          orgId,
          entityType: 'document_discrepancy',
          entityId: existing.id,
          action: 'discrepancy.auto_corrected',
          description,
          userId: triggeredBy,
          changes: {
            shipmentId,
            fieldName: existing.fieldName,
            discrepancyType: existing.discrepancyType,
            previousStatus: existing.reviewStatus,
            reviewStatus: 'CORRECTED',
            correctionTaskId: existing.correctionTaskId,
            autoResolved: true,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'oneship.discrepancy_resolved',
          description,
          source: 'system',
          eventTime: now,
          rawPayload: {
            discrepancyId: existing.id,
            fieldName: existing.fieldName,
            reviewStatus: 'CORRECTED',
            correctionTaskId: existing.correctionTaskId,
            autoResolved: true,
          } as Prisma.InputJsonValue,
        },
      });

      return persistOneShipOutboxEvent(tx, autoResolveEvt);
    });
    await fanOutOneShipOutboxEvent(autoResolveEvt, autoResolvePersisted, prisma);

    existing.reviewStatus = 'CORRECTED';
    existing.resolvedBy = resolver;
    existing.resolvedAt = now;
    autoCorrected.push({
      id: existing.id,
      fieldName: existing.fieldName,
      discrepancyType: existing.discrepancyType,
      correctionTaskId: existing.correctionTaskId,
    });
  }

  const created: CreatedDiscrepancySummary[] = [];
  let existingCount = 0;

  for (const candidate of candidates) {
    const alreadyExists = existingDiscrepancies.some((existing) =>
      isDuplicateDiscrepancy(existing, candidate),
    );

    if (alreadyExists) {
      existingCount++;
      continue;
    }

    const priority = PRIORITY_MAP[candidate.severity] ?? 'medium';
    const issueTitle = `[OneShip Discrepancy] ${candidate.fieldName} mismatch on ${shipment.reference}`;
    const issueDescription = candidate.recommendedAction
      ? `${candidate.explanation}\n\nRecommended Action: ${candidate.recommendedAction}`
      : candidate.explanation;

    const result = await prisma.$transaction(async (tx) => {
      const issue = await tx.issue.create({
        data: {
          orgId,
          title: issueTitle,
          description: issueDescription,
          status: 'open',
          priority,
          category: 'compliance',
          sourceEntityType: 'shipment',
          sourceEntityId: shipmentId,
          assigneeName,
        },
      });

      const discrepancy = await tx.documentDiscrepancy.create({
        data: {
          orgId,
          shipmentId,
          documentIds: candidate.documentIds,
          fieldName: candidate.fieldName,
          discrepancyType: candidate.discrepancyType,
          valueA: candidate.valueA,
          valueB: candidate.valueB,
          valueShipment: candidate.valueShipment,
          severity: candidate.severity,
          explanation: candidate.explanation,
          recommendedAction: candidate.recommendedAction,
          reviewStatus: 'OPEN',
          correctionTaskId: issue.id,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId,
          entityType: 'document_discrepancy',
          entityId: discrepancy.id,
          action: 'discrepancy.detected',
          description: `[${candidate.severity}] ${candidate.explanation}`,
          userId: triggeredBy,
          changes: {
            fieldName: candidate.fieldName,
            discrepancyType: candidate.discrepancyType,
            severity: candidate.severity,
            valueA: candidate.valueA,
            valueB: candidate.valueB,
            valueShipment: candidate.valueShipment,
            correctionTaskId: issue.id,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'oneship.discrepancy_detected',
          description: `[${candidate.severity}] ${candidate.fieldName}: ${candidate.explanation}`,
          source: 'system',
          eventTime: new Date(),
          rawPayload: {
            discrepancyId: discrepancy.id,
            fieldName: candidate.fieldName,
            severity: candidate.severity,
            correctionTaskId: issue.id,
            valueA: candidate.valueA,
            valueB: candidate.valueB,
          } as Prisma.InputJsonValue,
        },
      });

      const discEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_DETECTED,
        orgId,
        shipmentId,
        sourceRevision: `discrepancy:${discrepancy.id}:OPEN`,
        actorId: triggeredBy ?? null,
        source: 'system',
        payload: {
          discrepancyId: discrepancy.id,
          fieldName: candidate.fieldName,
          discrepancyType: candidate.discrepancyType,
          severity: candidate.severity,
          correctionTaskId: issue.id,
        },
      });
      const discEvtPersisted = await persistOneShipOutboxEvent(tx, discEvt);

      return { discrepancy, issue, discEvt, discEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(result.discEvt, result.discEvtPersisted, prisma);

    existingDiscrepancies.push(result.discrepancy);
    created.push({
      id: result.discrepancy.id,
      fieldName: result.discrepancy.fieldName,
      discrepancyType: result.discrepancy.discrepancyType,
      severity: result.discrepancy.severity,
      correctionTaskId: result.discrepancy.correctionTaskId,
    });
  }

  const totalOpen = existingDiscrepancies.filter((d) => d.reviewStatus === 'OPEN').length;

  return {
    created,
    autoCorrected,
    existingCount,
    totalOpen,
  };
}
