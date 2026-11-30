import { createHash } from 'node:crypto';
import {
  evaluatePhase4Compliance,
  type ComplianceOverrideReference,
} from '../compliance/ComplianceEvaluator.js';
import { normalizeCountryIso2 } from '../compliance/referenceData.js';
import { assessShipmentReadiness } from '../ReadinessEngine.js';
import { assessShipmentSla } from '../SlaEscalationEngine.js';

/**
 * Pure, deterministic OneShip Phase 5 Shipment Digital Twin Builder.
 *
 * Guarantees:
 * - Zero I/O, zero side effects, 100% deterministic.
 * - Canonical JSON serialization (sorted object keys, normalized timestamps,
 *   explicit nulls, consistent numeric precision, deterministic array ordering)
 *   before SHA-256 hashing (`stateHashSha256`).
 * - Explicit provenance on every projected domain distinguishing authoritative
 *   TMS records, AI-generated extractions, human-verified decisions, historical
 *   snapshots, and external/simulated events.
 * - Non-destructive milestone conflict detection (never silently lets an external
 *   webhook override an authoritative shipment status).
 * - Request-time role-based commercial redaction with fail-closed unknown-role check.
 */

export const TWIN_SCHEMA_VERSION = 'oneship-twin-v1' as const;

export type TwinDataClass =
  | 'AUTHORITATIVE_TMS'
  | 'AI_GENERATED'
  | 'HUMAN_VERIFIED'
  | 'EXTERNAL_EVENT'
  | 'HISTORICAL_SNAPSHOT'
  | 'DERIVED_PROJECTION';

export interface TwinDomainProvenance {
  sourceEntity: string;
  sourceRecordIds: string[];
  sourceRevision: string | null;
  sourceUpdatedAt: string | null;
  verificationStatus: 'AUTHORITATIVE' | 'VERIFIED' | 'UNVERIFIED' | 'MIXED' | 'EXTERNAL' | 'MISSING';
  derivationMethod: 'DIRECT_PROJECTION' | 'DETERMINISTIC_ENGINE' | 'AI_EXTRACTION' | 'IMMUTABLE_SNAPSHOT';
  dataClass: TwinDataClass;
}

export interface TwinBuilderInput {
  shipment: {
    id: string;
    orgId: string;
    reference: string;
    status: string;
    updatedAt: Date | string;
    createdAt: Date | string;
    pickupDate?: Date | string | null;
    deliveryDate?: Date | string | null;
    trackingNumber?: string | null;
    origin?: { name?: string | null; city?: string | null; country?: string | null } | null;
    destination?: { name?: string | null; city?: string | null; country?: string | null } | null;
  };
  ownerOrgName: string | null;
  externalReferences: Array<{
    id: string;
    refType: string;
    refValue: string;
    source: string | null;
    createdAt: Date | string;
  }>;
  partners: Array<{
    id: string;
    partnerOrgId: string;
    partnerOrgName: string | null;
    partnerRole: string;
    status: string;
    invitedEmail: string | null;
    acceptedAt: Date | string | null;
    createdAt: Date | string;
    updatedAt: Date | string;
  }>;
  authorizedUsers: Array<{
    id: string;
    organizationId: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  }>;
  documentVersions: Array<{
    id: string;
    documentGroupId: string;
    documentType: string;
    version: number;
    isLatest: boolean;
    uploadedByOrgId: string;
    uploadedBy: string | null;
    approvalStatus: string;
    approvedBy: string | null;
    approvedAt: Date | string | null;
    createdAt: Date | string;
    updatedAt: Date | string;
    fileName: string | null;
    sha256: string | null;
    latestJobStatus: string | null;
    extraction: {
      id: string;
      schemaVersion: string;
      fields: Record<string, unknown>;
      warnings: unknown[];
      model: string | null;
      isCachedFallback: boolean;
      verificationStatus: string;
      verifiedBy: string | null;
      verifiedAt: Date | string | null;
      updatedAt: Date | string;
    } | null;
  }>;
  discrepancies: Array<{
    id: string;
    documentIds: string[];
    fieldName: string;
    discrepancyType: string;
    valueA: string | null;
    valueB: string | null;
    valueShipment: string | null;
    severity: string;
    explanation: string;
    recommendedAction: string | null;
    reviewStatus: string;
    correctionTaskId: string | null;
    resolvedBy: string | null;
    resolvedAt: Date | string | null;
    createdAt: Date | string;
    updatedAt: Date | string;
  }>;
  tasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    assigneeName: string | null;
    assigneeId?: string | null;
    dueDate?: Date | string | null;
    createdAt: Date | string;
    updatedAt: Date | string;
  }>;
  complianceSnapshots: Array<{
    id: string;
    rulePackId: string;
    rulePackVersion: string;
    evaluatorVersion: string;
    overallStatus: string;
    complianceScore: number;
    evaluatedAt: Date | string;
  }>;
  complianceOverrides: ComplianceOverrideReference[];
  events: Array<{
    id: string;
    eventType: string;
    description: string | null;
    source: string;
    eventTime: Date | string;
    createdAt?: Date | string;
    address?: string | null;
    rawPayload?: Record<string, unknown> | null;
  }>;
  integrationEvents: Array<{
    id: string;
    source: string;
    eventType: string;
    status: string;
    receivedAt: Date | string;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    entityType: string;
    entityId: string;
    userId: string | null;
    createdAt: Date | string;
  }>;
  asOfDate?: Date;
}

export interface MilestoneConflict {
  conflictType:
    | 'OUT_OF_ORDER_MILESTONE'
    | 'EXTERNAL_VS_AUTHORITATIVE_MISMATCH'
    | 'CONFLICTING_MILESTONE_TIMESTAMPS';
  severity: 'WARNING' | 'HIGH';
  summary: string;
  precedenceRule: string;
  evidence: Array<{
    source: string;
    eventId: string | null;
    eventType: string;
    eventTime: string | null;
    detail: string;
  }>;
}

export interface CanonicalDigitalTwinPayload {
  twinSchemaVersion: typeof TWIN_SCHEMA_VERSION;
  shipmentId: string;
  orgId: string;
  lastSourceUpdatedAt: string | null;

  identity: {
    reference: string;
    status: string;
    trackingNumber: string | null;
    pickupDate: string | null;
    deliveryDate: string | null;
    origin: { name: string | null; city: string | null; country: string; iso2: string };
    destination: { name: string | null; city: string | null; country: string; iso2: string };
    corridor: string;
    externalReferences: Array<{ id: string; refType: string; refValue: string; source: string | null }>;
    provenance: TwinDomainProvenance;
  };

  participants: {
    ownerOrgId: string;
    ownerOrgName: string | null;
    partners: Array<{
      id: string;
      partnerOrgId: string;
      partnerOrgName: string | null;
      role: string;
      status: string;
      hasInvitedEmail: boolean;
      acceptedAt: string | null;
    }>;
    authorizedUserCount: number;
    authorizedUsers: Array<{
      id: string;
      organizationId: string;
    }>;
    provenance: TwinDomainProvenance;
  };

  documents: {
    totalVersions: number;
    activeCount: number;
    quarantinedCount: number;
    verifiedCount: number;
    slots: Array<{
      documentGroupId: string;
      documentType: string;
      latestVersionId: string;
      latestVersion: number;
      versionCount: number;
      fileName: string | null;
      sha256: string | null;
      uploadedByOrgId: string;
      approvalStatus: string;
      latestJobStatus: string | null;
      verificationStatus: string | null;
      updatedAt: string;
    }>;
    provenance: TwinDomainProvenance;
  };

  extractions: {
    completedCount: number;
    humanVerifiedCount: number;
    aiUnverifiedCount: number;
    cachedFallbackCount: number;
    records: Array<{
      extractionId: string;
      documentVersionId: string;
      documentType: string;
      version: number;
      schemaVersion: string;
      model: string | null;
      isCachedFallback: boolean;
      verificationStatus: string;
      dataOrigin: 'HUMAN_VERIFIED' | 'AI_UNVERIFIED' | 'CACHED_FALLBACK';
      verifiedBy: string | null;
      verifiedAt: string | null;
      fields: Record<string, unknown>;
    }>;
    provenance: TwinDomainProvenance;
  };

  compliance: {
    overallStatus: 'PASS' | 'REVIEW_REQUIRED' | 'FAIL';
    complianceScore: number;
    rulePackId: string;
    rulePackVersion: string;
    evaluatorVersion: string;
    latestSnapshotId: string | null;
    latestSnapshotAt: string | null;
    snapshotCount: number;
    activeOverrideCount: number;
    overrides: Array<{
      id: string;
      ruleId: string;
      ruleVersion: string;
      overrideDecision: string;
      reviewerId: string;
      reviewerRole: string;
      justification: string;
      createdAt: string;
    }>;
    disclaimer: string;
    provenance: TwinDomainProvenance;
  };

  discrepancies: {
    openCount: number;
    correctedCount: number;
    resolvedCount: number;
    blockingCount: number;
    items: Array<{
      id: string;
      documentIds: string[];
      fieldName: string;
      discrepancyType: string;
      severity: string;
      reviewStatus: string;
      valueA: string | null;
      valueB: string | null;
      valueShipment: string | null;
      correctionTaskId: string | null;
      resolvedBy: string | null;
      resolvedAt: string | null;
    }>;
    provenance: TwinDomainProvenance;
  };

  tasks: {
    openCount: number;
    completedCount: number;
    overdueCount: number;
    slaCompliancePct: number | null;
    items: Array<{
      id: string;
      title: string;
      status: string;
      priority: string;
      assigneeName: string | null;
      dueDate: string | null;
      updatedAt: string;
    }>;
    provenance: TwinDomainProvenance;
  };

  approvals: {
    approvedCount: number;
    pendingCount: number;
    rejectedCount: number;
    changesRequestedCount: number;
    quarantinedCount: number;
    decisions: Array<{
      documentVersionId: string;
      documentType: string;
      version: number;
      approvalStatus: string;
      approvedBy: string | null;
      approvedAt: string | null;
    }>;
    provenance: TwinDomainProvenance;
  };

  milestonesAndEvents: {
    currentMilestone: string | null;
    lastExternalEventAt: string | null;
    conflictStatus: 'NONE' | 'CONFLICTS_DETECTED';
    conflictingEventCount: number;
    conflicts: MilestoneConflict[];
    recentEvents: Array<{
      id: string;
      eventType: string;
      source: string;
      eventTime: string;
      description: string | null;
    }>;
    provenance: TwinDomainProvenance;
  };

  operationsAndAudit: {
    operationalHealth: 'HEALTHY' | 'ATTENTION_REQUIRED' | 'BLOCKED';
    readinessStatus: string;
    readinessScore: number;
    auditEventCount: number;
    recentAuditSummary: Array<{
      id: string;
      action: string;
      entityType: string;
      entityId: string;
      userId: string | null;
      createdAt: string;
    }>;
    provenance: TwinDomainProvenance;
  };
}

export interface BuiltDigitalTwin {
  payload: CanonicalDigitalTwinPayload;
  stateHashSha256: string;
  lastSourceUpdatedAt: Date | null;
}

// ---------------------------------------------------------------------------
// Deterministic Canonicalization & Stable Hashing
// ---------------------------------------------------------------------------

function toIsoOrNull(val: Date | string | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function maxIsoTimestamp(values: Array<string | null | undefined>): string | null {
  let maxMs = -1;
  let maxIso: string | null = null;
  for (const v of values) {
    if (!v) continue;
    const ms = Date.parse(v);
    if (!Number.isNaN(ms) && ms > maxMs) {
      maxMs = ms;
      maxIso = new Date(ms).toISOString();
    }
  }
  return maxIso;
}

function normalizeNumber(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  if (Object.is(n, -0)) return 0;
  // Normalize floating-point noise to 6 decimal places
  return Number(n.toFixed(6));
}

/**
 * Recursively canonicalize any JSON-compatible structure:
 * - Object keys sorted lexicographically
 * - `undefined` object keys omitted; `null` preserved explicitly
 * - Dates normalized to ISO-8601 UTC
 * - Finite numbers normalized (no `-0`, consistent precision)
 */
export function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'number') return normalizeNumber(value);
  if (typeof value === 'string' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v === undefined) continue;
      sorted[key] = canonicalizeValue(v);
    }
    return sorted;
  }

  return String(value);
}

export function computeCanonicalStateHash(payload: CanonicalDigitalTwinPayload): string {
  const canonical = canonicalizeValue(payload);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

// ---------------------------------------------------------------------------
// Deterministic Milestone Conflict Detection
// ---------------------------------------------------------------------------

const MILESTONE_ORDER: Record<string, number> = {
  CREATED: 10,
  BOOKED: 20,
  PICKED_UP: 30,
  GATE_IN: 35,
  DEPARTED: 40,
  IN_TRANSIT: 50,
  ARRIVED: 60,
  CUSTOMS_CLEARED: 70,
  OUT_FOR_DELIVERY: 80,
  DELIVERED: 90,
};

function classifyMilestoneRank(eventType: string): { key: string; rank: number } | null {
  const upper = eventType.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  for (const [k, rank] of Object.entries(MILESTONE_ORDER)) {
    if (upper === k || upper.endsWith(`_${k}`) || upper.includes(k)) {
      return { key: k, rank };
    }
  }
  return null;
}

export function detectMilestoneConflicts(
  authoritativeShipmentStatus: string,
  events: Array<{
    id: string;
    eventType: string;
    source: string;
    eventTime: string;
    description: string | null;
  }>,
): MilestoneConflict[] {
  const conflicts: MilestoneConflict[] = [];
  const sortedChrono = [...events].sort(
    (a, b) => Date.parse(a.eventTime) - Date.parse(b.eventTime) || a.id.localeCompare(b.id),
  );

  // 1. Out-of-order milestone progression (e.g. DELIVERED timestamp before DEPARTED)
  let highestSeen: { key: string; rank: number; event: (typeof sortedChrono)[number] } | null = null;
  for (const ev of sortedChrono) {
    const cls = classifyMilestoneRank(ev.eventType);
    if (!cls) continue;
    if (highestSeen && cls.rank < highestSeen.rank) {
      conflicts.push({
        conflictType: 'OUT_OF_ORDER_MILESTONE',
        severity: 'WARNING',
        summary: `Milestone ${cls.key} (${ev.eventTime}) occurred after higher-stage milestone ${highestSeen.key} (${highestSeen.event.eventTime}).`,
        precedenceRule: 'PRESERVE_BOTH_REQUIRE_HUMAN_RECONCILIATION',
        evidence: [
          {
            source: highestSeen.event.source,
            eventId: highestSeen.event.id,
            eventType: highestSeen.event.eventType,
            eventTime: highestSeen.event.eventTime,
            detail: highestSeen.event.description ?? highestSeen.key,
          },
          {
            source: ev.source,
            eventId: ev.id,
            eventType: ev.eventType,
            eventTime: ev.eventTime,
            detail: ev.description ?? cls.key,
          },
        ],
      });
    } else if (!highestSeen || cls.rank > highestSeen.rank) {
      highestSeen = { key: cls.key, rank: cls.rank, event: ev };
    }
  }

  // 2. External/webhook milestone conflicting with authoritative Shipment.status
  const authStatusUpper = authoritativeShipmentStatus.trim().toUpperCase();
  const earlyAuthoritativeStatuses = new Set(['DRAFT', 'BOOKED', 'PLANNED', 'CANCELLED', 'PENDING']);
  for (const ev of sortedChrono) {
    const isExternal = ev.source.toLowerCase() === 'webhook' || ev.source.toLowerCase() === 'external';
    if (!isExternal) continue;
    const cls = classifyMilestoneRank(ev.eventType);
    if (cls && cls.key === 'DELIVERED' && earlyAuthoritativeStatuses.has(authStatusUpper)) {
      conflicts.push({
        conflictType: 'EXTERNAL_VS_AUTHORITATIVE_MISMATCH',
        severity: 'HIGH',
        summary: `External ${ev.source} event reported DELIVERED, but authoritative Open TMS Shipment.status is "${authoritativeShipmentStatus}".`,
        precedenceRule: 'AUTHORITATIVE_TMS_STATUS_RETAINED_UNTIL_CONFIRMED',
        evidence: [
          {
            source: 'authoritative_tms',
            eventId: null,
            eventType: 'shipment.status',
            eventTime: null,
            detail: `Shipment.status = ${authoritativeShipmentStatus}`,
          },
          {
            source: ev.source,
            eventId: ev.id,
            eventType: ev.eventType,
            eventTime: ev.eventTime,
            detail: ev.description ?? ev.eventType,
          },
        ],
      });
    }
  }

  // 3. Conflicting timestamps from distinct sources for the exact same milestone stage (> 60m apart)
  const byStage = new Map<string, Array<(typeof sortedChrono)[number]>>();
  for (const ev of sortedChrono) {
    const cls = classifyMilestoneRank(ev.eventType);
    if (!cls) continue;
    const list = byStage.get(cls.key) ?? [];
    list.push(ev);
    byStage.set(cls.key, list);
  }
  for (const [stage, list] of Array.from(byStage.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < 2) continue;
    const distinctSources = new Set(list.map((e) => e.source.toLowerCase()));
    if (distinctSources.size < 2) continue;
    const first = list[0];
    const last = list[list.length - 1];
    const diffMs = Math.abs(Date.parse(last.eventTime) - Date.parse(first.eventTime));
    if (diffMs > 60 * 60 * 1000) {
      conflicts.push({
        conflictType: 'CONFLICTING_MILESTONE_TIMESTAMPS',
        severity: 'WARNING',
        summary: `Conflicting timestamps for milestone ${stage} across sources (${first.source}: ${first.eventTime} vs ${last.source}: ${last.eventTime}).`,
        precedenceRule: 'PRESERVE_BOTH_SOURCES_NO_SILENT_OVERWRITE',
        evidence: [first, last].map((e) => ({
          source: e.source,
          eventId: e.id,
          eventType: e.eventType,
          eventTime: e.eventTime,
          detail: e.description ?? stage,
        })),
      });
    }
  }

  return conflicts;
}

// ---------------------------------------------------------------------------
// Core Pure Builder
// ---------------------------------------------------------------------------

export function buildShipmentDigitalTwin(input: TwinBuilderInput): BuiltDigitalTwin {
  const { shipment } = input;
  const originIso2 = normalizeCountryIso2(shipment.origin?.country);
  const destIso2 = normalizeCountryIso2(shipment.destination?.country);
  const corridor = `${originIso2}->${destIso2}`;

  // 1. Identity
  const sortedRefs = [...input.externalReferences]
    .sort((a, b) => a.refType.localeCompare(b.refType) || a.refValue.localeCompare(b.refValue) || a.id.localeCompare(b.id))
    .map((r) => ({ id: r.id, refType: r.refType, refValue: r.refValue, source: r.source ?? null }));
  const identityUpdatedAt = maxIsoTimestamp([
    toIsoOrNull(shipment.updatedAt),
    ...input.externalReferences.map((r) => toIsoOrNull(r.createdAt)),
  ]);

  // 2. Participants (PII-minimised: store opaque IDs only, never raw personal emails in immutable checkpoints)
  const sortedPartners = [...input.partners]
    .sort((a, b) => a.partnerOrgId.localeCompare(b.partnerOrgId) || a.id.localeCompare(b.id))
    .map((p) => ({
      id: p.id,
      partnerOrgId: p.partnerOrgId,
      partnerOrgName: p.partnerOrgName ?? null,
      role: p.partnerRole,
      status: p.status,
      hasInvitedEmail: Boolean(p.invitedEmail && p.invitedEmail.trim().length > 0),
      acceptedAt: toIsoOrNull(p.acceptedAt),
    }));
  const sortedUsers = [...input.authorizedUsers]
    .sort((a, b) => a.organizationId.localeCompare(b.organizationId) || a.id.localeCompare(b.id))
    .map((u) => ({
      id: u.id,
      organizationId: u.organizationId,
    }));
  const participantsUpdatedAt = maxIsoTimestamp(input.partners.map((p) => toIsoOrNull(p.updatedAt)));

  // 3. Documents & 4. Extractions & 8. Approvals
  const groupedDocs = new Map<string, typeof input.documentVersions>();
  for (const d of input.documentVersions) {
    const list = groupedDocs.get(d.documentGroupId) ?? [];
    list.push(d);
    groupedDocs.set(d.documentGroupId, list);
  }

  const slots = Array.from(groupedDocs.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([groupId, versions]) => {
      const sorted = [...versions].sort((a, b) => b.version - a.version || a.id.localeCompare(b.id));
      const latestActive = sorted.find((v) => v.isLatest && v.approvalStatus.toUpperCase() !== 'QUARANTINED') ?? sorted[0];
      return {
        documentGroupId: groupId,
        documentType: latestActive.documentType,
        latestVersionId: latestActive.id,
        latestVersion: latestActive.version,
        versionCount: versions.length,
        fileName: latestActive.fileName ?? null,
        sha256: latestActive.sha256 ?? null,
        uploadedByOrgId: latestActive.uploadedByOrgId,
        approvalStatus: latestActive.approvalStatus,
        latestJobStatus: latestActive.latestJobStatus ?? null,
        verificationStatus: latestActive.extraction?.verificationStatus ?? null,
        updatedAt: toIsoOrNull(latestActive.updatedAt) ?? toIsoOrNull(latestActive.createdAt) ?? '',
      };
    });

  const activeLatestDocs = input.documentVersions.filter(
    (d) => d.isLatest && d.approvalStatus.toUpperCase() !== 'QUARANTINED',
  );
  const quarantinedDocs = input.documentVersions.filter(
    (d) => d.approvalStatus.toUpperCase() === 'QUARANTINED',
  );
  const verifiedDocs = activeLatestDocs.filter(
    (d) => d.extraction?.verificationStatus?.toUpperCase() === 'VERIFIED' || d.approvalStatus.toUpperCase() === 'APPROVED',
  );
  const docsUpdatedAt = maxIsoTimestamp(input.documentVersions.map((d) => toIsoOrNull(d.updatedAt)));

  const extractionRecords = [...input.documentVersions]
    .filter((d) => d.extraction !== null && d.approvalStatus.toUpperCase() !== 'QUARANTINED')
    .sort((a, b) => a.documentGroupId.localeCompare(b.documentGroupId) || a.version - b.version || a.id.localeCompare(b.id))
    .map((d) => {
      const ex = d.extraction!;
      const isHumanVerified = ex.verificationStatus.toUpperCase() === 'VERIFIED';
      const dataOrigin: 'HUMAN_VERIFIED' | 'AI_UNVERIFIED' | 'CACHED_FALLBACK' = isHumanVerified
        ? 'HUMAN_VERIFIED'
        : ex.isCachedFallback
          ? 'CACHED_FALLBACK'
          : 'AI_UNVERIFIED';
      return {
        extractionId: ex.id,
        documentVersionId: d.id,
        documentType: d.documentType,
        version: d.version,
        schemaVersion: ex.schemaVersion,
        model: ex.model ?? null,
        isCachedFallback: Boolean(ex.isCachedFallback),
        verificationStatus: ex.verificationStatus,
        dataOrigin,
        verifiedBy: ex.verifiedBy ?? null,
        verifiedAt: toIsoOrNull(ex.verifiedAt),
        fields: (canonicalizeValue(ex.fields ?? {}) as Record<string, unknown>) ?? {},
      };
    });
  const extractionsUpdatedAt = maxIsoTimestamp(
    input.documentVersions.map((d) => (d.extraction ? toIsoOrNull(d.extraction.updatedAt) : null)),
  );

  // 5. Compliance (reuses Phase 4 pure evaluator!)
  const sortedSnapshots = [...input.complianceSnapshots].sort(
    (a, b) =>
      Date.parse(toIsoOrNull(b.evaluatedAt) ?? '1970-01-01T00:00:00Z') -
        Date.parse(toIsoOrNull(a.evaluatedAt) ?? '1970-01-01T00:00:00Z') ||
      a.id.localeCompare(b.id),
  );
  const latestSnap = sortedSnapshots[0] ?? null;
  const sortedOverrides = [...input.complianceOverrides]
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId) || a.id.localeCompare(b.id))
    .map((o) => ({
      id: o.id,
      ruleId: o.ruleId,
      ruleVersion: o.ruleVersion,
      overrideDecision: o.overrideDecision,
      reviewerId: o.reviewerId,
      reviewerRole: o.reviewerRole,
      justification: o.justification,
      createdAt: toIsoOrNull(o.createdAt) ?? o.createdAt,
    }));

  const complianceEval = evaluatePhase4Compliance({
    shipmentId: shipment.id,
    originCountry: shipment.origin?.country ?? null,
    destinationCountry: shipment.destination?.country ?? null,
    documents: input.documentVersions.map((d) => ({
      id: d.id,
      documentType: d.documentType,
      version: d.version,
      isLatest: d.isLatest,
      approvalStatus: d.approvalStatus,
      verificationStatus: d.extraction?.verificationStatus ?? null,
      fileName: d.fileName,
      sha256: d.sha256,
      sourcePage: 1,
      extractedFields: d.extraction?.fields ?? null,
    })),
    overrides: input.complianceOverrides,
    asOfDate: input.asOfDate ?? (latestSnap ? new Date(latestSnap.evaluatedAt) : new Date(shipment.updatedAt)),
  });
  const complianceUpdatedAt = maxIsoTimestamp([
    latestSnap ? toIsoOrNull(latestSnap.evaluatedAt) : null,
    ...sortedOverrides.map((o) => o.createdAt),
    docsUpdatedAt,
  ]);

  // 6. Discrepancies
  const sortedDiscrepancies = [...input.discrepancies]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((d) => ({
      id: d.id,
      documentIds: [...d.documentIds].sort(),
      fieldName: d.fieldName,
      discrepancyType: d.discrepancyType,
      severity: d.severity,
      reviewStatus: d.reviewStatus,
      valueA: d.valueA ?? null,
      valueB: d.valueB ?? null,
      valueShipment: d.valueShipment ?? null,
      correctionTaskId: d.correctionTaskId ?? null,
      resolvedBy: d.resolvedBy ?? null,
      resolvedAt: toIsoOrNull(d.resolvedAt),
    }));
  const openDiscrepancies = sortedDiscrepancies.filter((d) => d.reviewStatus === 'OPEN');
  const correctedDiscrepancies = sortedDiscrepancies.filter((d) => d.reviewStatus === 'CORRECTED');
  const resolvedDiscrepancies = sortedDiscrepancies.filter(
    (d) => d.reviewStatus === 'RESOLVED' || d.reviewStatus === 'DISMISSED',
  );
  const blockingDiscrepancies = openDiscrepancies.filter(
    (d) => d.severity.toUpperCase() === 'HIGH' || d.severity.toUpperCase() === 'CRITICAL',
  );
  const discrepanciesUpdatedAt = maxIsoTimestamp(input.discrepancies.map((d) => toIsoOrNull(d.updatedAt)));

  // 7. Tasks & SLA
  const sortedTasks = [...input.tasks]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      assigneeName: t.assigneeName ?? null,
      dueDate: toIsoOrNull(t.dueDate),
      updatedAt: toIsoOrNull(t.updatedAt) ?? toIsoOrNull(t.createdAt) ?? '',
    }));
  const slaAssessment = assessShipmentSla({
    discrepancies: input.discrepancies.map((d) => ({
      id: d.id,
      fieldName: d.fieldName,
      severity: d.severity,
      reviewStatus: d.reviewStatus,
      createdAt: new Date(d.createdAt),
      resolvedAt: d.resolvedAt ? new Date(d.resolvedAt) : null,
    })),
    tasks: input.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      createdAt: new Date(t.createdAt),
      updatedAt: new Date(t.updatedAt),
    })),
    now: input.asOfDate ?? new Date(shipment.updatedAt),
  });
  const tasksUpdatedAt = maxIsoTimestamp(input.tasks.map((t) => toIsoOrNull(t.updatedAt)));

  // 8. Approvals
  const approvalDecisions = [...activeLatestDocs, ...quarantinedDocs]
    .sort((a, b) => a.documentType.localeCompare(b.documentType) || a.version - b.version || a.id.localeCompare(b.id))
    .map((d) => ({
      documentVersionId: d.id,
      documentType: d.documentType,
      version: d.version,
      approvalStatus: d.approvalStatus,
      approvedBy: d.approvedBy ?? null,
      approvedAt: toIsoOrNull(d.approvedAt),
    }));
  const approvalsUpdatedAt = maxIsoTimestamp(
    approvalDecisions.map((a) => a.approvedAt).concat([docsUpdatedAt]),
  );

  // 9. Milestones & External Events (with non-destructive conflict detection)
  const normalizedEvents = [...input.events]
    .map((e) => ({
      id: e.id,
      eventType: e.eventType,
      source: e.source,
      eventTime: toIsoOrNull(e.eventTime) ?? '1970-01-01T00:00:00.000Z',
      description: e.description ?? null,
    }))
    .sort((a, b) => Date.parse(b.eventTime) - Date.parse(a.eventTime) || a.id.localeCompare(b.id));

  const milestoneConflicts = detectMilestoneConflicts(shipment.status, normalizedEvents);
  const externalEvents = normalizedEvents.filter(
    (e) => e.source.toLowerCase() === 'webhook' || e.source.toLowerCase() === 'external',
  );
  const lastExternalEventAt = maxIsoTimestamp([
    ...externalEvents.map((e) => e.eventTime),
    ...input.integrationEvents.map((ie) => toIsoOrNull(ie.receivedAt)),
  ]);
  const latestMilestoneEvent = normalizedEvents.find((e) => classifyMilestoneRank(e.eventType) !== null) ?? null;
  const eventsUpdatedAt = maxIsoTimestamp([
    ...normalizedEvents.map((e) => e.eventTime),
    ...input.events.map((e) => toIsoOrNull(e.createdAt)),
    lastExternalEventAt,
  ]);

  // 10. Readiness & Audit Summary
  const readiness = assessShipmentReadiness({
    documents: activeLatestDocs.map((d) => ({
      id: d.id,
      documentType: d.documentType,
      version: d.version,
      isLatest: d.isLatest,
      approvalStatus: d.approvalStatus,
      fileName: d.fileName,
      extractionCompleted: Boolean(d.extraction),
      verificationStatus: d.extraction?.verificationStatus ?? null,
    })),
    discrepancies: input.discrepancies.map((d) => ({
      id: d.id,
      fieldName: d.fieldName,
      discrepancyType: d.discrepancyType,
      severity: d.severity,
      reviewStatus: d.reviewStatus,
    })),
    tasks: input.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
    })),
  });

  const operationalHealth: 'HEALTHY' | 'ATTENTION_REQUIRED' | 'BLOCKED' =
    readiness.overallStatus === 'BLOCKED' || complianceEval.overallStatus === 'FAIL' || quarantinedDocs.length > 0
      ? 'BLOCKED'
      : readiness.overallStatus === 'ACTION_REQUIRED' ||
          complianceEval.overallStatus === 'REVIEW_REQUIRED' ||
          slaAssessment.overdueCount > 0 ||
          milestoneConflicts.length > 0
        ? 'ATTENTION_REQUIRED'
        : 'HEALTHY';

  const sortedAudit = [...input.auditLogs]
    .map((a) => ({
      id: a.id,
      action: a.action,
      entityType: a.entityType,
      entityId: a.entityId,
      userId: a.userId ?? null,
      createdAt: toIsoOrNull(a.createdAt) ?? '1970-01-01T00:00:00.000Z',
    }))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  const auditUpdatedAt = sortedAudit[0]?.createdAt ?? null;

  const lastSourceUpdatedAtIso = maxIsoTimestamp([
    identityUpdatedAt,
    participantsUpdatedAt,
    docsUpdatedAt,
    extractionsUpdatedAt,
    complianceUpdatedAt,
    discrepanciesUpdatedAt,
    tasksUpdatedAt,
    approvalsUpdatedAt,
    eventsUpdatedAt,
    auditUpdatedAt,
  ]);

  const payload: CanonicalDigitalTwinPayload = {
    twinSchemaVersion: TWIN_SCHEMA_VERSION,
    shipmentId: shipment.id,
    orgId: shipment.orgId,
    lastSourceUpdatedAt: lastSourceUpdatedAtIso,

    identity: {
      reference: shipment.reference,
      status: shipment.status,
      trackingNumber: shipment.trackingNumber ?? null,
      pickupDate: toIsoOrNull(shipment.pickupDate),
      deliveryDate: toIsoOrNull(shipment.deliveryDate),
      origin: {
        name: shipment.origin?.name ?? null,
        city: shipment.origin?.city ?? null,
        country: shipment.origin?.country ?? 'UNKNOWN',
        iso2: originIso2,
      },
      destination: {
        name: shipment.destination?.name ?? null,
        city: shipment.destination?.city ?? null,
        country: shipment.destination?.country ?? 'UNKNOWN',
        iso2: destIso2,
      },
      corridor,
      externalReferences: sortedRefs,
      provenance: {
        sourceEntity: 'Shipment',
        sourceRecordIds: [shipment.id, ...sortedRefs.map((r) => r.id)],
        sourceRevision: identityUpdatedAt,
        sourceUpdatedAt: identityUpdatedAt,
        verificationStatus: 'AUTHORITATIVE',
        derivationMethod: 'DIRECT_PROJECTION',
        dataClass: 'AUTHORITATIVE_TMS',
      },
    },

    participants: {
      ownerOrgId: shipment.orgId,
      ownerOrgName: input.ownerOrgName ?? null,
      partners: sortedPartners,
      authorizedUserCount: sortedUsers.length,
      authorizedUsers: sortedUsers,
      provenance: {
        sourceEntity: 'ShipmentPartner',
        sourceRecordIds: sortedPartners.map((p) => p.id),
        sourceRevision: participantsUpdatedAt,
        sourceUpdatedAt: participantsUpdatedAt,
        verificationStatus: 'AUTHORITATIVE',
        derivationMethod: 'DIRECT_PROJECTION',
        dataClass: 'AUTHORITATIVE_TMS',
      },
    },

    documents: {
      totalVersions: input.documentVersions.length,
      activeCount: activeLatestDocs.length,
      quarantinedCount: quarantinedDocs.length,
      verifiedCount: verifiedDocs.length,
      slots,
      provenance: {
        sourceEntity: 'DocumentVersion',
        sourceRecordIds: slots.map((s) => s.latestVersionId),
        sourceRevision: docsUpdatedAt,
        sourceUpdatedAt: docsUpdatedAt,
        verificationStatus:
          activeLatestDocs.length === 0
            ? 'MISSING'
            : verifiedDocs.length === activeLatestDocs.length
              ? 'VERIFIED'
              : verifiedDocs.length > 0
                ? 'MIXED'
                : 'UNVERIFIED',
        derivationMethod: 'DIRECT_PROJECTION',
        dataClass: 'AUTHORITATIVE_TMS',
      },
    },

    extractions: {
      completedCount: extractionRecords.length,
      humanVerifiedCount: extractionRecords.filter((r) => r.dataOrigin === 'HUMAN_VERIFIED').length,
      aiUnverifiedCount: extractionRecords.filter((r) => r.dataOrigin === 'AI_UNVERIFIED').length,
      cachedFallbackCount: extractionRecords.filter((r) => r.dataOrigin === 'CACHED_FALLBACK').length,
      records: extractionRecords,
      provenance: {
        sourceEntity: 'DocumentExtractionResult',
        sourceRecordIds: extractionRecords.map((r) => r.extractionId),
        sourceRevision: extractionsUpdatedAt,
        sourceUpdatedAt: extractionsUpdatedAt,
        verificationStatus:
          extractionRecords.length === 0
            ? 'MISSING'
            : extractionRecords.every((r) => r.dataOrigin === 'HUMAN_VERIFIED')
              ? 'VERIFIED'
              : extractionRecords.some((r) => r.dataOrigin === 'HUMAN_VERIFIED')
                ? 'MIXED'
                : 'UNVERIFIED',
        derivationMethod: 'AI_EXTRACTION',
        dataClass:
          extractionRecords.length > 0 && extractionRecords.every((r) => r.dataOrigin === 'HUMAN_VERIFIED')
            ? 'HUMAN_VERIFIED'
            : 'AI_GENERATED',
      },
    },

    compliance: {
      overallStatus: complianceEval.overallStatus,
      complianceScore: complianceEval.complianceScore,
      rulePackId: complianceEval.rulePackId,
      rulePackVersion: complianceEval.rulePackVersion,
      evaluatorVersion: complianceEval.evaluatorVersion,
      latestSnapshotId: latestSnap?.id ?? null,
      latestSnapshotAt: latestSnap ? toIsoOrNull(latestSnap.evaluatedAt) : null,
      snapshotCount: sortedSnapshots.length,
      activeOverrideCount: sortedOverrides.length,
      overrides: sortedOverrides,
      disclaimer: complianceEval.disclaimer,
      provenance: {
        sourceEntity: latestSnap ? 'ShipmentComplianceSnapshot' : 'ComplianceEvaluator',
        sourceRecordIds: [
          ...(latestSnap ? [latestSnap.id] : []),
          ...sortedOverrides.map((o) => o.id),
        ],
        sourceRevision: `${complianceEval.rulePackId}@${complianceEval.rulePackVersion}`,
        sourceUpdatedAt: complianceUpdatedAt,
        verificationStatus:
          complianceEval.overallStatus === 'PASS'
            ? 'VERIFIED'
            : complianceEval.overallStatus === 'REVIEW_REQUIRED'
              ? 'UNVERIFIED'
              : 'AUTHORITATIVE',
        derivationMethod: latestSnap ? 'IMMUTABLE_SNAPSHOT' : 'DETERMINISTIC_ENGINE',
        dataClass: latestSnap ? 'HISTORICAL_SNAPSHOT' : 'DERIVED_PROJECTION',
      },
    },

    discrepancies: {
      openCount: openDiscrepancies.length,
      correctedCount: correctedDiscrepancies.length,
      resolvedCount: resolvedDiscrepancies.length,
      blockingCount: blockingDiscrepancies.length,
      items: sortedDiscrepancies,
      provenance: {
        sourceEntity: 'DocumentDiscrepancy',
        sourceRecordIds: sortedDiscrepancies.map((d) => d.id),
        sourceRevision: discrepanciesUpdatedAt,
        sourceUpdatedAt: discrepanciesUpdatedAt,
        verificationStatus: openDiscrepancies.length === 0 ? 'VERIFIED' : 'UNVERIFIED',
        derivationMethod: 'DETERMINISTIC_ENGINE',
        dataClass: 'DERIVED_PROJECTION',
      },
    },

    tasks: {
      openCount: sortedTasks.filter((t) => !['resolved', 'closed', 'done', 'completed'].includes(t.status.toLowerCase())).length,
      completedCount: sortedTasks.filter((t) => ['resolved', 'closed', 'done', 'completed'].includes(t.status.toLowerCase())).length,
      overdueCount: slaAssessment.overdueCount,
      slaCompliancePct: slaAssessment.slaCompliancePercent,
      items: sortedTasks,
      provenance: {
        sourceEntity: 'Issue',
        sourceRecordIds: sortedTasks.map((t) => t.id),
        sourceRevision: tasksUpdatedAt,
        sourceUpdatedAt: tasksUpdatedAt,
        verificationStatus: 'AUTHORITATIVE',
        derivationMethod: 'DIRECT_PROJECTION',
        dataClass: 'AUTHORITATIVE_TMS',
      },
    },

    approvals: {
      approvedCount: approvalDecisions.filter((d) => d.approvalStatus.toUpperCase() === 'APPROVED').length,
      pendingCount: approvalDecisions.filter((d) => ['UNVERIFIED', 'PENDING'].includes(d.approvalStatus.toUpperCase())).length,
      rejectedCount: approvalDecisions.filter((d) => d.approvalStatus.toUpperCase() === 'REJECTED').length,
      changesRequestedCount: approvalDecisions.filter((d) => d.approvalStatus.toUpperCase() === 'CHANGES_REQUESTED').length,
      quarantinedCount: quarantinedDocs.length,
      decisions: approvalDecisions,
      provenance: {
        sourceEntity: 'DocumentVersion',
        sourceRecordIds: approvalDecisions.map((d) => d.documentVersionId),
        sourceRevision: approvalsUpdatedAt,
        sourceUpdatedAt: approvalsUpdatedAt,
        verificationStatus:
          approvalDecisions.length === 0
            ? 'MISSING'
            : approvalDecisions.every((d) => d.approvalStatus.toUpperCase() === 'APPROVED')
              ? 'VERIFIED'
              : 'MIXED',
        derivationMethod: 'DIRECT_PROJECTION',
        dataClass: 'HUMAN_VERIFIED',
      },
    },

    milestonesAndEvents: {
      currentMilestone: latestMilestoneEvent?.eventType ?? null,
      lastExternalEventAt,
      conflictStatus: milestoneConflicts.length > 0 ? 'CONFLICTS_DETECTED' : 'NONE',
      conflictingEventCount: milestoneConflicts.length,
      conflicts: milestoneConflicts,
      recentEvents: normalizedEvents.slice(0, 25),
      provenance: {
        sourceEntity: 'ShipmentEvent',
        sourceRecordIds: normalizedEvents.slice(0, 25).map((e) => e.id),
        sourceRevision: eventsUpdatedAt,
        sourceUpdatedAt: eventsUpdatedAt,
        verificationStatus: externalEvents.length > 0 ? 'EXTERNAL' : 'AUTHORITATIVE',
        derivationMethod: 'DIRECT_PROJECTION',
        dataClass: externalEvents.length > 0 ? 'EXTERNAL_EVENT' : 'AUTHORITATIVE_TMS',
      },
    },

    operationsAndAudit: {
      operationalHealth,
      readinessStatus: readiness.overallStatus,
      readinessScore: readiness.readinessScore,
      auditEventCount: sortedAudit.length,
      recentAuditSummary: sortedAudit.slice(0, 20),
      provenance: {
        sourceEntity: 'AuditLog',
        sourceRecordIds: sortedAudit.slice(0, 20).map((a) => a.id),
        sourceRevision: auditUpdatedAt,
        sourceUpdatedAt: auditUpdatedAt,
        verificationStatus: 'AUTHORITATIVE',
        derivationMethod: 'DETERMINISTIC_ENGINE',
        dataClass: 'DERIVED_PROJECTION',
      },
    },
  };

  const stateHashSha256 = computeCanonicalStateHash(payload);
  return {
    payload,
    stateHashSha256,
    lastSourceUpdatedAt: lastSourceUpdatedAtIso ? new Date(lastSourceUpdatedAtIso) : null,
  };
}

// ---------------------------------------------------------------------------
// Request-Time Role-Based Redaction (Fail-Closed on Unknown Role)
// ---------------------------------------------------------------------------

export class DigitalTwinRoleError extends Error {
  public readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'DigitalTwinRoleError';
    this.statusCode = statusCode;
  }
}

const FULL_COMMERCIAL_ROLES = new Set<string>([
  'OWNER',
  'EXPORTER',
  'FREIGHT_FORWARDER',
  'CUSTOMS_BROKER',
]);

const REDACTED_COMMERCIAL_ROLES = new Set<string>(['TRANSPORTER', 'VIEWER']);

const COMMERCIAL_FIELD_KEYS = new Set<string>([
  'declaredvalue',
  'invoicevalue',
  'totalvalue',
  'totalamount',
  'unitprice',
  'currency',
  'invoicecurrency',
  'commercialvalue',
  'paymentterms',
  'freightcharges',
  'subtotal',
  'taxamount',
  'discountamount',
  'customsvalue',
  'lineamount',
  'extendedprice',
]);

const REDACTED_MARKER = '[REDACTED_BY_ROLE]';

export function normalizeCommercialFieldKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

export function validateDigitalTwinRole(accessRole: string): {
  normalizedRole: string;
  isRestricted: boolean;
} {
  const normalizedRole = (accessRole || '').trim().toUpperCase();
  if (FULL_COMMERCIAL_ROLES.has(normalizedRole)) {
    return { normalizedRole, isRestricted: false };
  }
  if (REDACTED_COMMERCIAL_ROLES.has(normalizedRole)) {
    return { normalizedRole, isRestricted: true };
  }
  throw new DigitalTwinRoleError(
    403,
    `Access denied: unrecognized or unauthorized Digital Twin role "${accessRole}"`,
  );
}

function redactCommercialValueRecursive(
  value: unknown,
  pathPrefix: string,
  redactedTracker: Set<string>,
): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactCommercialValueRecursive(item, `${pathPrefix}[]`, redactedTracker));
  }

  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    const normalized = normalizeCommercialFieldKey(key);
    if (COMMERCIAL_FIELD_KEYS.has(normalized)) {
      out[key] = REDACTED_MARKER;
      redactedTracker.add(`${pathPrefix}.${key}`);
    } else if (val !== null && typeof val === 'object') {
      out[key] = redactCommercialValueRecursive(val, `${pathPrefix}.${key}`, redactedTracker);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export interface RedactedDigitalTwinResponse {
  twin: CanonicalDigitalTwinPayload;
  accessRole: string;
  redactionApplied: boolean;
  redactedFields: string[];
}

/**
 * Applies recursive commercial-field redaction strictly at request/serialization time.
 * Never mutates the canonical input object; fails closed (403) on unknown roles.
 */
export function redactTwinForRole(
  canonical: CanonicalDigitalTwinPayload,
  accessRole: string,
): RedactedDigitalTwinResponse {
  const { normalizedRole, isRestricted } = validateDigitalTwinRole(accessRole);

  if (!isRestricted) {
    return {
      twin: structuredClone(canonical),
      accessRole: normalizedRole,
      redactionApplied: false,
      redactedFields: [],
    };
  }

  const clone = structuredClone(canonical);
  const redactedTracker = new Set<string>();

  // 1. Recursively redact commercial pricing/currency values across nested objects & line-item arrays
  clone.extractions.records = clone.extractions.records.map((rec) => ({
    ...rec,
    fields: redactCommercialValueRecursive(rec.fields, 'extractions.fields', redactedTracker) as Record<string, unknown>,
  }));

  // 2. Redact commercial discrepancy values (normalizing snake_case / hyphenated field names)
  clone.discrepancies.items = clone.discrepancies.items.map((item) => {
    if (COMMERCIAL_FIELD_KEYS.has(normalizeCommercialFieldKey(item.fieldName))) {
      redactedTracker.add(`discrepancies.${item.fieldName}`);
      return {
        ...item,
        valueA: item.valueA !== null ? REDACTED_MARKER : null,
        valueB: item.valueB !== null ? REDACTED_MARKER : null,
        valueShipment: item.valueShipment !== null ? REDACTED_MARKER : null,
      };
    }
    return item;
  });

  return {
    twin: clone,
    accessRole: normalizedRole,
    redactionApplied: true,
    redactedFields: Array.from(redactedTracker).sort(),
  };
}

// ---------------------------------------------------------------------------
// Deterministic Structural Diff Between Two Checkpoints
// ---------------------------------------------------------------------------

export interface TwinDomainDiffEntry {
  domain: string;
  beforeHash: string;
  afterHash: string;
  summary: string;
}

export interface TwinStructuralDiff {
  fromVersion: number;
  toVersion: number;
  fromHash: string;
  toHash: string;
  identical: boolean;
  changedDomains: string[];
  changes: TwinDomainDiffEntry[];
}

const DIFF_DOMAINS: ReadonlyArray<keyof CanonicalDigitalTwinPayload> = [
  'identity',
  'participants',
  'documents',
  'extractions',
  'compliance',
  'discrepancies',
  'tasks',
  'approvals',
  'milestonesAndEvents',
  'operationsAndAudit',
];

export function computeTwinStructuralDiff(
  fromVersion: number,
  fromPayload: CanonicalDigitalTwinPayload,
  toVersion: number,
  toPayload: CanonicalDigitalTwinPayload,
): TwinStructuralDiff {
  const fromHash = computeCanonicalStateHash(fromPayload);
  const toHash = computeCanonicalStateHash(toPayload);
  const changes: TwinDomainDiffEntry[] = [];

  for (const domain of DIFF_DOMAINS) {
    const beforeStr = JSON.stringify(canonicalizeValue(fromPayload[domain]));
    const afterStr = JSON.stringify(canonicalizeValue(toPayload[domain]));
    if (beforeStr !== afterStr) {
      changes.push({
        domain: String(domain),
        beforeHash: createHash('sha256').update(beforeStr).digest('hex').slice(0, 16),
        afterHash: createHash('sha256').update(afterStr).digest('hex').slice(0, 16),
        summary: `Domain "${String(domain)}" changed between twinVersion v${fromVersion} and v${toVersion}.`,
      });
    }
  }

  return {
    fromVersion,
    toVersion,
    fromHash,
    toHash,
    identical: fromHash === toHash,
    changedDomains: changes.map((c) => c.domain),
    changes,
  };
}
