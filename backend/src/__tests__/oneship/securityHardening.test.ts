import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import type { PrismaClient } from '@prisma/client';
import {
  oneshipWebhookPublicRoutes,
  hashApiKey,
  computeWebhookHmacSignature,
  resetWebhookRateLimitStore,
} from '../../routes/oneshipWebhooks';
import {
  oneshipDocumentRoutes,
  computeSha256Hex,
  extractDocumentSha256,
} from '../../routes/oneshipDocuments';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';
import { createDocumentProcessingWorker } from '../../workers/documentProcessingWorker';
import { container } from '../../di/container';
import { TOKENS } from '../../di/tokens';
import type { IBinaryStorageProvider } from '../../storage/IBinaryStorageProvider';
import type { DocQaClient } from '../../services/docIntelligence/DocQaClient';

const ORG_OWNER = '11111111-1111-4111-8111-111111111111';
const ORG_PARTNER = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PARTNER_RAW_KEY = 'os_test_partner_webhook_key';
const TEST_HMAC_SECRET = 'whsec_test_oneship_secret_2026';

describe('OneShip Phase 1 — Security Hardening', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetWebhookRateLimitStore();
  });

  // ─── 1. HMAC-SHA256 Webhook Signatures & Rate Limiting ────────────────────
  describe('Webhook HMAC-SHA256 & Rate Limiting', () => {
    function buildWebhookApp() {
      const state: any = {
        apiKeys: [
          {
            id: 'key-partner',
            orgId: ORG_PARTNER,
            name: 'Partner Webhook Key',
            keyHash: hashApiKey(PARTNER_RAW_KEY),
            keyPrefix: PARTNER_RAW_KEY.slice(0, 12),
            active: true,
            lastUsedAt: null,
            createdAt: new Date(),
          },
        ],
        shipments: [
          {
            id: SHIPMENT_ID,
            orgId: ORG_OWNER,
            reference: 'SHP-SEC-001',
            status: 'in_progress',
            archived: false,
            deletedAt: null,
          },
        ],
        partners: [
          {
            id: 'partner-1',
            orgId: ORG_OWNER,
            shipmentId: SHIPMENT_ID,
            partnerOrgId: ORG_PARTNER,
            partnerRole: 'TRANSPORTER',
            status: 'ACCEPTED',
          },
        ],
        externalReferences: [
          {
            id: 'ref-1',
            orgId: ORG_OWNER,
            shipmentId: SHIPMENT_ID,
            refType: 'FORWARDER_REF',
            refValue: 'FWD-SEC-1',
            source: 'transporter_system',
          },
        ],
        integrationEvents: [],
        shipmentEvents: [],
        auditLogs: [],
        users: [],
        notifications: [],
      };

      let seq = 1;
      const prisma: any = {
        apiKey: {
          findFirst: jest.fn(async ({ where }: any) =>
            state.apiKeys.find((k: any) => k.keyHash === where.keyHash && k.active === where.active) ?? null,
          ),
          update: jest.fn(async ({ where, data }: any) => {
            const k = state.apiKeys.find((x: any) => x.id === where.id);
            if (k) Object.assign(k, data);
            return k;
          }),
        },
        shipmentExternalReference: {
          findMany: jest.fn(async ({ where }: any) =>
            state.externalReferences
              .filter((r: any) => r.refValue === where.refValue)
              .map((r: any) => ({
                ...r,
                shipment: {
                  ...state.shipments.find((s: any) => s.id === r.shipmentId),
                  partners: state.partners.filter((p: any) => p.shipmentId === r.shipmentId),
                },
              })),
          ),
        },
        integrationEvent: {
          findUnique: jest.fn(async ({ where }: any) => {
            const key = where?.orgId_idempotencyKey;
            return (
              state.integrationEvents.find(
                (e: any) => e.orgId === key.orgId && e.idempotencyKey === key.idempotencyKey,
              ) ?? null
            );
          }),
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `ie-${seq++}`, receivedAt: new Date(), ...data };
            state.integrationEvents.push(row);
            return row;
          }),
        },
        shipmentEvent: {
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `se-${seq++}`, ...data };
            state.shipmentEvents.push(row);
            return row;
          }),
        },
        auditLog: {
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `al-${seq++}`, createdAt: new Date(), ...data };
            state.auditLogs.push(row);
            return row;
          }),
        },
        user: { findMany: jest.fn(async () => []) },
        notification: { createMany: jest.fn(async () => ({ count: 0 })) },
      };
      prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));

      const app = Fastify({ logger: false });
      app.decorate('prisma', prisma as unknown as PrismaClient);
      return { app, state };
    }

    it('rejects forged HMAC signature with 401 and records REJECTED_INVALID_SIGNATURE', async () => {
      process.env.ONESHIP_WEBHOOK_HMAC_SECRET = TEST_HMAC_SECRET;
      const { app, state } = buildWebhookApp();
      await app.register(oneshipWebhookPublicRoutes);
      await app.ready();

      const payload = JSON.stringify({
        external_shipment_id: 'FWD-SEC-1',
        event: 'ARRIVED_AT_PORT',
        timestamp: new Date().toISOString(),
        source: 'transporter_system',
      });

      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/webhooks/events',
        headers: {
          'content-type': 'application/json',
          'x-api-key': PARTNER_RAW_KEY,
          'x-webhook-signature': 'sha256=' + '0'.repeat(64),
        },
        payload,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error).toMatch(/X-Webhook-Signature/i);
      expect(state.integrationEvents).toHaveLength(1);
      expect(state.integrationEvents[0].status).toBe('REJECTED_INVALID_SIGNATURE');
      await app.close();
    });

    it('accepts valid HMAC-SHA256 signature with 201', async () => {
      process.env.ONESHIP_WEBHOOK_HMAC_SECRET = TEST_HMAC_SECRET;
      const { app, state } = buildWebhookApp();
      await app.register(oneshipWebhookPublicRoutes);
      await app.ready();

      const payload = JSON.stringify({
        external_shipment_id: 'FWD-SEC-1',
        event: 'ARRIVED_AT_PORT',
        timestamp: new Date().toISOString(),
        source: 'transporter_system',
      });
      const sig = computeWebhookHmacSignature(payload, TEST_HMAC_SECRET);

      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/webhooks/events',
        headers: {
          'content-type': 'application/json',
          'x-api-key': PARTNER_RAW_KEY,
          'x-webhook-signature': sig,
        },
        payload,
      });

      expect(res.statusCode).toBe(201);
      expect(state.integrationEvents).toHaveLength(1);
      expect(state.integrationEvents[0].status).toBe('PROCESSED');
      await app.close();
    });

    it('enforces per-API-key sliding-window rate limit with 429 and REJECTED_RATE_LIMITED', async () => {
      process.env.ONESHIP_WEBHOOK_RATE_LIMIT_PER_MIN = '2';
      delete process.env.ONESHIP_WEBHOOK_HMAC_SECRET;
      const { app, state } = buildWebhookApp();
      await app.register(oneshipWebhookPublicRoutes);
      await app.ready();

      const send = (i: number) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/oneship/webhooks/events',
          headers: {
            'content-type': 'application/json',
            'x-api-key': PARTNER_RAW_KEY,
          },
          payload: JSON.stringify({
            external_shipment_id: 'FWD-SEC-1',
            event: 'ARRIVED_AT_PORT',
            timestamp: new Date(Date.now() - i * 1000).toISOString(),
            source: 'transporter_system',
          }),
        });

      expect((await send(1)).statusCode).toBe(201);
      expect((await send(2)).statusCode).toBe(201);
      const third = await send(3);
      expect(third.statusCode).toBe(429);
      expect(third.json().error).toMatch(/rate limit/i);

      const rejected = state.integrationEvents.find((e: any) => e.status === 'REJECTED_RATE_LIMITED');
      expect(rejected).toBeDefined();
      expect(rejected.errorMessage).toBe('Rate limit exceeded');
      await app.close();
    });
  });

  // ─── 2. SHA-256 Fingerprinting, Revoked Partner Download, Mass Assignment ──
  describe('Document SHA-256 Integrity, Revoked Partner Download & Mass-Assignment Protection', () => {
    const validPdfBytes = Buffer.from('%PDF-1.4\nOneShip verified commercial invoice\n%%EOF', 'utf8');
    const validSha256 = computeSha256Hex(validPdfBytes);
    const tamperedPdfBytes = Buffer.from('%PDF-1.4\nTAMPERED invoice payload!\n%%EOF', 'utf8');

    let binaryStore: Map<string, Buffer>;
    let origStorage: any;
    let origQueue: any;

    beforeEach(() => {
      binaryStore = new Map<string, Buffer>([['files/doc-1', validPdfBytes]]);
      try {
        origStorage = container.resolve(TOKENS.IBinaryStorageProvider);
      } catch {
        origStorage = null;
      }
      try {
        origQueue = container.resolve(TOKENS.IQueueAdapter);
      } catch {
        origQueue = null;
      }

      container.bind(TOKENS.IBinaryStorageProvider).toFactory(() => ({
        store: jest.fn(async (key: string, buf: Buffer) => {
          binaryStore.set(key, buf);
        }),
        retrieve: jest.fn(async (key: string) => {
          const buf = binaryStore.get(key);
          if (!buf) throw new Error('Not found');
          return buf;
        }),
        delete: jest.fn(async () => {}),
        exists: jest.fn(async (key: string) => binaryStore.has(key)),
      }));
      container.bind(TOKENS.IQueueAdapter).toFactory(() => ({
        publish: jest.fn(async () => {}),
      }));
    });

    afterEach(() => {
      if (origStorage) container.bind(TOKENS.IBinaryStorageProvider).toFactory(() => origStorage);
      if (origQueue) container.bind(TOKENS.IQueueAdapter).toFactory(() => origQueue);
    });

    async function buildDocAndCollabApp(partnerStatus: 'ACCEPTED' | 'REVOKED' = 'ACCEPTED') {
      const state: any = {
        shipments: [
          {
            id: SHIPMENT_ID,
            orgId: ORG_OWNER,
            reference: 'SHP-INT-001',
            status: 'in_progress',
            archived: false,
            deletedAt: null,
          },
        ],
        partners: [
          {
            id: 'partner-1',
            orgId: ORG_OWNER,
            shipmentId: SHIPMENT_ID,
            partnerOrgId: ORG_PARTNER,
            partnerRole: 'FORWARDER',
            status: partnerStatus,
          },
        ],
        documentVersions: [
          {
            id: DOC_VERSION_ID,
            orgId: ORG_OWNER,
            shipmentId: SHIPMENT_ID,
            attachmentId: 'att-1',
            documentGroupId: 'grp-1',
            documentType: 'COMMERCIAL_INVOICE',
            version: 1,
            isLatest: true,
            uploadedByOrgId: ORG_OWNER,
            uploadedBy: 'user-owner',
            approvalStatus: 'UNVERIFIED',
            createdAt: new Date(),
            attachment: {
              id: 'att-1',
              fileName: 'invoice.pdf',
              mimeType: 'application/pdf',
              storageKey: 'files/doc-1',
              description: `OneShip COMMERCIAL_INVOICE | sha256:${validSha256}`,
            },
            processingJobs: [],
            extractionResults: [],
          },
        ],
        issues: [
          {
            id: TASK_ID,
            orgId: ORG_OWNER,
            title: 'Fix quantity mismatch',
            status: 'open',
            priority: 'high',
            sourceEntityType: 'shipment',
            sourceEntityId: SHIPMENT_ID,
            assigneeName: null,
            resolution: null,
          },
        ],
        auditLogs: [],
        shipmentEvents: [],
      };

      const prisma: any = {
        shipment: {
          findFirst: jest.fn(async ({ where }: any) => {
            const s = state.shipments.find((x: any) => x.id === where.id);
            if (!s) return null;
            return {
              ...s,
              partners: state.partners.filter((p: any) => p.shipmentId === s.id),
            };
          }),
        },
        documentVersion: {
          findFirst: jest.fn(async ({ where }: any) => {
            return (
              state.documentVersions.find((d: any) => {
                if (d.id !== where.id) return false;
                if (where.OR) {
                  return where.OR.some((cond: any) => {
                    if (cond.orgId && d.orgId === cond.orgId) return true;
                    const pOrg = cond.shipment?.partners?.some?.partnerOrgId;
                    const pStatus = cond.shipment?.partners?.some?.status;
                    if (pOrg) {
                      return state.partners.some(
                        (p: any) =>
                          p.shipmentId === d.shipmentId &&
                          p.partnerOrgId === pOrg &&
                          p.status === pStatus,
                      );
                    }
                    return false;
                  });
                }
                return true;
              }) ?? null
            );
          }),
          findMany: jest.fn(async () => state.documentVersions),
        },
        issue: {
          findFirst: jest.fn(async ({ where }: any) =>
            state.issues.find((i: any) => i.id === where.id && i.sourceEntityType === where.sourceEntityType) ?? null,
          ),
          update: jest.fn(async ({ where, data }: any) => {
            const i = state.issues.find((x: any) => x.id === where.id);
            Object.assign(i, data);
            return { ...i };
          }),
        },
        auditLog: {
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `al-${state.auditLogs.length + 1}`, createdAt: new Date(), ...data };
            state.auditLogs.push(row);
            return row;
          }),
        },
        shipmentEvent: {
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `se-${state.shipmentEvents.length + 1}`, ...data };
            state.shipmentEvents.push(row);
            return row;
          }),
        },
      };
      prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));

      const app: FastifyInstance = Fastify({ logger: false });
      await app.register(multipart);
      app.decorate('prisma', prisma as unknown as PrismaClient);
      app.addHook('preHandler', async (req) => {
        req.orgId = (req.headers['x-test-org'] as string) || ORG_OWNER;
        req.user = {
          sub: 'user-1',
          email: 'user@oneship.io',
          roles: ['admin'],
          permissions: ['*'],
          organizationId: req.orgId,
        } as any;
      });
      await app.register(oneshipDocumentRoutes);
      await app.register(oneshipCollaborationRoutes);
      await app.ready();
      return { app, state };
    }

    it('returns X-Document-SHA256 header on valid download and exposes sha256 on document listing', async () => {
      expect(extractDocumentSha256(`OneShip COMMERCIAL_INVOICE | sha256:${validSha256}`)).toBe(validSha256);

      const { app } = await buildDocAndCollabApp('ACCEPTED');

      const listRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        headers: { 'x-test-org': ORG_OWNER },
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().data[0].sha256).toBe(validSha256);

      const dlRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/download`,
        headers: { 'x-test-org': ORG_OWNER },
      });
      expect(dlRes.statusCode).toBe(200);
      expect(dlRes.headers['x-document-sha256']).toBe(validSha256);
      await app.close();
    });

    it('returns 500 and logs document.integrity_failed when stored binary is tampered', async () => {
      const { app, state } = await buildDocAndCollabApp('ACCEPTED');
      // Tamper the underlying binary bytes in storage
      binaryStore.set('files/doc-1', tamperedPdfBytes);

      const dlRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/download`,
        headers: { 'x-test-org': ORG_OWNER },
      });

      expect(dlRes.statusCode).toBe(500);
      expect(dlRes.json().error).toBe('Document integrity verification failed (SHA-256 mismatch)');
      const integrityLog = state.auditLogs.find((l: any) => l.action === 'document.integrity_failed');
      expect(integrityLog).toBeDefined();
      expect(integrityLog.changes.expectedSha256).toBe(validSha256);
      expect(integrityLog.changes.actualSha256).toBe(computeSha256Hex(tamperedPdfBytes));
      await app.close();
    });

    it('blocks revoked partner from downloading documents with 404', async () => {
      const { app } = await buildDocAndCollabApp('REVOKED');

      const dlRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/download`,
        headers: { 'x-test-org': ORG_PARTNER },
      });

      expect(dlRes.statusCode).toBe(404);
      await app.close();
    });

    it('prevents mass-assignment of orgId or id on PATCH /api/v1/oneship/tasks/:taskId', async () => {
      const { app, state } = await buildDocAndCollabApp('ACCEPTED');

      const res = await app.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/tasks/${TASK_ID}`,
        headers: { 'x-test-org': ORG_OWNER },
        payload: {
          status: 'in_progress',
          orgId: ORG_PARTNER,
          id: 'hacked-id',
        },
      });

      // Fastify strips or rejects additionalProperties; in either case orgId & id must never change
      expect([200, 400]).toContain(res.statusCode);
      expect(state.issues[0].orgId).toBe(ORG_OWNER);
      expect(state.issues[0].id).toBe(TASK_ID);
      await app.close();
    });
  });

  // ─── 3. Worker Access Recheck ─────────────────────────────────────────────
  describe('Document Processing Worker — Revoked Partner Access Recheck', () => {
    it('aborts extraction with ACCESS_REVOKED and never calls DocQA when uploading partner was revoked', async () => {
      const updateManyMock = jest.fn(async () => ({ count: 1 }));
      const auditCreateMock = jest.fn(async ({ data }: any) => data);
      const retrieveMock = jest.fn(async () => Buffer.from('%PDF-1.4\ntest'));
      const extractMock = jest.fn();

      const mockPrisma: any = {
        documentProcessingJob: {
          findFirst: jest.fn(async () => ({
            id: 'job-revoked-1',
            orgId: ORG_OWNER,
            shipmentId: SHIPMENT_ID,
            documentVersionId: DOC_VERSION_ID,
            idempotencyKey: 'idem-1',
            correlationId: 'corr-1',
            schemaVersion: 'logistics-v1',
            status: 'QUEUED',
            attempts: 0,
            maxAttempts: 3,
            documentVersion: {
              id: DOC_VERSION_ID,
              documentType: 'COMMERCIAL_INVOICE',
              version: 1,
              uploadedByOrgId: ORG_PARTNER,
              uploadedBy: 'partner-user-1',
              attachment: {
                fileName: 'invoice.pdf',
                mimeType: 'application/pdf',
                storageKey: 'files/doc-1',
              },
            },
          })),
          updateMany: updateManyMock,
        },
        shipmentPartner: {
          findFirst: jest.fn(async () => null), // Partner was REVOKED
        },
        auditLog: {
          create: auditCreateMock,
        },
      };

      const storageProvider = {
        retrieve: retrieveMock,
      } as unknown as IBinaryStorageProvider;

      const docQaClient = {
        extractDocument: extractMock,
      } as unknown as DocQaClient;

      const worker = createDocumentProcessingWorker(
        mockPrisma as PrismaClient,
        storageProvider,
        docQaClient,
      );

      await worker({
        type: 'oneship.document.processing',
        payload: {
          jobId: 'job-revoked-1',
          orgId: ORG_OWNER,
          shipmentId: SHIPMENT_ID,
          documentVersionId: DOC_VERSION_ID,
          correlationId: 'corr-1',
        },
      });

      expect(extractMock).not.toHaveBeenCalled();
      expect(retrieveMock).not.toHaveBeenCalled();
      expect(updateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'job-revoked-1', orgId: ORG_OWNER },
          data: expect.objectContaining({
            status: 'FAILED',
            errorCode: 'ACCESS_REVOKED',
            errorMessage: 'Uploading organization access was revoked before processing',
          }),
        }),
      );
      expect(auditCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            orgId: ORG_OWNER,
            action: 'document.processing_aborted_access_revoked',
          }),
        }),
      );
    });
  });
});
