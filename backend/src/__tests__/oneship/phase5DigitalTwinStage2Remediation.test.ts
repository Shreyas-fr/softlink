import Fastify from 'fastify';
import { PgBossEventBus } from '../../events/PgBossEventBus.js';
import type { IQueueAdapter, QueueMessage, SubscribeAdapterOptions } from '../../queue/IQueueAdapter.js';
import {
  getDigitalTwinProjectionMetrics,
  PermanentEventValidationError,
  resetDigitalTwinProjectionMetrics,
  ShipmentDigitalTwinProjection,
} from '../../events/projections/ShipmentDigitalTwinProjection.js';
import {
  ONESHIP_TWIN_EVENT_CATALOG,
  ONESHIP_TWIN_EVENT_TYPES,
} from '../../services/docIntelligence/digitalTwin/eventContracts.js';
import {
  buildOneShipDomainEvent,
  fanOutOneShipOutboxEvent,
  persistOneShipOutboxEvent,
  setOneShipEventBusForTests,
} from '../../services/docIntelligence/digitalTwin/OneShipEventEmitter.js';
import {
  getOrBuildDigitalTwin,
} from '../../services/docIntelligence/digitalTwin/DigitalTwinService.js';
import {
  runOneShipOutboxRelayBatch,
  runStaleTwinReconciliationSweep,
} from '../../workers/oneshipOutboxRelayWorker.js';
import { oneshipDigitalTwinRoutes } from '../../routes/oneshipDigitalTwin.js';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHIPMENT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/**
 * In-memory queue adapter modeling PgBossQueueAdapter's F-2.2 permanent-error
 * immediate DLQ routing (1 attempt, 0 retries) and transient failure injection.
 */
class RemediationTestQueueAdapter implements IQueueAdapter {
  private handlers = new Map<string, { fn: (msg: QueueMessage) => Promise<void>; retryLimit: number }>();
  public deadLetterMessages = new Map<string, Array<{ message: QueueMessage; reasonCode: string; attempts: number }>>();
  public attemptCounts = new Map<string, number>();
  public failPublishCount = 0;
  public publishedCount = 0;

  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async getQueueStats(name: string) {
    const dlq = this.deadLetterMessages.get(`${name}.dead`) ?? [];
    return {
      name,
      queued: 0,
      active: 0,
      deferred: 0,
      failed: dlq.length,
      total: dlq.length,
      deadLetterQueue: `${name}.dead`,
    };
  }
  async getAllQueueStats() {
    return [];
  }
  async peekJobs() {
    return [];
  }
  async purgeQueue() {
    return 0;
  }
  async retryFailedJobs() {
    return 0;
  }

  async subscribe(
    queueName: string,
    handler: (message: QueueMessage) => Promise<void>,
    options?: SubscribeAdapterOptions,
  ): Promise<void> {
    this.handlers.set(queueName, { fn: handler, retryLimit: (options as any)?.retryLimit ?? 3 });
  }

  async publish(queueName: string, message: QueueMessage): Promise<string> {
    if (this.failPublishCount > 0) {
      this.failPublishCount--;
      throw new Error('Simulated pg-boss queue outage during post-commit publish');
    }

    this.publishedCount++;
    const entry = this.handlers.get(queueName);
    if (!entry) return `job-${this.publishedCount}`;

    const msgKey = String((message.payload as any)?.id ?? `msg-${this.publishedCount}`);
    const maxAttempts = entry.retryLimit + 1;
    let attempts = 0;
    let reasonCode = 'RETRY_EXHAUSTED';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts++;
      try {
        await entry.fn(message);
        this.attemptCounts.set(msgKey, (this.attemptCounts.get(msgKey) ?? 0) + attempts);
        return `job-${this.publishedCount}`;
      } catch (err: any) {
        if (err?.permanent === true) {
          reasonCode = err?.code || 'PERMANENT_ERROR';
          break; // Immediate DLQ routing — zero pointless retries!
        }
        reasonCode = err?.message ?? String(err);
      }
    }

    this.attemptCounts.set(msgKey, (this.attemptCounts.get(msgKey) ?? 0) + attempts);
    const dlqName = `${queueName}.dead`;
    const list = this.deadLetterMessages.get(dlqName) ?? [];
    list.push({ message, reasonCode, attempts });
    this.deadLetterMessages.set(dlqName, list);
    return `job-${this.publishedCount}`;
  }
}

interface OutboxRow {
  id: string;
  type: string;
  timestamp: string;
  orgId: string;
  actorId: string | null;
  entityType: string;
  entityId: string;
  payload: any;
  metadata: any;
  createdAt: Date;
  dispatchedAt: Date | null;
  dispatchClaimedAt: Date | null;
  dispatchAttempts: number;
}

function buildRemediationMockPrisma() {
  const shipments = new Map<string, { id: string; orgId: string; reference: string; status: string; updatedAt: Date }>([
    [SHIPMENT_A, { id: SHIPMENT_A, orgId: ORG_A, reference: 'SHP-REM-A', status: 'in_transit', updatedAt: new Date('2026-11-30T10:00:00Z') }],
    [SHIPMENT_B, { id: SHIPMENT_B, orgId: ORG_B, reference: 'SHP-REM-B', status: 'booked', updatedAt: new Date('2026-11-30T10:00:00Z') }],
  ]);

  const outboxRows = new Map<string, OutboxRow>();
  const twinStates = new Map<string, any>();
  const checkpoints: any[] = [];
  const auditLogs: any[] = [];

  const matchesOutboxWhere = (row: OutboxRow, where: any): boolean => {
    if (!where) return true;
    if (where.id && row.id !== where.id) return false;
    if (where.orgId && row.orgId !== where.orgId) return false;
    if (where.type?.startsWith && !row.type.startsWith(where.type.startsWith)) return false;
    if (where.dispatchedAt === null && row.dispatchedAt !== null) return false;
    if (Array.isArray(where.OR)) {
      const orOk = where.OR.some((clause: any) => {
        if (clause.dispatchClaimedAt === null) return row.dispatchClaimedAt === null;
        if (clause.dispatchClaimedAt?.lt instanceof Date) {
          return row.dispatchClaimedAt !== null && row.dispatchClaimedAt.getTime() < clause.dispatchClaimedAt.lt.getTime();
        }
        return false;
      });
      if (!orOk) return false;
    }
    return true;
  };

  const prismaOps: any = {
    domainEventLog: {
      create: jest.fn(async ({ data }: any) => {
        const row: OutboxRow = {
          id: data.id,
          type: data.type,
          timestamp: data.timestamp,
          orgId: data.orgId,
          actorId: data.actorId ?? null,
          entityType: data.entityType,
          entityId: data.entityId,
          payload: data.payload,
          metadata: data.metadata,
          createdAt: data.createdAt ?? new Date(),
          dispatchedAt: data.dispatchedAt ?? null,
          dispatchClaimedAt: data.dispatchClaimedAt ?? null,
          dispatchAttempts: data.dispatchAttempts ?? 0,
        };
        outboxRows.set(row.id, row);
        return row;
      }),
      findMany: jest.fn(async ({ where, take }: any = {}) => {
        const matched = Array.from(outboxRows.values())
          .filter((r) => matchesOutboxWhere(r, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        return typeof take === 'number' ? matched.slice(0, take) : matched;
      }),
      findFirst: jest.fn(async ({ where }: any = {}) => {
        const matched = Array.from(outboxRows.values())
          .filter((r) => matchesOutboxWhere(r, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        return matched[0] ?? null;
      }),
      count: jest.fn(async ({ where }: any = {}) => {
        return Array.from(outboxRows.values()).filter((r) => matchesOutboxWhere(r, where)).length;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of outboxRows.values()) {
          if (matchesOutboxWhere(row, where)) {
            if ('dispatchedAt' in data) row.dispatchedAt = data.dispatchedAt;
            if ('dispatchClaimedAt' in data) row.dispatchClaimedAt = data.dispatchClaimedAt;
            if (data.dispatchAttempts?.increment) {
              row.dispatchAttempts += data.dispatchAttempts.increment;
            }
            count++;
          }
        }
        return { count };
      }),
    },
    shipment: {
      findFirst: jest.fn(async ({ where }: any) => {
        const s = shipments.get(where.id);
        if (!s || (where.orgId && s.orgId !== where.orgId)) return null;
        return {
          ...s,
          customerId: 'cust-1',
          carrierId: null,
          laneId: null,
          originId: 'loc-orig',
          destinationId: 'loc-dest',
          pickupDate: new Date('2026-11-30T08:00:00Z'),
          deliveryDate: new Date('2026-12-10T08:00:00Z'),
          createdAt: new Date('2026-11-30T07:00:00Z'),
          origin: { name: 'Nhava Sheva', city: 'Mumbai', country: 'IN' },
          destination: { name: 'Port of Hamburg', city: 'Hamburg', country: 'DE' },
          externalReferences: [],
          partners: [],
        };
      }),
    },
    organization: { findMany: jest.fn(async () => [{ id: ORG_A, name: 'Org A' }, { id: ORG_B, name: 'Org B' }]) },
    user: { findMany: jest.fn(async () => []) },
    shipmentPartner: { findFirst: jest.fn(async () => null) },
    shipmentExternalReference: { findFirst: jest.fn(async () => null) },
    documentVersion: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    documentExtractionResult: { findFirst: jest.fn(async () => null) },
    documentDiscrepancy: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    issue: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    shipmentComplianceSnapshot: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    complianceFindingOverride: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    shipmentEvent: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    integrationEvent: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    auditLog: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => {
        auditLogs.push(data);
        return data;
      }),
    },
    shipmentDigitalTwinState: {
      findFirst: jest.fn(async ({ where }: any) => {
        const s = twinStates.get(where.shipmentId);
        if (!s || (where.orgId && s.orgId !== where.orgId)) return null;
        return { ...s };
      }),
      findMany: jest.fn(async ({ where, take }: any = {}) => {
        let rows = Array.from(twinStates.values());
        if (where?.orgId) rows = rows.filter((r) => r.orgId === where.orgId);
        return typeof take === 'number' ? rows.slice(0, take) : rows;
      }),
      count: jest.fn(async ({ where }: any = {}) => {
        let rows = Array.from(twinStates.values());
        if (where?.orgId) rows = rows.filter((r) => r.orgId === where.orgId);
        return rows.length;
      }),
      create: jest.fn(async ({ data }: any) => {
        const existing = twinStates.get(data.shipmentId);
        if (existing) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = { id: `twin-${data.shipmentId}`, ...data, updatedAt: new Date() };
        twinStates.set(data.shipmentId, row);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const existing = twinStates.get(where.shipmentId);
        if (!existing || existing.orgId !== where.orgId || existing.twinVersion !== where.twinVersion) {
          return { count: 0 };
        }
        twinStates.set(where.shipmentId, { ...existing, ...data, updatedAt: new Date() });
        return { count: 1 };
      }),
    },
    shipmentTwinCheckpoint: {
      create: jest.fn(async ({ data }: any) => {
        const dup = checkpoints.find(
          (c) => c.shipmentId === data.shipmentId && c.twinVersion === data.twinVersion,
        );
        if (dup) {
          const err: any = new Error('Duplicate checkpoint version');
          err.code = 'P2002';
          throw err;
        }
        const row = { id: `cp-${checkpoints.length + 1}`, createdAt: new Date(), ...data };
        checkpoints.push(row);
        return row;
      }),
    },
  };

  prismaOps.$transaction = jest.fn(async (fn: any) => fn(prismaOps));

  return { prisma: prismaOps, shipments, outboxRows, twinStates, checkpoints, auditLogs };
}

describe('Phase 5 Stage 2 Assurance Remediation (F-2.1 through F-2.4)', () => {
  beforeEach(() => {
    resetDigitalTwinProjectionMetrics();
    setOneShipEventBusForTests(null);
  });

  afterEach(() => {
    setOneShipEventBusForTests(null);
  });

  it('F-2.1: recovers outbox event after post-commit fan-out crash and stamps dispatchedAt only after durable publish', async () => {
    const env = buildRemediationMockPrisma();
    const queue = new RemediationTestQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), projection.options);
    await eventBus.start();
    setOneShipEventBusForTests(eventBus);

    // Simulate pg-boss outage during post-commit fanOut
    queue.failPublishCount = 1;

    const evt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.EXTERNAL_REFERENCE_ADDED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'externalRef:crash-test-1',
    });

    const persisted = await env.prisma.$transaction(async (tx: any) => persistOneShipOutboxEvent(tx, evt));
    expect(persisted).toBe(true);

    // Post-commit fanOut fails gracefully — MUST leave dispatchedAt = null!
    await fanOutOneShipOutboxEvent(evt, persisted, env.prisma);
    expect(env.outboxRows.get(evt.id)?.dispatchedAt).toBeNull();
    expect(env.twinStates.has(SHIPMENT_A)).toBe(false);

    // Durable outbox relay runs after restart/recovery -> discovers, claims, dispatches, stamps dispatchedAt
    const relayRes = await runOneShipOutboxRelayBatch(env.prisma, eventBus);
    expect(relayRes).toEqual({
      scanned: 1,
      claimed: 1,
      dispatched: 1,
      failed: 0,
      skippedContended: 0,
    });
    expect(env.outboxRows.get(evt.id)?.dispatchedAt).toBeInstanceOf(Date);
    expect(env.outboxRows.get(evt.id)?.dispatchAttempts).toBe(1);
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);

    // Subsequent relay cycle sees 0 pending events
    const secondRelay = await runOneShipOutboxRelayBatch(env.prisma, eventBus);
    expect(secondRelay.scanned).toBe(0);
  });

  it('F-2.1: handles crash AFTER queue publish but BEFORE dispatchedAt update idempotently after lease expiry', async () => {
    const env = buildRemediationMockPrisma();
    const queue = new RemediationTestQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), projection.options);
    await eventBus.start();

    const evt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.SLA_ESCALATED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'sla:crash-before-stamp',
    });

    // Persist row with an expired claim lease (5 min ago) and dispatchedAt = null,
    // while the Twin was ALREADY projected from the first publish before the crash.
    await persistOneShipOutboxEvent(env.prisma, evt);
    await eventBus.fanOutStrict(evt);
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);

    const row = env.outboxRows.get(evt.id)!;
    row.dispatchClaimedAt = new Date(Date.now() - 5 * 60 * 1000);
    row.dispatchedAt = null;

    // Relay rediscovers expired lease, re-dispatches -> duplicate projection is harmless (0 duplicate checkpoints)
    const relayRes = await runOneShipOutboxRelayBatch(env.prisma, eventBus);
    expect(relayRes.dispatched).toBe(1);
    expect(env.outboxRows.get(evt.id)?.dispatchedAt).toBeInstanceOf(Date);
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);
    expect(getDigitalTwinProjectionMetrics().idempotentSkippedCount).toBeGreaterThanOrEqual(1);
  });

  it('F-2.1: concurrent outbox relay workers atomically claim rows without double-dispatching', async () => {
    const env = buildRemediationMockPrisma();
    const queue = new RemediationTestQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), projection.options);
    await eventBus.start();

    const evt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_COMMENTED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'comment:concurrent-1',
    });
    await persistOneShipOutboxEvent(env.prisma, evt);

    // Run two relay batches concurrently
    const [r1, r2] = await Promise.all([
      runOneShipOutboxRelayBatch(env.prisma, eventBus),
      runOneShipOutboxRelayBatch(env.prisma, eventBus),
    ]);

    expect(r1.claimed + r2.claimed).toBe(1);
    expect(r1.dispatched + r2.dispatched).toBe(1);
    expect(r1.skippedContended + r2.skippedContended).toBe(1);
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);
  });

  it('F-2.1: periodic stale-Twin reconciliation sweep reconciles only stale Twins strictly within each org', async () => {
    const env = buildRemediationMockPrisma();

    // Build initial Twins for ORG_A and ORG_B
    const twinA = await getOrBuildDigitalTwin(env.prisma, ORG_A, SHIPMENT_A);
    const twinB = await getOrBuildDigitalTwin(env.prisma, ORG_B, SHIPMENT_B);
    expect(twinA.twinVersion).toBe(1);
    expect(twinB.twinVersion).toBe(1);

    // Mutate only ORG_A's shipment directly (making ORG_A Twin stale, ORG_B fresh)
    env.shipments.get(SHIPMENT_A)!.status = 'delivered';
    env.shipments.get(SHIPMENT_A)!.updatedAt = new Date('2026-12-03T12:00:00Z');

    const sweep = await runStaleTwinReconciliationSweep(env.prisma);
    expect(sweep).toEqual({
      scanned: 2,
      staleFound: 1,
      reconciled: 1,
      failed: 0,
    });
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(2);
    expect(env.twinStates.get(SHIPMENT_B)?.twinVersion).toBe(1);
  });

  it('F-2.2: routes unsupported schema versions and malformed events directly to DLQ without retries, logs sanitized audit, and keeps processing valid events', async () => {
    const env = buildRemediationMockPrisma();
    const queue = new RemediationTestQueueAdapter();
    const eventBus = new PgBossEventBus(env.prisma, queue);
    const projection = new ShipmentDigitalTwinProjection(env.prisma);

    await eventBus.subscribe(projection.name, projection.eventPatterns, (e) => projection.handle(e), projection.options);
    await eventBus.start();

    // 1. Unsupported schema version (99) -> immediate DLQ in 1 attempt (0 retries)
    const unsupportedEvt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'doc:future-v99',
      payload: { commercialValueUsd: 999999, secretToken: 'must-not-appear-in-audit' },
    });
    unsupportedEvt.metadata.schemaVersion = 99;
    await eventBus.fanOutStrict(unsupportedEvt);

    // 2. Malformed payload (array instead of object) -> immediate DLQ in 1 attempt
    const malformedPayloadEvt: any = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'doc:bad-payload',
    });
    malformedPayloadEvt.payload = ['not-an-object'];
    await eventBus.fanOutStrict(malformedPayloadEvt);

    // 3. Malformed envelope (missing orgId) -> immediate DLQ in 1 attempt
    const missingOrgEvt: any = {
      id: 'evt-bad-envelope-1',
      type: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      timestamp: new Date().toISOString(),
      orgId: '',
      actorId: null,
      entityType: 'shipment',
      entityId: SHIPMENT_A,
      payload: {},
      metadata: { schemaVersion: 1 },
    };
    await eventBus.fanOutStrict(missingOrgEvt);

    const dlqEntries = queue.deadLetterMessages.get('evt.projection.shipment_digital_twin.dead') ?? [];
    expect(dlqEntries).toHaveLength(3);
    expect(dlqEntries.map((d) => ({ reason: d.reasonCode, attempts: d.attempts }))).toEqual([
      { reason: 'UNSUPPORTED_SCHEMA_VERSION', attempts: 1 },
      { reason: 'MALFORMED_PAYLOAD', attempts: 1 },
      { reason: 'MALFORMED_EVENT_ENVELOPE', attempts: 1 },
    ]);

    // Verify sanitized AuditLog contains zero commercial values or secrets
    expect(env.auditLogs.length).toBeGreaterThanOrEqual(2);
    const auditSerialized = JSON.stringify(env.auditLogs);
    expect(auditSerialized).toContain('UNSUPPORTED_SCHEMA_VERSION');
    expect(auditSerialized).not.toContain('999999');
    expect(auditSerialized).not.toContain('must-not-appear-in-audit');

    // 4. Subsequent valid event still processes cleanly!
    const validEvt = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'doc:valid-after-dlq',
    });
    await eventBus.fanOutStrict(validEvt);
    expect(env.twinStates.get(SHIPMENT_A)?.twinVersion).toBe(1);
    expect(env.checkpoints).toHaveLength(1);
    expect(getDigitalTwinProjectionMetrics().processedCount).toBe(1);
    expect(getDigitalTwinProjectionMetrics().incompatibleSchemaSkippedCount).toBe(1);
    expect(getDigitalTwinProjectionMetrics().malformedEventCount).toBe(2);

    // Direct call also throws PermanentEventValidationError
    await expect(projection.handle(unsupportedEvt)).rejects.toBeInstanceOf(PermanentEventValidationError);
  });

  it('F-2.3: registers SLA_ESCALATED and DISCREPANCY_COMMENTED in event contracts', () => {
    const names = ONESHIP_TWIN_EVENT_CATALOG.map((c) => c.eventName);
    expect(names).toContain(ONESHIP_TWIN_EVENT_TYPES.SLA_ESCALATED);
    expect(names).toContain(ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_COMMENTED);
  });

  it('F-2.4: GET /api/v1/oneship/digital-twin/health enforces auth + admin/owner RBAC and returns org-scoped sanitized metrics', async () => {
    const env = buildRemediationMockPrisma();

    // Seed pending outbox events in ORG_A (1 pending) and ORG_B (2 pending)
    const pendingA = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_A,
      shipmentId: SHIPMENT_A,
      sourceRevision: 'doc:pending-a',
      payload: { commercialValueUsd: 555000 },
    });
    await persistOneShipOutboxEvent(env.prisma, pendingA);
    env.outboxRows.get(pendingA.id)!.createdAt = new Date(Date.now() - 45_000);

    const pendingB1 = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_B,
      shipmentId: SHIPMENT_B,
      sourceRevision: 'doc:pending-b1',
    });
    const pendingB2 = buildOneShipDomainEvent({
      eventName: ONESHIP_TWIN_EVENT_TYPES.DOCUMENT_UPLOADED,
      orgId: ORG_B,
      shipmentId: SHIPMENT_B,
      sourceRevision: 'doc:pending-b2',
    });
    await persistOneShipOutboxEvent(env.prisma, pendingB1);
    await persistOneShipOutboxEvent(env.prisma, pendingB2);

    // Seed 1 stale Twin in ORG_A
    await getOrBuildDigitalTwin(env.prisma, ORG_A, SHIPMENT_A);
    env.shipments.get(SHIPMENT_A)!.status = 'delivered';
    env.shipments.get(SHIPMENT_A)!.updatedAt = new Date('2026-12-04T00:00:00Z');

    const app = Fastify();
    (app as any).prisma = env.prisma;
    app.addHook('preHandler', async (req) => {
      const authMode = req.headers['x-test-auth'];
      if (authMode === 'none') return;
      (req as any).orgId = req.headers['x-test-org'] || ORG_A;
      (req as any).user = {
        sub: 'user-1',
        roles: authMode === 'admin' ? ['admin'] : ['carrier'],
        permissions: authMode === 'admin' ? ['*'] : ['shipments:read'],
      };
    });
    await app.register(oneshipDigitalTwinRoutes);
    await app.ready();

    // 1. Unauthenticated -> 401
    const unauth = await app.inject({
      method: 'GET',
      url: '/api/v1/oneship/digital-twin/health',
      headers: { 'x-test-auth': 'none' },
    });
    expect(unauth.statusCode).toBe(401);

    // 2. Non-admin/non-owner role -> 403
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/v1/oneship/digital-twin/health',
      headers: { 'x-test-auth': 'carrier', 'x-test-org': ORG_A },
    });
    expect(forbidden.statusCode).toBe(403);

    // 3. Admin in ORG_A -> 200, strictly scoped to ORG_A (sees 1 pending outbox, NOT ORG_B's 2)
    const ok = await app.inject({
      method: 'GET',
      url: '/api/v1/oneship/digital-twin/health',
      headers: { 'x-test-auth': 'admin', 'x-test-org': ORG_A },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json();
    expect(body.error).toBeNull();
    expect(body.data.orgId).toBe(ORG_A);
    expect(body.data.status).toBe('DEGRADED');
    expect(body.data.outbox.pendingCount).toBe(1);
    expect(body.data.outbox.oldestPendingAgeSeconds).toBeGreaterThanOrEqual(40);
    expect(body.data.twins.totalCount).toBe(1);
    expect(body.data.twins.staleCount).toBe(1);
    expect(body.data.projection).toHaveProperty('lastErrorCategory');
    expect(body.data.projection).not.toHaveProperty('lastError'); // Never leaks raw error messages/stacks

    // Zero leakage of ORG_B or commercial values
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(ORG_B);
    expect(serialized).not.toContain('555000');

    await app.close();
  });
});
