import { randomUUID } from 'node:crypto';
import { container } from '../../../di/container.js';
import { TOKENS } from '../../../di/tokens.js';
import type { DomainEvent } from '../../../events/DomainEvent.js';
import type { IEventBus } from '../../../events/IEventBus.js';
import type { PgBossEventBus } from '../../../events/PgBossEventBus.js';
import {
  ONESHIP_TWIN_EVENT_SCHEMA_VERSION,
  type OneShipTwinEventContract,
  type OneShipTwinEventType,
} from './eventContracts.js';

/**
 * Transactional outbox emitter for OneShip Phase 5 Stage 2.
 *
 * Reuses Open TMS's existing `PgBossEventBus` + `DomainEventLog` (zero new broker):
 * 1. `buildOneShipDomainEvent()` creates a schema-versioned `DomainEvent` carrying
 *    the `OneShipTwinEventContract` payload (`orgId`, `shipmentId`, `sourceRevision`,
 *    `occurredAt`, `correlationId`, `schemaVersion`, `idempotencyKey`).
 * 2. `persistOneShipOutboxEvent(tx, event)` writes atomically to `DomainEventLog`
 *    inside the caller's Prisma `$transaction` — never before commit.
 * 3. `fanOutOneShipOutboxEvent(event)` fans out AFTER commit via `PgBossEventBus.fanOut()`.
 *    If `fanOut` fails transiently after commit, the event remains durably stored in
 *    `DomainEventLog` and can be recovered via explicit Digital Twin reconciliation.
 */

export interface EmitOneShipEventParams {
  eventName: OneShipTwinEventType;
  orgId: string;
  shipmentId: string;
  sourceRevision: string;
  actorId?: string | null;
  correlationId?: string;
  source?: 'api' | 'worker' | 'webhook' | 'system';
  payload?: Record<string, unknown>;
}

let testEventBusOverride: IEventBus | null = null;

/** Allow integration tests to inject a specific `IEventBus` instance. */
export function setOneShipEventBusForTests(bus: IEventBus | null): void {
  testEventBusOverride = bus;
}

export function resolveEventBusSafe(): IEventBus | null {
  if (testEventBusOverride) return testEventBusOverride;
  try {
    return container.resolve<IEventBus>(TOKENS.IEventBus);
  } catch {
    return null;
  }
}

export function buildOneShipDomainEvent(
  params: EmitOneShipEventParams,
): DomainEvent<OneShipTwinEventContract> {
  const eventId = randomUUID();
  const occurredAt = new Date().toISOString();
  const correlationId = params.correlationId || eventId;
  const idempotencyKey = `${params.eventName}:${params.shipmentId}:${params.sourceRevision}`;

  const contractPayload: OneShipTwinEventContract = {
    eventName: params.eventName,
    eventId,
    orgId: params.orgId,
    shipmentId: params.shipmentId,
    sourceRevision: params.sourceRevision,
    occurredAt,
    correlationId,
    schemaVersion: ONESHIP_TWIN_EVENT_SCHEMA_VERSION,
    idempotencyKey,
    payload: params.payload ?? {},
  };

  return {
    id: eventId,
    type: params.eventName,
    timestamp: occurredAt,
    orgId: params.orgId,
    actorId: params.actorId ?? null,
    entityType: 'shipment',
    entityId: params.shipmentId,
    payload: contractPayload,
    metadata: {
      correlationId,
      source: params.source ?? 'api',
      schemaVersion: ONESHIP_TWIN_EVENT_SCHEMA_VERSION,
    },
  };
}

/**
 * Atomically persist a OneShip domain event to `DomainEventLog` inside an active
 * Prisma transaction (`tx`). Call `fanOutOneShipOutboxEvent(event)` ONLY after
 * `$transaction` resolves.
 */
export async function persistOneShipOutboxEvent(
  tx: any,
  event: DomainEvent<OneShipTwinEventContract>,
): Promise<boolean> {
  if (!tx?.domainEventLog?.create) {
    return false;
  }
  await tx.domainEventLog.create({
    data: {
      id: event.id,
      type: event.type,
      timestamp: event.timestamp,
      orgId: event.orgId,
      actorId: event.actorId,
      entityType: event.entityType,
      entityId: event.entityId,
      payload: event.payload as any,
      metadata: event.metadata as any,
    },
  });
  return true;
}

/**
 * Fan out an already-committed OneShip domain event via `PgBossEventBus.fanOutStrict()`.
 *
 * Durability invariant (F-2.1):
 * - `DomainEventLog.dispatchedAt` is stamped ONLY after `fanOutStrict()` succeeds.
 * - If `fanOutStrict()` throws (or process crashes before dispatch), `dispatchedAt`
 *   remains NULL so the periodic `oneshipOutboxRelayWorker` rediscovers and dispatches
 *   the persisted outbox row (at-least-once delivery; idempotent projection).
 * - Never throws to callers because the authoritative mutation + outbox row are
 *   already safely committed in PostgreSQL.
 */
export async function fanOutOneShipOutboxEvent(
  event: DomainEvent<OneShipTwinEventContract>,
  wasPersistedInTx = true,
  prisma?: any,
): Promise<void> {
  const bus = resolveEventBusSafe();
  if (!bus) return;

  try {
    const pgBus = bus as PgBossEventBus;
    if (wasPersistedInTx && typeof pgBus.fanOutStrict === 'function') {
      await pgBus.fanOutStrict(event);
    } else if (wasPersistedInTx && typeof pgBus.fanOut === 'function') {
      await pgBus.fanOut(event);
    } else {
      await bus.publish(event);
    }

    // Stamp dispatchedAt ONLY after durable queue publication succeeded.
    const db = prisma ?? resolvePrismaSafe();
    if (db?.domainEventLog?.updateMany) {
      await db.domainEventLog
        .updateMany({
          where: { id: event.id, orgId: event.orgId, dispatchedAt: null },
          data: { dispatchedAt: new Date() },
        })
        .catch((stampErr: any) => {
          console.warn(
            `[OneShipEventEmitter] Failed to stamp dispatchedAt for ${event.id}: ${stampErr?.message ?? stampErr}`,
          );
        });
    }
  } catch (err: any) {
    console.error(
      `[OneShipEventEmitter] Post-commit fan-out failed for ${event.type} (${event.id}, shipment=${event.entityId}); leaving dispatchedAt=null for outbox relay: ${err?.message ?? err}`,
    );
  }
}

function resolvePrismaSafe(): any {
  try {
    return container.resolve(TOKENS.PrismaClient);
  } catch {
    return null;
  }
}
