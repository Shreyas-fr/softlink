import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  oneshipWebhookPublicRoutes,
  oneshipWebhookAdminRoutes,
  hashApiKey,
} from '../../routes/oneshipWebhooks';

const ORG_EXPORTER = '11111111-1111-4111-8111-111111111111';
const ORG_TRANSPORTER = '22222222-2222-4222-8222-222222222222';
const ORG_INVITED_PARTNER = '33333333-3333-4333-8333-333333333333';
const ORG_OUTSIDER = '44444444-4444-4444-8444-444444444444';

const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const TRANSPORTER_RAW_KEY = 'os_demo_transporter_key_2026';
const INVITED_PARTNER_RAW_KEY = 'os_live_invited_partner_key';
const OUTSIDER_RAW_KEY = 'os_live_outsider_org_key';
const REVOKED_RAW_KEY = 'os_live_revoked_key';

interface MockState {
  apiKeys: Array<any>;
  shipments: Array<any>;
  partners: Array<any>;
  externalReferences: Array<any>;
  integrationEvents: Array<any>;
  shipmentEvents: Array<any>;
  auditLogs: Array<any>;
  users: Array<any>;
  notifications: Array<any>;
}

function createInitialState(): MockState {
  return {
    apiKeys: [
      {
        id: 'key-transporter',
        orgId: ORG_TRANSPORTER,
        name: 'Demo Transporter Webhook Key',
        keyHash: hashApiKey(TRANSPORTER_RAW_KEY),
        keyPrefix: TRANSPORTER_RAW_KEY.slice(0, 12),
        active: true,
        lastUsedAt: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
      },
      {
        id: 'key-invited',
        orgId: ORG_INVITED_PARTNER,
        name: 'Invited Partner Key',
        keyHash: hashApiKey(INVITED_PARTNER_RAW_KEY),
        keyPrefix: INVITED_PARTNER_RAW_KEY.slice(0, 12),
        active: true,
        lastUsedAt: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
      },
      {
        id: 'key-outsider',
        orgId: ORG_OUTSIDER,
        name: 'Outsider Key',
        keyHash: hashApiKey(OUTSIDER_RAW_KEY),
        keyPrefix: OUTSIDER_RAW_KEY.slice(0, 12),
        active: true,
        lastUsedAt: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
      },
      {
        id: 'key-revoked',
        orgId: ORG_TRANSPORTER,
        name: 'Revoked Transporter Key',
        keyHash: hashApiKey(REVOKED_RAW_KEY),
        keyPrefix: REVOKED_RAW_KEY.slice(0, 12),
        active: false,
        lastUsedAt: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
      },
    ],
    shipments: [
      {
        id: SHIPMENT_ID,
        orgId: ORG_EXPORTER,
        reference: 'SHP-MUM-HAM-001',
        status: 'in_progress',
        archived: false,
        deletedAt: null,
      },
    ],
    partners: [
      {
        id: 'partner-transporter',
        orgId: ORG_EXPORTER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_TRANSPORTER,
        partnerRole: 'TRANSPORTER',
        status: 'ACCEPTED',
      },
      {
        id: 'partner-invited',
        orgId: ORG_EXPORTER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_INVITED_PARTNER,
        partnerRole: 'BROKER',
        status: 'INVITED',
      },
    ],
    externalReferences: [
      {
        id: 'extref-1',
        orgId: ORG_EXPORTER,
        shipmentId: SHIPMENT_ID,
        refType: 'FORWARDER_REF',
        refValue: 'FWD-1024',
        source: 'transporter_system',
      },
    ],
    integrationEvents: [],
    shipmentEvents: [],
    auditLogs: [],
    users: [
      { id: 'user-exporter', organizationId: ORG_EXPORTER, active: true },
      { id: 'user-transporter', organizationId: ORG_TRANSPORTER, active: true },
      { id: 'user-invited', organizationId: ORG_INVITED_PARTNER, active: true },
      { id: 'user-outsider', organizationId: ORG_OUTSIDER, active: true },
    ],
    notifications: [],
  };
}

function createMockPrisma(state: MockState): PrismaClient {
  let idCounter = 1;
  const nextId = (prefix: string) => `${prefix}-${idCounter++}`;

  const pickSelected = (row: Record<string, any>, select?: Record<string, any>) => {
    if (!select) return { ...row };
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true) {
        result[k] = row[k];
      } else if (v && typeof v === 'object' && v.select && row[k]) {
        result[k] = pickSelected(row[k], v.select);
      }
    }
    return result;
  };

  const mock: any = {
    apiKey: {
      findFirst: jest.fn(async ({ where }: any) => {
        return (
          state.apiKeys.find((k) => {
            if (where.id !== undefined && k.id !== where.id) return false;
            if (where.orgId !== undefined && k.orgId !== where.orgId) return false;
            if (where.keyHash !== undefined && k.keyHash !== where.keyHash) return false;
            if (where.active !== undefined && k.active !== where.active) return false;
            return true;
          }) ?? null
        );
      }),
      findMany: jest.fn(async ({ where, select }: any) => {
        const rows = state.apiKeys.filter((k) => {
          if (where?.orgId !== undefined && k.orgId !== where.orgId) return false;
          return true;
        });
        return rows.map((r) => pickSelected(r, select));
      }),
      create: jest.fn(async ({ data }: any) => {
        const record = {
          id: nextId('apikey'),
          lastUsedAt: null,
          createdAt: new Date(),
          ...data,
        };
        state.apiKeys.push(record);
        return { ...record };
      }),
      update: jest.fn(async ({ where, data, select }: any) => {
        const target = state.apiKeys.find((k) => k.id === where.id);
        if (!target) throw new Error(`ApiKey ${where.id} not found`);
        Object.assign(target, data);
        return pickSelected(target, select);
      }),
    },
    shipmentExternalReference: {
      findMany: jest.fn(async ({ where }: any) => {
        return state.externalReferences
          .filter((r) => where?.refValue === undefined || r.refValue === where.refValue)
          .map((r) => {
            const shipment = state.shipments.find((s) => s.id === r.shipmentId) ?? null;
            const partners = shipment
              ? state.partners.filter((p) => p.shipmentId === shipment.id)
              : [];
            return {
              ...r,
              shipment: shipment ? { ...shipment, partners } : null,
            };
          });
      }),
    },
    integrationEvent: {
      findUnique: jest.fn(async ({ where }: any) => {
        const key = where?.orgId_idempotencyKey;
        if (!key) return null;
        return (
          state.integrationEvents.find(
            (e) => e.orgId === key.orgId && e.idempotencyKey === key.idempotencyKey,
          ) ?? null
        );
      }),
      findMany: jest.fn(async ({ where, select, take }: any) => {
        const filtered = state.integrationEvents.filter((e) => {
          if (!where?.OR) return true;
          return where.OR.some((cond: any) => {
            if (cond.orgId && e.orgId === cond.orgId) return true;
            if (cond.shipment?.partners?.some) {
              const { partnerOrgId, status } = cond.shipment.partners.some;
              return state.partners.some(
                (p) =>
                  p.shipmentId === e.shipmentId &&
                  p.partnerOrgId === partnerOrgId &&
                  p.status === status,
              );
            }
            return false;
          });
        });

        const enriched = filtered.slice(0, take ?? 50).map((e) => {
          const shipment = state.shipments.find((s) => s.id === e.shipmentId) ?? null;
          return pickSelected({ ...e, shipment }, select);
        });
        return enriched;
      }),
      create: jest.fn(async ({ data }: any) => {
        const duplicate = state.integrationEvents.find(
          (e) => e.orgId === data.orgId && e.idempotencyKey === data.idempotencyKey,
        );
        if (duplicate) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const record = {
          id: nextId('integ'),
          receivedAt: new Date(),
          ...data,
        };
        state.integrationEvents.push(record);
        return { ...record };
      }),
    },
    shipmentEvent: {
      create: jest.fn(async ({ data }: any) => {
        const record = {
          id: nextId('shpevt'),
          createdAt: new Date(),
          ...data,
        };
        state.shipmentEvents.push(record);
        return { ...record };
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        const record = {
          id: nextId('audit'),
          createdAt: new Date(),
          ...data,
        };
        state.auditLogs.push(record);
        return { ...record };
      }),
    },
    user: {
      findMany: jest.fn(async ({ where }: any) => {
        const orgIds: string[] = where?.organizationId?.in ?? [];
        return state.users.filter(
          (u) => orgIds.includes(u.organizationId) && (where?.active === undefined || u.active === where.active),
        );
      }),
    },
    notification: {
      createMany: jest.fn(async ({ data }: any) => {
        for (const item of data) {
          state.notifications.push({ id: nextId('notif'), ...item });
        }
        return { count: data.length };
      }),
    },
    $transaction: jest.fn(async (fn: any) => fn(mock)),
  };

  return mock as PrismaClient;
}

async function buildTestApp(state: MockState): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.decorate('prisma', createMockPrisma(state));

  // Public webhook routes (outside JWT scope)
  await app.register(oneshipWebhookPublicRoutes);

  // Authenticated admin routes (simulate JWT hook via x-test-org-id header)
  await app.register(async (authed) => {
    authed.addHook('preHandler', async (req, reply) => {
      const orgId = req.headers['x-test-org-id'] as string | undefined;
      if (!orgId) {
        reply.code(401);
        return reply.send({ data: null, error: 'Unauthorized' });
      }
      req.orgId = orgId;
      req.user = {
        sub: `user-${orgId}`,
        email: `admin@${orgId}.demo`,
        roles: ['admin'],
        permissions: ['*'],
      };
    });
    await authed.register(oneshipWebhookAdminRoutes);
  });

  await app.ready();
  return app;
}

describe('OneShip Authenticated Webhook Ingestion & API Key Management', () => {
  let state: MockState;
  let app: FastifyInstance;

  beforeEach(async () => {
    state = createInitialState();
    app = await buildTestApp(state);
  });

  afterEach(async () => {
    await app.close();
  });

  const validPayload = {
    external_shipment_id: 'FWD-1024',
    event: 'ARRIVED_AT_PORT',
    timestamp: '2026-11-29T09:30:00Z',
    source: 'transporter_system',
  };

  it('1. returns 401 for missing, invalid, or revoked X-API-Key', async () => {
    const missingRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      payload: validPayload,
    });
    expect(missingRes.statusCode).toBe(401);
    expect(missingRes.json()).toEqual({
      data: null,
      error: 'Invalid or missing X-API-Key',
    });

    const badRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': 'os_live_completely_invalid_key' },
      payload: validPayload,
    });
    expect(badRes.statusCode).toBe(401);

    const revokedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'x-api-key': REVOKED_RAW_KEY },
      payload: validPayload,
    });
    expect(revokedRes.statusCode).toBe(401);

    // No IntegrationEvent or ShipmentEvent should be persisted on 401
    expect(state.integrationEvents).toHaveLength(0);
    expect(state.shipmentEvents).toHaveLength(0);
  });

  it('2. returns 404 and logs REJECTED_NOT_FOUND for wrong-org key (outsider or unaccepted partner)', async () => {
    const outsiderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': OUTSIDER_RAW_KEY },
      payload: validPayload,
    });
    expect(outsiderRes.statusCode).toBe(404);
    expect(outsiderRes.json().error).toBe('Shipment not found or organization not authorized');

    const invitedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': INVITED_PARTNER_RAW_KEY },
      payload: validPayload,
    });
    expect(invitedRes.statusCode).toBe(404);

    expect(state.integrationEvents).toHaveLength(2);
    expect(state.integrationEvents[0].status).toBe('REJECTED_NOT_FOUND');
    expect(state.integrationEvents[0].orgId).toBe(ORG_OUTSIDER);
    expect(state.integrationEvents[1].status).toBe('REJECTED_NOT_FOUND');
    expect(state.integrationEvents[1].orgId).toBe(ORG_INVITED_PARTNER);
    expect(state.shipmentEvents).toHaveLength(0);
  });

  it('3. returns 404 and logs REJECTED_NOT_FOUND for unknown external_shipment_id', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: {
        ...validPayload,
        external_shipment_id: 'UNKNOWN-REF-9999',
      },
    });

    expect(res.statusCode).toBe(404);
    expect(state.integrationEvents).toHaveLength(1);
    expect(state.integrationEvents[0].status).toBe('REJECTED_NOT_FOUND');
    expect(state.integrationEvents[0].externalShipmentId).toBe('UNKNOWN-REF-9999');
    expect(state.shipmentEvents).toHaveLength(0);
  });

  it('4. returns 422 and logs IntegrationEvent for invalid payload (missing fields / bad ISO timestamp) and unknown event', async () => {
    const missingFieldRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: {
        external_shipment_id: 'FWD-1024',
        event: 'ARRIVED_AT_PORT',
        // missing timestamp & source
      },
    });
    expect(missingFieldRes.statusCode).toBe(422);

    const badTimestampRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: {
        ...validPayload,
        timestamp: 'not-a-timestamp',
      },
    });
    expect(badTimestampRes.statusCode).toBe(422);

    const unknownEventRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: {
        ...validPayload,
        event: 'TELEPORTED',
      },
    });
    expect(unknownEventRes.statusCode).toBe(422);
    expect(unknownEventRes.json().error).toContain('Unsupported event type: TELEPORTED');

    expect(state.integrationEvents).toHaveLength(3);
    expect(state.integrationEvents[0].status).toBe('REJECTED_INVALID_PAYLOAD');
    expect(state.integrationEvents[1].status).toBe('REJECTED_INVALID_PAYLOAD');
    expect(state.integrationEvents[2].status).toBe('REJECTED_UNKNOWN_EVENT');
    expect(state.shipmentEvents).toHaveLength(0);
  });

  it('5. returns 409 on duplicate (source, external_shipment_id, event, timestamp) and creates NO second ShipmentEvent', async () => {
    const firstRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: validPayload,
    });
    expect(firstRes.statusCode).toBe(201);
    expect(state.shipmentEvents).toHaveLength(1);
    expect(state.integrationEvents).toHaveLength(1);

    const duplicateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: validPayload,
    });
    expect(duplicateRes.statusCode).toBe(409);
    expect(duplicateRes.json()).toEqual({
      data: null,
      error: 'Duplicate integration event',
    });

    // No second ShipmentEvent or IntegrationEvent created
    expect(state.shipmentEvents).toHaveLength(1);
    expect(state.integrationEvents).toHaveLength(1);
  });

  it('6. accepts valid event (case-insensitive trimmed) from accepted Transporter org key -> 201 + ShipmentEvent + IntegrationEvent + AuditLog + Notifications', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
      payload: {
        ...validPayload,
        event: '  arrived_at_port  ',
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.error).toBeNull();
    expect(body.data.integrationEvent.status).toBe('PROCESSED');
    expect(body.data.integrationEvent.eventType).toBe('ARRIVED_AT_PORT');
    expect(body.data.integrationEvent.normalizedPayload).toEqual({
      event: 'ARRIVED_AT_PORT',
      externalShipmentId: 'FWD-1024',
      source: 'transporter_system',
      sourceLabel: 'Simulated transporter system',
      simulated: true,
      timestamp: '2026-11-29T09:30:00Z',
    });

    expect(state.shipmentEvents).toHaveLength(1);
    expect(state.shipmentEvents[0].shipmentId).toBe(SHIPMENT_ID);
    expect(state.shipmentEvents[0].eventType).toBe('oneship.webhook.arrived_at_port');
    expect(state.shipmentEvents[0].source).toBe('Simulated transporter system');
    expect(state.shipmentEvents[0].description).toBe(
      '[Simulated transporter system] ARRIVED_AT_PORT (FWD-1024)',
    );
    expect(state.shipmentEvents[0].rawPayload).toMatchObject({
      simulated: true,
      sourceLabel: 'Simulated transporter system',
    });

    // AuditLog written
    expect(state.auditLogs).toHaveLength(1);
    expect(state.auditLogs[0].action).toBe('webhook.event_ingested');
    expect(state.auditLogs[0].entityType).toBe('integration_event');

    // Notifications sent ONLY to owning org + ACCEPTED partner orgs (not invited/outsider)
    expect(state.notifications).toHaveLength(2);
    const notifiedUserIds = state.notifications.map((n) => n.userId).sort();
    expect(notifiedUserIds).toEqual(['user-exporter', 'user-transporter']);
    expect(state.notifications[0].title).toBe('Shipment SHP-MUM-HAM-001: ARRIVED_AT_PORT');

    // ApiKey lastUsedAt updated
    const transporterKey = state.apiKeys.find((k) => k.id === 'key-transporter');
    expect(transporterKey.lastUsedAt).toBeInstanceOf(Date);
  });

  it('7. supports API key create, list (no keyHash), revoke (-> 401), and integration-events listing', async () => {
    // Create key for Transporter org
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/api-keys',
      headers: { 'x-test-org-id': ORG_TRANSPORTER },
      payload: { name: 'CI Transporter Key' },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().data;
    expect(created.name).toBe('CI Transporter Key');
    expect(created.apiKey).toMatch(/^os_live_[a-f0-9]{64}$/);
    expect(created.keyPrefix).toBe(created.apiKey.slice(0, 12));
    expect(created.keyHash).toBeUndefined();

    // List keys — must NEVER return keyHash or raw apiKey
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/oneship/api-keys',
      headers: { 'x-test-org-id': ORG_TRANSPORTER },
    });
    expect(listRes.statusCode).toBe(200);
    const listedKeys = listRes.json().data;
    expect(listedKeys.length).toBeGreaterThanOrEqual(1);
    for (const k of listedKeys) {
      expect(k.keyHash).toBeUndefined();
      expect(k.apiKey).toBeUndefined();
      expect(k.keyPrefix).toBeDefined();
    }

    // Use newly created key to ingest a valid webhook event
    const webhookRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': created.apiKey },
      payload: {
        ...validPayload,
        event: 'DEPARTED_PORT',
        timestamp: '2026-11-29T10:00:00Z',
      },
    });
    expect(webhookRes.statusCode).toBe(201);

    // Cross-org revoke attempt must fail closed with 404
    const crossOrgRevokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/oneship/api-keys/${created.id}`,
      headers: { 'x-test-org-id': ORG_OUTSIDER },
    });
    expect(crossOrgRevokeRes.statusCode).toBe(404);

    // Revoke key as owning org
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/oneship/api-keys/${created.id}`,
      headers: { 'x-test-org-id': ORG_TRANSPORTER },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().data.active).toBe(false);

    // Revoked key must now return 401
    const afterRevokeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/oneship/webhooks/events',
      headers: { 'X-API-Key': created.apiKey },
      payload: {
        ...validPayload,
        event: 'DELIVERED',
        timestamp: '2026-11-29T12:00:00Z',
      },
    });
    expect(afterRevokeRes.statusCode).toBe(401);

    // Integration events visible to accepted partner (Transporter) and owner (Exporter), NOT outsider
    const transporterLogs = await app.inject({
      method: 'GET',
      url: '/api/v1/oneship/integration-events',
      headers: { 'x-test-org-id': ORG_TRANSPORTER },
    });
    expect(transporterLogs.statusCode).toBe(200);
    expect(transporterLogs.json().data).toHaveLength(1);
    expect(transporterLogs.json().data[0].eventType).toBe('DEPARTED_PORT');

    const outsiderLogs = await app.inject({
      method: 'GET',
      url: '/api/v1/oneship/integration-events',
      headers: { 'x-test-org-id': ORG_OUTSIDER },
    });
    expect(outsiderLogs.statusCode).toBe(200);
    expect(outsiderLogs.json().data).toHaveLength(0);
  });

  it('8. returns 422 and logs REJECTED_STALE_TIMESTAMP when timestamp is outside replay window (and allows when window=0)', async () => {
    const prevWindow = process.env.ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS;
    delete process.env.ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS;

    try {
      const staleTimestamp = new Date(Date.now() - 80 * 3600_000).toISOString();
      const staleRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/webhooks/events',
        headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
        payload: {
          ...validPayload,
          timestamp: staleTimestamp,
        },
      });

      expect(staleRes.statusCode).toBe(422);
      expect(staleRes.json()).toEqual({
        data: null,
        error: 'Webhook timestamp outside allowed replay window',
      });
      expect(state.integrationEvents).toHaveLength(1);
      expect(state.integrationEvents[0]).toMatchObject({
        status: 'REJECTED_STALE_TIMESTAMP',
        errorMessage: 'Webhook timestamp outside allowed replay window',
      });

      // Setting ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS=0 disables the replay-window guard
      process.env.ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS = '0';
      const allowedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/webhooks/events',
        headers: { 'X-API-Key': TRANSPORTER_RAW_KEY },
        payload: {
          ...validPayload,
          timestamp: staleTimestamp,
        },
      });
      expect(allowedRes.statusCode).toBe(201);
    } finally {
      if (prevWindow === undefined) {
        delete process.env.ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS;
      } else {
        process.env.ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS = prevWindow;
      }
    }
  });
});
