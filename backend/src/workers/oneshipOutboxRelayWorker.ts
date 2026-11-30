/**
 * OneShip Durable Outbox Relay & Stale Digital Twin Reconciliation Sweeper (F-2.1).
 *
 * Provides two independent durability layers on top of PostgreSQL + pg-boss:
 *
 * 1. `runOneShipOutboxRelayBatch()`:
 *    Polls `DomainEventLog` for `oneship.*` rows where `dispatchedAt IS NULL` and
 *    either never claimed or whose claim lease (`dispatchClaimedAt`) has expired.
 *    Each row is atomically claimed via `updateMany`, published via
 *    `PgBossEventBus.fanOutStrict()`, and stamped `dispatchedAt = NOW()` ONLY after
 *    durable queue publication succeeds.
 *    Delivery guarantee: at-least-once (duplicates are safely absorbed by
 *    `ShipmentDigitalTwinProjection` event-ID deduplication, canonical state-hash
 *    idempotency, and optimistic CAS).
 *
 * 2. `runStaleTwinReconciliationSweep()`:
 *    Independent periodic safety net that checks bounded `ShipmentDigitalTwinState`
 *    rows using `detectStaleProjection()` strictly within each row's `orgId` and
 *    reconciles any stale projections idempotently.
 */

import type { PrismaClient } from '@prisma/client';
import type { DomainEvent } from '../events/DomainEvent.js';
import type { PgBossEventBus } from '../events/PgBossEventBus.js';
import {
  detectStaleProjection,
  reconcileShipmentDigitalTwin,
} from '../services/docIntelligence/digitalTwin/DigitalTwinService.js';

export const ONESHIP_OUTBOX_RELAY_QUEUE = 'oneship-outbox-relay';
export const DEFAULT_OUTBOX_LEASE_MS = 120_000; // 2 minutes
export const DEFAULT_OUTBOX_BATCH_SIZE = 50;
export const DEFAULT_STALE_SWEEP_BATCH_SIZE = 50;

export interface OutboxRelayBatchOptions {
  batchSize?: number;
  leaseTimeoutMs?: number;
  now?: Date;
}

export interface OutboxRelayBatchResult {
  scanned: number;
  claimed: number;
  dispatched: number;
  failed: number;
  skippedContended: number;
}

export interface StaleTwinSweepOptions {
  batchSize?: number;
  orgId?: string;
}

export interface StaleTwinSweepResult {
  scanned: number;
  staleFound: number;
  reconciled: number;
  failed: number;
}

/**
 * Scan, atomically claim, and durably dispatch undispatched OneShip outbox events.
 */
export async function runOneShipOutboxRelayBatch(
  prisma: PrismaClient,
  eventBus: Pick<PgBossEventBus, 'fanOut' | 'fanOutStrict'>,
  options: OutboxRelayBatchOptions = {},
): Promise<OutboxRelayBatchResult> {
  const batchSize = options.batchSize ?? DEFAULT_OUTBOX_BATCH_SIZE;
  const leaseTimeoutMs = options.leaseTimeoutMs ?? DEFAULT_OUTBOX_LEASE_MS;
  const now = options.now ?? new Date();
  const leaseCutoff = new Date(now.getTime() - leaseTimeoutMs);

  // tenancy-exempt: the outbox relay sweeps undispatched rows across all orgs, and every subsequent claim, dispatch, and update strictly scopes by row.orgId.
  const candidates = await prisma.domainEventLog.findMany({
    where: {
      type: { startsWith: 'oneship.' },
      dispatchedAt: null,
      OR: [
        { dispatchClaimedAt: null },
        { dispatchClaimedAt: { lt: leaseCutoff } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
  });

  const result: OutboxRelayBatchResult = {
    scanned: candidates.length,
    claimed: 0,
    dispatched: 0,
    failed: 0,
    skippedContended: 0,
  };

  for (const row of candidates) {
    // Atomic lease claim — guarantees concurrent relay workers cannot double-claim
    // the same outbox row within the active lease window.
    const claim = await prisma.domainEventLog.updateMany({
      where: {
        id: row.id,
        orgId: row.orgId,
        dispatchedAt: null,
        OR: [
          { dispatchClaimedAt: null },
          { dispatchClaimedAt: { lt: leaseCutoff } },
        ],
      },
      data: {
        dispatchClaimedAt: now,
        dispatchAttempts: { increment: 1 },
      },
    });

    if (claim.count === 0) {
      result.skippedContended++;
      continue;
    }

    result.claimed++;

    const domainEvent: DomainEvent = {
      id: row.id,
      type: row.type,
      timestamp: row.timestamp,
      orgId: row.orgId,
      actorId: row.actorId ?? null,
      entityType: row.entityType,
      entityId: row.entityId,
      payload: row.payload,
      metadata: ((row.metadata as unknown as DomainEvent['metadata']) ?? { source: 'system', schemaVersion: 1 }),
    };

    try {
      if (typeof eventBus.fanOutStrict === 'function') {
        await eventBus.fanOutStrict(domainEvent);
      } else {
        await eventBus.fanOut(domainEvent);
      }

      // Stamp dispatchedAt ONLY after durable queue publication succeeded.
      await prisma.domainEventLog.updateMany({
        where: {
          id: row.id,
          orgId: row.orgId,
          dispatchedAt: null,
        },
        data: {
          dispatchedAt: new Date(),
        },
      });
      result.dispatched++;
    } catch (err: any) {
      result.failed++;
      console.error(
        `[OneShipOutboxRelay] Dispatch failed for event ${row.id} (${row.type}, org=${row.orgId}): ${err?.message ?? err}`,
      );
      // Leave dispatchedAt=null; after leaseTimeoutMs the row becomes eligible again.
    }
  }

  return result;
}

/**
 * Independent periodic safety net: detect and reconcile stale Shipment Digital Twins
 * in bounded batches while strictly preserving tenant (`orgId`) boundaries.
 */
export async function runStaleTwinReconciliationSweep(
  prisma: PrismaClient,
  options: StaleTwinSweepOptions = {},
): Promise<StaleTwinSweepResult> {
  const batchSize = options.batchSize ?? DEFAULT_STALE_SWEEP_BATCH_SIZE;

  // tenancy-exempt: when orgId is omitted, the scheduled sweeper checks a bounded
  // slice of twins across orgs, and every freshness probe + reconcile call strictly
  // scopes by each row's authoritative row.orgId.
  const twins = await prisma.shipmentDigitalTwinState.findMany({
    where: options.orgId ? { orgId: options.orgId } : {},
    select: {
      orgId: true,
      shipmentId: true,
      lastSourceUpdatedAt: true,
    },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
  });

  const result: StaleTwinSweepResult = {
    scanned: twins.length,
    staleFound: 0,
    reconciled: 0,
    failed: 0,
  };

  for (const twin of twins) {
    try {
      const freshness = await detectStaleProjection(
        prisma,
        twin.orgId,
        twin.shipmentId,
        twin.lastSourceUpdatedAt,
      );
      if (!freshness.isStale) continue;

      result.staleFound++;
      await reconcileShipmentDigitalTwin(prisma, twin.orgId, twin.shipmentId, {
        triggerEventType: 'oneship.twin.reconcile_sweep',
        actorId: null,
      });
      result.reconciled++;
    } catch (err: any) {
      result.failed++;
      console.error(
        `[OneShipOutboxRelay] Stale Twin reconciliation failed for shipment=${twin.shipmentId} (org=${twin.orgId}): ${err?.message ?? err}`,
      );
    }
  }

  return result;
}

export function createOneShipOutboxRelayWorker(
  prisma: PrismaClient,
  eventBus: PgBossEventBus,
) {
  return async () => {
    const relay = await runOneShipOutboxRelayBatch(prisma, eventBus);
    const sweep = await runStaleTwinReconciliationSweep(prisma);

    if (relay.scanned > 0 || sweep.staleFound > 0) {
      console.log(
        `[OneShipOutboxRelay] Cycle complete — outbox(scanned=${relay.scanned}, dispatched=${relay.dispatched}, failed=${relay.failed}) ` +
          `staleSweep(scanned=${sweep.scanned}, stale=${sweep.staleFound}, reconciled=${sweep.reconciled}, failed=${sweep.failed})`,
      );
    }
  };
}

export async function registerOneShipOutboxRelaySchedule(
  boss: any,
  cronExpression?: string,
): Promise<void> {
  const cron = cronExpression || process.env.ONESHIP_OUTBOX_RELAY_CRON || '*/2 * * * *';

  try {
    // pg-boss v10+ requires the queue to exist before boss.schedule() is called
    if (typeof boss.createQueue === 'function') {
      await boss.createQueue(ONESHIP_OUTBOX_RELAY_QUEUE).catch(() => {});
    }
    await boss.schedule(ONESHIP_OUTBOX_RELAY_QUEUE, cron, {}, {
      retryLimit: 1,
      retryBackoff: true,
    });
    console.log(`[OneShipOutboxRelay] Scheduled with cron: ${cron}`);
  } catch (err: any) {
    console.warn(`[OneShipOutboxRelay] Failed to register schedule: ${err.message}`);
  }
}
