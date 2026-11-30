/**
 * OneShip Phase 5 — Stage 2 Event Contracts (Defined in Stage 1; NO emitters wired yet).
 *
 * These contracts extend Open TMS's existing `DomainEvent` envelope (`events/DomainEvent.ts`)
 * and `PgBossEventBus` (`events/PgBossEventBus.ts`) with `oneship.*` domain events.
 *
 * Stage 1 scope: contract definitions & idempotency specification ONLY.
 * Stage 2 scope: emitting these events via `eventBus.persist(evt, tx)` + `eventBus.fanOut(evt)`
 * and subscribing via `ShipmentDigitalTwinProjection`.
 */

export const ONESHIP_TWIN_EVENT_SCHEMA_VERSION = 1 as const;

export const ONESHIP_TWIN_EVENT_TYPES = {
  EXTERNAL_REFERENCE_ADDED: 'oneship.external_reference.added',
  PARTNER_INVITED: 'oneship.partner.invited',
  PARTNER_ACCEPTED: 'oneship.partner.accepted',
  PARTNER_REVOKED: 'oneship.partner.revoked',
  DOCUMENT_UPLOADED: 'oneship.document.uploaded',
  DOCUMENT_QUARANTINED: 'oneship.document.quarantined',
  DOCUMENT_VERIFIED: 'oneship.document.verified',
  EXTRACTION_COMPLETED: 'oneship.extraction.completed',
  EXTRACTION_FAILED: 'oneship.extraction.failed',
  DISCREPANCY_DETECTED: 'oneship.discrepancy.detected',
  DISCREPANCY_UPDATED: 'oneship.discrepancy.updated',
  DISCREPANCY_COMMENTED: 'oneship.discrepancy.commented',
  COMPLIANCE_EVALUATED: 'oneship.compliance.evaluated',
  COMPLIANCE_OVERRIDDEN: 'oneship.compliance.overridden',
  TASK_UPDATED: 'oneship.task.updated',
  SLA_ESCALATED: 'oneship.sla.escalated',
  WEBHOOK_RECEIVED: 'oneship.webhook.received',
} as const;

export type OneShipTwinEventType =
  (typeof ONESHIP_TWIN_EVENT_TYPES)[keyof typeof ONESHIP_TWIN_EVENT_TYPES];

export interface OneShipTwinEventContract<TPayload = Record<string, unknown>> {
  /** Stable event name in `oneship.<domain>.<action>` format. */
  eventName: OneShipTwinEventType;
  /** Unique UUID v4 per emitted domain event (stored in `DomainEventLog.id`). */
  eventId: string;
  /** Owner organization ID (tenant boundary). */
  orgId: string;
  /** Target shipment aggregate ID. */
  shipmentId: string;
  /** Source record ID & monotonic revision/version (e.g. `documentVersion:2`, `snapshot:uuid`). */
  sourceRevision: string;
  /** ISO-8601 UTC timestamp of when the domain change occurred. */
  occurredAt: string;
  /** Correlation ID linking related events from a single request/job. */
  correlationId: string;
  /** Forward-compatible event schema version. */
  schemaVersion: typeof ONESHIP_TWIN_EVENT_SCHEMA_VERSION;
  /** Deterministic idempotency key: `${eventName}:${shipmentId}:${sourceRevision}`. */
  idempotencyKey: string;
  /** Domain-specific event payload. */
  payload: TPayload;
}

export interface EventContractSpec {
  eventName: OneShipTwinEventType;
  triggerSource: string;
  idempotencyStrategy: string;
  affectsDomains: readonly string[];
}

export const ONESHIP_TWIN_EVENT_CATALOG: readonly EventContractSpec[] = Object.freeze([
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.EXTERNAL_REFERENCE_ADDED,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/external-references',
    idempotencyStrategy: 'Dedupe by (externalRefId) + stateHashSha256 comparison on projection rebuild',
    affectsDomains: ['identity', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_INVITED,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/partners',
    idempotencyStrategy: 'Dedupe by (eventId) + stateHashSha256 comparison on projection rebuild',
    affectsDomains: ['participants', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_ACCEPTED,
    triggerSource: 'POST /api/v1/oneship/partners/:partnerId/accept',
    idempotencyStrategy: 'Dedupe by (eventId) + stateHashSha256 comparison on projection rebuild',
    affectsDomains: ['participants', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_REVOKED,
    triggerSource: 'DELETE /api/v1/oneship/shipments/:shipmentId/partners/:partnerId',
    idempotencyStrategy: 'Dedupe by (eventId) + stateHashSha256 comparison on projection rebuild',
    affectsDomains: ['participants', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/documents',
    idempotencyStrategy: 'Dedupe by (documentVersionId, version) + stateHashSha256 comparison',
    affectsDomains: ['documents', 'approvals', 'compliance', 'operations'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_QUARANTINED,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/documents (scanner fail)',
    idempotencyStrategy: 'Dedupe by (documentVersionId) + stateHashSha256 comparison',
    affectsDomains: ['documents', 'compliance', 'operations', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_VERIFIED,
    triggerSource: 'POST /api/v1/oneship/documents/:docVersionId/verify',
    idempotencyStrategy: 'Dedupe by (documentVersionId, approvalStatus, approvedAt) + stateHashSha256',
    affectsDomains: ['documents', 'extractions', 'approvals', 'compliance', 'operations'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.EXTRACTION_COMPLETED,
    triggerSource: 'documentProcessingWorker (COMPLETED)',
    idempotencyStrategy: 'Dedupe by (jobId, extractionResultId) + stateHashSha256',
    affectsDomains: ['documents', 'extractions', 'discrepancies', 'compliance', 'operations'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.EXTRACTION_FAILED,
    triggerSource: 'documentProcessingWorker (FAILED)',
    idempotencyStrategy: 'Dedupe by (jobId) + stateHashSha256',
    affectsDomains: ['documents', 'operations'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_DETECTED,
    triggerSource: 'DiscrepancyOrchestrator.runShipmentComparison',
    idempotencyStrategy: 'Dedupe by (shipmentId, latestDocumentIds) + stateHashSha256',
    affectsDomains: ['discrepancies', 'tasks', 'operations'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_UPDATED,
    triggerSource: 'PATCH /api/v1/oneship/discrepancies/:discrepancyId',
    idempotencyStrategy: 'Dedupe by (discrepancyId, reviewStatus, updatedAt) + stateHashSha256',
    affectsDomains: ['discrepancies', 'operations', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_COMMENTED,
    triggerSource: 'POST /api/v1/oneship/discrepancies/:discrepancyId/comments',
    idempotencyStrategy: 'Dedupe by (commentId) + stateHashSha256',
    affectsDomains: ['milestonesAndEvents', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.COMPLIANCE_EVALUATED,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/compliance/evaluate',
    idempotencyStrategy: 'Dedupe by (snapshotId) + stateHashSha256',
    affectsDomains: ['compliance', 'operations', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.COMPLIANCE_OVERRIDDEN,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/compliance/overrides',
    idempotencyStrategy: 'Dedupe by (overrideId) + stateHashSha256',
    affectsDomains: ['compliance', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.TASK_UPDATED,
    triggerSource: 'PATCH /api/v1/oneship/tasks/:taskId',
    idempotencyStrategy: 'Dedupe by (taskId, status, updatedAt) + stateHashSha256',
    affectsDomains: ['tasks', 'operations', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.SLA_ESCALATED,
    triggerSource: 'POST /api/v1/oneship/shipments/:shipmentId/sla/escalate',
    idempotencyStrategy: 'Dedupe by (shipmentId, escalatedAt) + stateHashSha256',
    affectsDomains: ['milestonesAndEvents', 'operations', 'audit'],
  },
  {
    eventName: ONESHIP_TWIN_EVENT_TYPES.WEBHOOK_RECEIVED,
    triggerSource: 'POST /api/v1/oneship/webhooks/events',
    idempotencyStrategy: 'Dedupe by IntegrationEvent(orgId, idempotencyKey) + stateHashSha256',
    affectsDomains: ['milestonesAndEvents', 'audit'],
  },
]);
