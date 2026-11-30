import type { PrismaClient } from '@prisma/client';
import type { DomainEvent } from '../DomainEvent.js';
import type { IEventHandler } from '../IEventHandler.js';
import type { SubscribeOptions } from '../IEventBus.js';
import { reconcileShipmentDigitalTwin } from '../../services/docIntelligence/digitalTwin/DigitalTwinService.js';

/**
 * ShipmentDigitalTwinProjection — Phase 5 Stage 2 CQRS event-driven projection handler.
 *
 * Subscribes to `shipment.*`, `tracking.*`, `issue.*`, and `oneship.*` domain events
 * on Open TMS's existing `PgBossEventBus` (queue `evt.projection.shipment_digital_twin`,
 * automatic DLQ `evt.projection.shipment_digital_twin.dead`).
 *
 * Invariants:
 * - Events ONLY trigger authoritative rebuilds; event payloads NEVER independently
 *   overwrite canonical Digital Twin fields.
 * - Cross-tenant events (event.orgId !== shipment.orgId) are rejected before rebuild.
 * - Duplicate deliveries (matching lastEventId or identical stateHashSha256) never
 *   create duplicate checkpoints.
 * - Transient DB / CAS failures re-throw so pg-boss retries with backoff & routes
 *   exhausted failures to the dead-letter queue.
 */

const MAX_SUPPORTED_EVENT_SCHEMA_VERSION = 1;
const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export type PermanentEventErrorCode =
  | 'MALFORMED_EVENT_ENVELOPE'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'INVALID_IDENTIFIERS'
  | 'MALFORMED_PAYLOAD';

/**
 * Thrown for permanent, non-retryable event validation failures.
 * `PgBossQueueAdapter` recognizes `permanent === true` and routes the message
 * directly to `evt.projection.shipment_digital_twin.dead` without pointless retries.
 */
export class PermanentEventValidationError extends Error {
  readonly permanent = true;
  readonly code: PermanentEventErrorCode;

  constructor(code: PermanentEventErrorCode, message: string) {
    super(message);
    this.name = 'PermanentEventValidationError';
    this.code = code;
  }
}

export interface DigitalTwinProjectionMetrics {
  processedCount: number;
  checkpointsCreatedCount: number;
  idempotentSkippedCount: number;
  staleRejectedCount: number;
  crossTenantRejectedCount: number;
  incompatibleSchemaSkippedCount: number;
  malformedEventCount: number;
  failureCount: number;
  lastProcessedEventId: string | null;
  lastProcessedAt: string | null;
  lastLatencyMs: number | null;
  lastErrorCategory: string | null;
  lastError: string | null;
}

const projectionMetrics: DigitalTwinProjectionMetrics = {
  processedCount: 0,
  checkpointsCreatedCount: 0,
  idempotentSkippedCount: 0,
  staleRejectedCount: 0,
  crossTenantRejectedCount: 0,
  incompatibleSchemaSkippedCount: 0,
  malformedEventCount: 0,
  failureCount: 0,
  lastProcessedEventId: null,
  lastProcessedAt: null,
  lastLatencyMs: null,
  lastErrorCategory: null,
  lastError: null,
};

export function getDigitalTwinProjectionMetrics(): Readonly<DigitalTwinProjectionMetrics> {
  return { ...projectionMetrics };
}

export function resetDigitalTwinProjectionMetrics(): void {
  projectionMetrics.processedCount = 0;
  projectionMetrics.checkpointsCreatedCount = 0;
  projectionMetrics.idempotentSkippedCount = 0;
  projectionMetrics.staleRejectedCount = 0;
  projectionMetrics.crossTenantRejectedCount = 0;
  projectionMetrics.incompatibleSchemaSkippedCount = 0;
  projectionMetrics.malformedEventCount = 0;
  projectionMetrics.failureCount = 0;
  projectionMetrics.lastProcessedEventId = null;
  projectionMetrics.lastProcessedAt = null;
  projectionMetrics.lastLatencyMs = null;
  projectionMetrics.lastErrorCategory = null;
  projectionMetrics.lastError = null;
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value.trim());
}

function extractShipmentId(event: DomainEvent): string | null {
  if (event.entityType === 'shipment' && typeof event.entityId === 'string' && event.entityId.trim()) {
    return event.entityId.trim();
  }
  const payload =
    event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : {};
  if (typeof payload.shipmentId === 'string' && payload.shipmentId.trim()) {
    return payload.shipmentId.trim();
  }
  if (
    payload.sourceEntityType === 'shipment' &&
    typeof payload.sourceEntityId === 'string' &&
    payload.sourceEntityId.trim()
  ) {
    return payload.sourceEntityId.trim();
  }
  return null;
}

export class ShipmentDigitalTwinProjection implements IEventHandler {
  readonly name = 'projection.shipment_digital_twin';
  readonly eventPatterns = ['shipment.*', 'tracking.*', 'issue.*', 'oneship.*'];
  readonly options: SubscribeOptions = {
    concurrency: 2,
    priority: 4,
    retryLimit: 5,
    expireInSeconds: 600,
    pollingIntervalSeconds: 0.5,
  };

  constructor(private prisma: PrismaClient) {}

  /**
   * Persist a sanitized operational audit entry for permanently rejected events.
   * Strictly excludes commercial payloads, PII, secrets, and raw stack traces.
   */
  private async recordSanitizedRejectionAudit(params: {
    orgId: string | null;
    entityId: string;
    reasonCode: PermanentEventErrorCode;
    eventId: string | null;
    eventType: string | null;
    schemaVersion: number | null;
  }): Promise<void> {
    if (!params.orgId || !isSafeIdentifier(params.orgId)) return;
    if (!(this.prisma as any)?.auditLog?.create) return;
    try {
      await this.prisma.auditLog.create({
        data: {
          orgId: params.orgId,
          entityType: 'shipment_digital_twin',
          entityId: params.entityId.slice(0, 128),
          action: 'digital_twin.event_rejected',
          description: `Rejected Digital Twin event (${params.reasonCode})`,
          userId: null,
          changes: {
            reasonCode: params.reasonCode,
            eventId: params.eventId ? params.eventId.slice(0, 128) : null,
            eventType: params.eventType ? params.eventType.slice(0, 128) : null,
            schemaVersion: params.schemaVersion,
          } as any,
        },
      });
    } catch {
      // Operational audit write failure must never block DLQ routing
    }
  }

  async handle(event: DomainEvent): Promise<void> {
    const startedMs = Date.now();

    // 1. Validate envelope fields — malformed envelopes route directly to DLQ (no pointless retries)
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event.id !== 'string' ||
      !event.id.trim() ||
      typeof event.type !== 'string' ||
      !event.type.trim() ||
      typeof event.orgId !== 'string' ||
      !event.orgId.trim()
    ) {
      projectionMetrics.malformedEventCount++;
      projectionMetrics.failureCount++;
      projectionMetrics.lastErrorCategory = 'MALFORMED_EVENT_ENVELOPE';
      projectionMetrics.lastError = 'MALFORMED_EVENT_ENVELOPE';
      console.error('[ShipmentDigitalTwinProjection] Rejecting malformed domain event envelope -> DLQ');
      throw new PermanentEventValidationError(
        'MALFORMED_EVENT_ENVELOPE',
        'Domain event envelope missing required id, type, or orgId',
      );
    }

    if (!isSafeIdentifier(event.orgId) || !isSafeIdentifier(event.id)) {
      projectionMetrics.malformedEventCount++;
      projectionMetrics.failureCount++;
      projectionMetrics.lastErrorCategory = 'INVALID_IDENTIFIERS';
      projectionMetrics.lastError = 'INVALID_IDENTIFIERS';
      console.error(
        `[ShipmentDigitalTwinProjection] Rejecting event with invalid identifiers (${event.type}) -> DLQ`,
      );
      throw new PermanentEventValidationError(
        'INVALID_IDENTIFIERS',
        'Domain event contains invalid orgId or event id format',
      );
    }

    // 2. Validate schema version compatibility — unsupported versions route directly to DLQ
    const rawSchemaVersion = event.metadata?.schemaVersion ?? 1;
    if (
      typeof rawSchemaVersion !== 'number' ||
      !Number.isInteger(rawSchemaVersion) ||
      rawSchemaVersion < 1 ||
      rawSchemaVersion > MAX_SUPPORTED_EVENT_SCHEMA_VERSION
    ) {
      projectionMetrics.incompatibleSchemaSkippedCount++;
      projectionMetrics.failureCount++;
      projectionMetrics.lastErrorCategory = 'UNSUPPORTED_SCHEMA_VERSION';
      projectionMetrics.lastError = 'UNSUPPORTED_SCHEMA_VERSION';
      await this.recordSanitizedRejectionAudit({
        orgId: event.orgId,
        entityId: typeof event.entityId === 'string' && event.entityId.trim() ? event.entityId.trim() : event.id,
        reasonCode: 'UNSUPPORTED_SCHEMA_VERSION',
        eventId: event.id,
        eventType: event.type,
        schemaVersion: typeof rawSchemaVersion === 'number' ? rawSchemaVersion : null,
      });
      console.error(
        `[ShipmentDigitalTwinProjection] Rejecting event ${event.id} (${event.type}) with unsupported schemaVersion=${String(rawSchemaVersion)} -> DLQ`,
      );
      throw new PermanentEventValidationError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `Unsupported Digital Twin event schemaVersion=${String(rawSchemaVersion)}`,
      );
    }

    // 3. Validate payload shape for OneShip contracts
    if (
      event.type.startsWith('oneship.') &&
      (event.payload === null || typeof event.payload !== 'object' || Array.isArray(event.payload))
    ) {
      projectionMetrics.malformedEventCount++;
      projectionMetrics.failureCount++;
      projectionMetrics.lastErrorCategory = 'MALFORMED_PAYLOAD';
      projectionMetrics.lastError = 'MALFORMED_PAYLOAD';
      await this.recordSanitizedRejectionAudit({
        orgId: event.orgId,
        entityId: typeof event.entityId === 'string' && event.entityId.trim() ? event.entityId.trim() : event.id,
        reasonCode: 'MALFORMED_PAYLOAD',
        eventId: event.id,
        eventType: event.type,
        schemaVersion: rawSchemaVersion,
      });
      console.error(
        `[ShipmentDigitalTwinProjection] Rejecting OneShip event ${event.id} (${event.type}) with malformed payload -> DLQ`,
      );
      throw new PermanentEventValidationError(
        'MALFORMED_PAYLOAD',
        'OneShip domain event payload must be a JSON object',
      );
    }

    const shipmentId = extractShipmentId(event);
    if (!shipmentId) {
      // OneShip and explicit entityType='shipment' events MUST carry a valid shipmentId
      if (event.type.startsWith('oneship.') || event.entityType === 'shipment') {
        projectionMetrics.malformedEventCount++;
        projectionMetrics.failureCount++;
        projectionMetrics.lastErrorCategory = 'INVALID_IDENTIFIERS';
        projectionMetrics.lastError = 'INVALID_IDENTIFIERS';
        await this.recordSanitizedRejectionAudit({
          orgId: event.orgId,
          entityId: event.id,
          reasonCode: 'INVALID_IDENTIFIERS',
          eventId: event.id,
          eventType: event.type,
          schemaVersion: rawSchemaVersion,
        });
        console.error(
          `[ShipmentDigitalTwinProjection] Rejecting shipment-scoped event ${event.id} (${event.type}) missing shipmentId -> DLQ`,
        );
        throw new PermanentEventValidationError(
          'INVALID_IDENTIFIERS',
          'Shipment-scoped event is missing a valid shipmentId',
        );
      }
      return; // Not shipment-scoped (e.g. non-shipment Issue)
    }

    if (!isSafeIdentifier(shipmentId)) {
      projectionMetrics.malformedEventCount++;
      projectionMetrics.failureCount++;
      projectionMetrics.lastErrorCategory = 'INVALID_IDENTIFIERS';
      projectionMetrics.lastError = 'INVALID_IDENTIFIERS';
      await this.recordSanitizedRejectionAudit({
        orgId: event.orgId,
        entityId: event.id,
        reasonCode: 'INVALID_IDENTIFIERS',
        eventId: event.id,
        eventType: event.type,
        schemaVersion: rawSchemaVersion,
      });
      throw new PermanentEventValidationError(
        'INVALID_IDENTIFIERS',
        'Shipment ID failed identifier validation',
      );
    }

    try {
      // 4. Enforce strict tenant isolation: event.orgId must match authoritative Shipment.orgId
      const shipment = await this.prisma.shipment.findFirst({
        where: { id: shipmentId, orgId: event.orgId },
        select: { id: true, orgId: true },
      });
      if (!shipment) {
        projectionMetrics.crossTenantRejectedCount++;
        console.warn(
          `[ShipmentDigitalTwinProjection] Rejected event ${event.id} (${event.type}): shipment ${shipmentId} not found in org ${event.orgId}`,
        );
        return;
      }

      // 5. Fast event-ID deduplication (handles pg-boss redelivery after crash-before-ack)
      const existing = await this.prisma.shipmentDigitalTwinState.findFirst({
        where: { shipmentId, orgId: event.orgId },
        select: { lastEventId: true },
      });
      if (existing?.lastEventId && existing.lastEventId === event.id) {
        projectionMetrics.idempotentSkippedCount++;
        return;
      }

      // 6. Rebuild deterministically from authoritative PostgreSQL state via CAS + immutable checkpoints
      const result = await reconcileShipmentDigitalTwin(this.prisma, event.orgId, shipmentId, {
        triggerEventType: event.type,
        triggerEventId: event.id,
        actorId: event.actorId ?? null,
        correlationId: event.metadata?.correlationId ?? event.id,
      });

      projectionMetrics.processedCount++;
      if (result.createdCheckpoint) projectionMetrics.checkpointsCreatedCount++;
      if (result.idempotentNoOp) projectionMetrics.idempotentSkippedCount++;
      if (result.staleRejected) projectionMetrics.staleRejectedCount++;
      projectionMetrics.lastProcessedEventId = event.id;
      projectionMetrics.lastProcessedAt = new Date().toISOString();
      projectionMetrics.lastLatencyMs = Math.max(0, Date.now() - startedMs);
      projectionMetrics.lastErrorCategory = null;
      projectionMetrics.lastError = null;
    } catch (err: any) {
      if (err instanceof PermanentEventValidationError) {
        throw err;
      }
      projectionMetrics.failureCount++;
      const category =
        typeof err?.code === 'string' && SAFE_ID_PATTERN.test(err.code)
          ? err.code
          : typeof err?.name === 'string' && SAFE_ID_PATTERN.test(err.name)
            ? err.name
            : 'TRANSIENT_PROJECTION_ERROR';
      projectionMetrics.lastErrorCategory = category;
      projectionMetrics.lastError = err?.message ?? String(err);
      console.error(
        `[ShipmentDigitalTwinProjection] Failed projecting shipment=${shipmentId} for event=${event.id} (${event.type}): ${category}`,
      );
      // Re-throw so PgBossQueueAdapter retries with exponential backoff and dead-letters on exhaustion
      throw err;
    }
  }
}
