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

export interface DigitalTwinProjectionMetrics {
  processedCount: number;
  checkpointsCreatedCount: number;
  idempotentSkippedCount: number;
  staleRejectedCount: number;
  crossTenantRejectedCount: number;
  incompatibleSchemaSkippedCount: number;
  failureCount: number;
  lastProcessedEventId: string | null;
  lastProcessedAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
}

const projectionMetrics: DigitalTwinProjectionMetrics = {
  processedCount: 0,
  checkpointsCreatedCount: 0,
  idempotentSkippedCount: 0,
  staleRejectedCount: 0,
  crossTenantRejectedCount: 0,
  incompatibleSchemaSkippedCount: 0,
  failureCount: 0,
  lastProcessedEventId: null,
  lastProcessedAt: null,
  lastLatencyMs: null,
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
  projectionMetrics.failureCount = 0;
  projectionMetrics.lastProcessedEventId = null;
  projectionMetrics.lastProcessedAt = null;
  projectionMetrics.lastLatencyMs = null;
  projectionMetrics.lastError = null;
}

function extractShipmentId(event: DomainEvent): string | null {
  if (event.entityType === 'shipment' && typeof event.entityId === 'string' && event.entityId.trim()) {
    return event.entityId.trim();
  }
  const payload = (event.payload ?? {}) as Record<string, unknown>;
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

  async handle(event: DomainEvent): Promise<void> {
    const startedMs = Date.now();

    // 1. Validate envelope & schema version compatibility
    if (!event || typeof event.id !== 'string' || typeof event.type !== 'string' || typeof event.orgId !== 'string') {
      projectionMetrics.incompatibleSchemaSkippedCount++;
      console.warn('[ShipmentDigitalTwinProjection] Skipping malformed domain event envelope');
      return;
    }

    const schemaVersion = event.metadata?.schemaVersion ?? 1;
    if (typeof schemaVersion !== 'number' || schemaVersion < 1 || schemaVersion > MAX_SUPPORTED_EVENT_SCHEMA_VERSION) {
      projectionMetrics.incompatibleSchemaSkippedCount++;
      console.warn(
        `[ShipmentDigitalTwinProjection] Skipping event ${event.id} (${event.type}) with unsupported schemaVersion=${schemaVersion}`,
      );
      return;
    }

    const shipmentId = extractShipmentId(event);
    if (!shipmentId) {
      return; // Not shipment-scoped (e.g. non-shipment Issue)
    }

    try {
      // 2. Enforce strict tenant isolation: event.orgId must match authoritative Shipment.orgId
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

      // 3. Fast event-ID deduplication (handles pg-boss redelivery after crash-before-ack)
      const existing = await this.prisma.shipmentDigitalTwinState.findFirst({
        where: { shipmentId, orgId: event.orgId },
        select: { lastEventId: true },
      });
      if (existing?.lastEventId && existing.lastEventId === event.id) {
        projectionMetrics.idempotentSkippedCount++;
        return;
      }

      // 4. Rebuild deterministically from authoritative PostgreSQL state via CAS + immutable checkpoints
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
      projectionMetrics.lastError = null;
    } catch (err: any) {
      projectionMetrics.failureCount++;
      projectionMetrics.lastError = err?.message ?? String(err);
      console.error(
        `[ShipmentDigitalTwinProjection] Failed projecting shipment=${shipmentId} for event=${event.id} (${event.type}): ${projectionMetrics.lastError}`,
      );
      // Re-throw so PgBossQueueAdapter retries with exponential backoff and dead-letters on exhaustion
      throw err;
    }
  }
}
