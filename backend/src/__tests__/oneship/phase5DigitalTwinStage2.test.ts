import type { PrismaClient } from '@prisma/client';
import { PgBossEventBus } from '../../events/PgBossEventBus';
import type { IQueueAdapter, QueueMessage, SubscribeAdapterOptions } from '../../queue/IQueueAdapter';
import {
  getDigitalTwinProjectionMetrics,
  resetDigitalTwinProjectionMetrics,
  ShipmentDigitalTwinProjection,
} from '../../events/projections/ShipmentDigitalTwinProjection';
import { ONESHIP_TWIN_EVENT_TYPES } from '../../services/docIntelligence/digitalTwin/eventContracts';
import {
  buildOneShipDomainEvent,
  fanOutOneShipOutboxEvent,
  persistOneShipOutboxEvent,
  setOneShipEventBusForTests,
} from '../../services/docIntelligence/digitalTwin/OneShipEventEmitter';
import {
  getOrBuildDigitalTwin,
  reconcileShipmentDigitalTwin,
} from '../../services/docIntelligence/digitalTwin/DigitalTwinService';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHIPMENT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_ID = '99999999-9999-4999-8999-999999999991';

/**
 * Faithful in-memory IQueueAdapter that exercises the REAL PgBossEventBus
 * subscription, fan-out, retry limit, and `.dead` dead-letter queue semantics.
 */
class RetryingDlqQueueAdapter implements IQueueAdapter {
  public handlers = new Map<string, { fn: (msg: QueueMessage) => Promise<void>; retryLimit: number }>();
  public deadLetterMessages = new Map<string, Array<{ message: QueueMessage; error: string }>>();
  public publishedCount = 0;

  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async getQueueStats(): Promise<any> { return { queued: 0, active: 0, completed: 0, failed: 0 }; }
  async getAllQueueStats(): Promise<any[]> { return []; }
  async peekJobs(): Promise<any[]> { return []; }
  async purgeQueue(): Promise<number> { return 0; }
  async retryFailedJobs(): Promise<number> { return 0; }
  async getDeadLetterJobs(): Promise<any[]> { return []; }
  async retryDeadLetterJob(): Promise<boolean> { return false; }

  async subscribe(
    queueName: string,
    handler: (message: QueueMessage) => Promise<void>,
    options?: SubscribeAdapterOptions,
  ): Promise<void> {
    this.handlers.set(queueName, { fn: handler, retryLimit: (options as any)?.retryLimit ?? 3 });
  }

  async publish(queueName: string, message: QueueMessage): Promise<string> {
    this.publishedCount++;
    const entry = this.handlers.get(queueName);
    if (!entry) return `job-${this.publishedCount}`;

    const maxAttempts = entry.retryLimit + 1;
    let lastErr = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await entry.fn(message);
        return `job-${this.publishedCount}`;
      } catch (err: any) {
        lastErr = err?.message ?? String(err);
        if (err?.permanent === true) {
          break; // Immediate DLQ routing on permanent validation errors (F-2.2)
        }
      }
    }

    // Exhausted retries -> route to <queueName>.dead DLQ
    const dlqName = `${queueName}.dead`;
    const list = this.deadLetterMessages.get(dlqName) ?? [];
    list.push({ message, error: lastErr });
    this.deadLetterMessages.set(dlqName, list);
    return `job-${this.publishedCount}`;
  }
}

function buildMultiShipmentMockPrisma() {
  const shipments = new Map<string, { id: string; orgId: string; reference: string; status: string; updatedAt: Date }>([
    [SHIPMENT_A, { id: SHIPMENT_A, orgId: ORG_A, reference: 'SHP-A-001', status: 'in_transit', updatedAt: new Date('2026-11-30T10:00:00Z') }],
    [SHIPMENT_B, { id: SHIPMENT_B, orgId: ORG_A, reference: 'SHP-B-002', status: 'booked', updatedAt: new Date('2026-11-30T10:00:00Z') }],
  ]);

  const twinStates = new Map<string, any>();
  const checkpoints: any[] = [];
  const outboxEvents: any[] = [];
  let forceDbFailureCount = 0;

  const prismaOps: any = {
    domainEventLog: {
      create: jest.fn(async ({ data }: any) => {
        outboxEvents.push(data);
        return data;
      }),
    },
    shipment: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (forceDbFailureCount > 0) {
          forceDbFailureCount--;
          throw new Error('Simulated PostgreSQL transient connection failure');
        }
        const s = shipments.get(where.id);
        if (!s || (where.orgId && s.orgId !== where.orgId)) return null;
        return {
          ...s,
          createdAt: new Date('2026-11-29T08:00:00Z'),
          pickupDate: null,
          deliveryDate: null,
          trackingNumber: null,
          origin: { name: 'Mumbai', city: 'Mumbai', country: 'India' },
          destination: { name: 'Hamburg', city: 'Hamburg', country: 'Germany' },
          externalReferences: [],
          partners: [],
        };
      }),
    },
    organization: { findMany: jest.fn(async () => [{ id: ORG_A, name: 'Mumbai Exports Ltd' }]) },
    user: { findMany: jest.fn(async () => [{ id: USER_ID, organizationId: ORG_A, email: 'e@test.io', firstName: 'A', lastName: 'B' }]) },
    shipmentPartner: { findFirst: jest.fn(async () => null) },
    documentVersion: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    documentExtractionResult: { findFirst: jest.fn(async () => null) },
    shipmentExternalReference: { findFirst: jest.fn(async () => null) },
    documentDiscrepancy: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    issue: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    shipmentComplianceSnapshot: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    complianceFindingOverride: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    shipmentEvent: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    integrationEvent: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    auditLog: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    shipmentDigitalTwinState: {
      findFirst: jest.fn(async ({ where }: any) => {
        const row = twinStates.get(where.shipmentId);
        if (!row || row.orgId !== where.orgId) return null;
        return { ...row };
      }),
      create: jest.fn(async ({ data }: any) => {
        if (twinStates.has(data.shipmentId)) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
        twinStates.set(data.shipmentId, row);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = twinStates.get(where.shipmentId);
        if (!row || row.orgId !== where.orgId) return { count: 0 };
        if (where.twinVersion !== undefined && row.twinVersion !== where.twinVersion) return { count: 0 };
        twinStates.set(where.shipmentId, { ...row, ...data, updatedAt: new Date() });
        return { count: 1 };
      }),
    },
    shipmentTwinCheckpoint: {
      create: jest.fn(async ({ data }: any) => {
        if (checkpoints.some((c) => c.shipmentId === data.shipmentId && c.twinVersion === data.twinVersion)) {
          const err: any = new Error('Duplicate checkpoint');
          err.code = 'P2002';
          throw err;
        }
        const cp = { id: `cp-${checkpoints.length + 1}`, createdAt: new Date(), ...data };
        checkpoints.push(cp);
        return cp;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        checkpoints.filter((c) => c.orgId === where.orgId && c.shipmentId === where.shipmentId),
      ),
      findFirst: jest.fn(async ({ where }: any) =>
        checkpoints.find(
          (c) => c.orgId === where.orgId && c.shipmentId === where.shipmentId && c.twinVersion === where.twinVersion,
        ) ?? null,
      ),
    },
  };

  const prisma = {
    ...prismaOps,
    $transaction: jest.fn(async (fn: any) => fn(prismaOps)),
  } as unknown as PrismaClient;

  return {
    prisma,
    shipments,
    twinStates,
    checkpoints,
    outboxEvents,
    setForceDbFailureCount: (n: number) => { forceDbFailureCount = n; },
  };
}

describe('OneShip Phase 5 Stage 2 — Event-Driven Digital Twin Integration (PgBossEventBus)', () => {
  beforeEach(() => {
    resetDigitalTwinProjectionMetrics();
    setOneShipEventBusForTests(null);
  });

  afterEach(() => {
    setOneShipEventBusForTests(null);
  });

  it('exercises real PgBossEventBus transactional outbox -> fanOut -> ShipmentDigitalTwinProjection -> checkpoint creation & freshness', async () => {
    const env = buildMultiShipmentMockPrisma();
    const queue = new RetryingDlqQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), projection.options);
    await eventBus.start();
    setOneShipEventBusForTests(eventBus);

    // 1. Atomic outbox persist inside tx + post-commit fanOut
    const evt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'documentVersion:doc-1:v1',
      actorId: USER_ID,
      payload: { documentVersionId: 'doc-1' },
    });

    await env.prisma.$transaction(async (tx) => {
      await persistOneShipOutboxEvent(tx, evt);
    });
    expect(env.outboxEvents).toHaveLength(1);
    expect(env.twinStates.has(SHIPMENT_A)).toBe(false); // Never projected before post-commit fanOut

    await fanOutOneShipOutboxEvent(evt, true);

    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.twinStates.get(SHIPMENT_A)?.lastEventId).toBe(evt.id);
    expect(env.checkpoints).toHaveLength(1);
    const metrics = getDigitalTwinProjectionMetrics();
    expect(metrics.processedCount).toBe(1);
    expect(metrics.checkpointsCreatedCount).toBe(1);
    expect(metrics.lastLatencyMs).not.toBeNull();
  });

  it('handles duplicate delivery and crash-after-projection-before-ack idempotently (zero duplicate checkpoints)', async () => {
    const env = buildMultiShipmentMockPrisma();
    const queue = new RetryingDlqQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), projection.options);
    await eventBus.start();

    const evt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_ACCEPTED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'partner:p-1:ACCEPTED',
    });

    // Deliver the exact same event twice (simulating pg-boss redelivery after worker crash before ack)
    await eventBus.publish(evt);
    await eventBus.fanOut(evt);

    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);
    expect(getDigitalTwinProjectionMetrics().idempotentSkippedCount).toBe(1);
  });

  it('prevents out-of-order stale events from rolling back a newer projection', async () => {
    const env = buildMultiShipmentMockPrisma();
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    // Project newer state (2026-12-01)
    env.shipments.get(SHIPMENT_A)!.status = 'delivered';
    env.shipments.get(SHIPMENT_A)!.updatedAt = new Date('2026-12-01T12:00:00Z');
    await projection.handle(
      buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.WEBHOOK_RECEIVED,
        orgId: ORG_A,
        shipmentId: SHIPMENT_A,
        sourceRevision: 'evt:newer',
      }),
    );
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);

    // Simulate out-of-order older authoritative snapshot read -> stale worker rejected
    env.shipments.get(SHIPMENT_A)!.updatedAt = new Date('2026-11-29T08:00:00Z');
    await projection.handle(
      buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
        orgId: ORG_A,
        shipmentId: SHIPMENT_A,
        sourceRevision: 'evt:older',
      }),
    );

    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);
    expect(getDigitalTwinProjectionMetrics().staleRejectedCount).toBe(1);
  });

  it('handles concurrent events for the same shipment AND different shipments cleanly', async () => {
    const env = buildMultiShipmentMockPrisma();
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    const evtA1 = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'doc:a1',
    });
    const evtA2 = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.COMPLIANCE_EVALUATED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'comp:a2',
    });
    const evtB1 = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_INVITED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_B,
      sourceRevision: 'partner:b1',
    });

    await Promise.all([projection.handle(evtA1), projection.handle(evtA2), projection.handle(evtB1)]);

    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.twinStates.get(SHIPMENT_B)?.twinVersion).toBe(1);
    expect(env.checkpoints.filter((c) => c.shipmentId === SHIPMENT_A)).toHaveLength(1);
    expect(env.checkpoints.filter((c) => c.shipmentId === SHIPMENT_B)).toHaveLength(1);
  });

  it('recovers from transient DB failure on retry and routes persistent failure to .dead DLQ on retry exhaustion', async () => {
    const env = buildMultiShipmentMockPrisma();
    const queue = new RetryingDlqQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), {
      ...projection.options,
      retryLimit: 2,
    });
    await eventBus.start();

    // 1. Transient failure (1 DB error -> succeeds on retry #2; zero DLQ)
    env.setForceDbFailureCount(1);
    const evtOk = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_VERIFIED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'doc:v1:APPROVED',
    });
    await eventBus.publish(evtOk);
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(queue.deadLetterMessages.size).toBe(0);

    // 2. Persistent DB failure exceeding retryLimit -> routed to evt.projection.shipment_digital_twin.dead
    env.shipments.get(SHIPMENT_B)!.updatedAt = new Date('2026-11-30T12:00:00Z');
    env.setForceDbFailureCount(10);
    const evtFail = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.TASK_UPDATED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_B,
      sourceRevision: 'task:t1',
    });
    await eventBus.publish(evtFail);

    const dlqKey = `evt.${projection.name}.dead`;
    expect(queue.deadLetterMessages.get(dlqKey)).toHaveLength(1);
    expect(getDigitalTwinProjectionMetrics().failureCount).toBeGreaterThanOrEqual(3);
  });

  it('rejects cross-tenant events, skips incompatible future schema versions, and recovers missed events via reconciliation', async () => {
    const env = buildMultiShipmentMockPrisma();
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    // 1. Cross-tenant forged event (ORG_B targeting ORG_A's SHIPMENT_A) -> rejected!
    const forged = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_B,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'forged:1',
    });
    await projection.handle(forged);
    expect(env.twinStates.has(SHIPMENT_A)).toBe(false);
    expect(getDigitalTwinProjectionMetrics().crossTenantRejectedCount).toBe(1);

    // 2. Unsupported future schemaVersion -> throws PermanentEventValidationError for immediate DLQ routing (F-2.2)
    const futureEvt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'future:1',
    });
    futureEvt.metadata.schemaVersion = 99;
    await expect(projection.handle(futureEvt)).rejects.toMatchObject({
      permanent: true,
      code: 'UNSUPPORTED_SCHEMA_VERSION',
    });
    expect(env.twinStates.has(SHIPMENT_A)).toBe(false);
    expect(getDigitalTwinProjectionMetrics().incompatibleSchemaSkippedCount).toBe(1);

    // 3. Missed event recovery: build v1, mutate Shipment directly without emitting event -> stale -> reconcile -> v2
    const v1 = await getOrBuildDigitalTwin(env.prisma, ORG_A, SHIPMENT_A);
    expect(v1.twinVersion).toBe(1);

    env.shipments.get(SHIPMENT_A)!.status = 'delivered';
    env.shipments.get(SHIPMENT_A)!.updatedAt = new Date('2026-12-02T10:00:00Z');
    const stale = await getOrBuildDigitalTwin(env.prisma, ORG_A, SHIPMENT_A);
    expect(stale.isStale).toBe(true);

    const rec = await reconcileShipmentDigitalTwin(env.prisma, ORG_A, SHIPMENT_A, {
      triggerEventType: 'twin.manual_reconcile',
    });
    expect(rec.record.twinVersion).toBe(2);
    expect(rec.createdCheckpoint).toBe(true);
    expect(env.checkpoints).toHaveLength(2);
  });
});
