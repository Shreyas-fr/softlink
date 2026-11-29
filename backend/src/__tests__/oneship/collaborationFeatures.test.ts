import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';

const ORG_OWNER = '11111111-1111-4111-8111-111111111111';
const ORG_PARTNER = '22222222-2222-4222-8222-222222222222';
const ORG_OUTSIDER = '66666666-6666-4666-8666-666666666666';

const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_GROUP_ID = 'grp-packing-list-1';
const DOC_GROUP_SINGLE = 'grp-single-1';
const DOC_V1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const DOC_V2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const DOC_SINGLE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003';
const DISCREPANCY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const SHA_V1 = 'a'.repeat(64);
const SHA_V2 = 'b'.repeat(64);

function buildCollabTestApp() {
  const state: any = {
    organizations: [
      { id: ORG_OWNER, name: 'Demo Exporter' },
      { id: ORG_PARTNER, name: 'Demo Freight Forwarder' },
      { id: ORG_OUTSIDER, name: 'Outsider Logistics' },
    ],
    shipments: [
      {
        id: SHIPMENT_ID,
        orgId: ORG_OWNER,
        reference: 'SHP-MUM-HAM-001',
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
        partnerRole: 'FREIGHT_FORWARDER',
        status: 'ACCEPTED',
        invitedEmail: 'ops@forwarder.io',
        acceptedAt: new Date('2026-11-29T01:00:00Z'),
        createdAt: new Date('2026-11-29T00:30:00Z'),
      },
      {
        id: 'partner-outsider-own',
        orgId: ORG_OUTSIDER,
        shipmentId: 'other-shipment',
        partnerOrgId: ORG_PARTNER,
        partnerRole: 'BROKER',
        status: 'ACCEPTED',
        invitedEmail: 'secret@outsider.io',
        acceptedAt: new Date('2026-11-29T01:00:00Z'),
        createdAt: new Date('2026-11-29T00:30:00Z'),
      },
    ],
    documentVersions: [
      {
        id: DOC_V1_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentGroupId: DOC_GROUP_ID,
        documentType: 'PACKING_LIST',
        version: 1,
        isLatest: false,
        approvalStatus: 'UNVERIFIED',
        attachment: {
          fileName: 'packing_list_v1.pdf',
          description: `OneShip PACKING_LIST | sha256:${SHA_V1}`,
        },
        extractionResults: [
          {
            id: 'ext-v1',
            verificationStatus: 'UNVERIFIED',
            fields: {
              documentNumber: { value: 'PL-2026-01', confidence: 0.96, sourceSnippet: 'PL-2026-01' },
              quantity: { value: 120, confidence: 0.94, sourceSnippet: 'Total Qty: 120 cartons' },
              unit: { value: 'cartons', confidence: 0.95, sourceSnippet: '120 cartons' },
              grossWeight: { value: '1400 kg', confidence: 0.91, sourceSnippet: 'Gross: 1400 kg' },
            },
          },
        ],
      },
      {
        id: DOC_V2_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentGroupId: DOC_GROUP_ID,
        documentType: 'PACKING_LIST',
        version: 2,
        isLatest: true,
        approvalStatus: 'APPROVED',
        attachment: {
          fileName: 'packing_list_v2.pdf',
          description: `OneShip PACKING_LIST | sha256:${SHA_V2}`,
        },
        extractionResults: [
          {
            id: 'ext-v2',
            verificationStatus: 'VERIFIED',
            fields: {
              documentNumber: { value: 'PL-2026-01', confidence: 0.97, sourceSnippet: 'PL-2026-01' },
              quantity: { value: 100, confidence: 0.98, sourceSnippet: 'Total Qty: 100 cartons' },
              unit: { value: 'cartons', confidence: 0.96, sourceSnippet: '100 cartons' },
              grossWeight: { value: '1400 kg', confidence: 0.92, sourceSnippet: 'Gross: 1400 kg' },
              destination: { value: 'Hamburg, Germany', confidence: 0.93, sourceSnippet: 'Port: Hamburg' },
            },
          },
        ],
      },
      {
        id: DOC_SINGLE_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentGroupId: DOC_GROUP_SINGLE,
        documentType: 'COMMERCIAL_INVOICE',
        version: 1,
        isLatest: true,
        approvalStatus: 'UNVERIFIED',
        attachment: {
          fileName: 'invoice_v1.pdf',
          description: `OneShip COMMERCIAL_INVOICE | sha256:${SHA_V1}`,
        },
        extractionResults: [],
      },
    ],
    discrepancies: [
      {
        id: DISCREPANCY_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentIds: [DOC_V1_ID],
        fieldName: 'quantity',
        discrepancyType: 'VALUE_MISMATCH',
        valueA: '120',
        valueB: '100',
        severity: 'HIGH',
        explanation: 'Packing List v1 quantity 120 != Invoice quantity 100',
        reviewStatus: 'CORRECTED',
        createdAt: new Date('2026-11-29T02:00:00Z'),
      },
    ],
    comments: [],
    auditLogs: [
      {
        id: 'al-owner-1',
        orgId: ORG_OWNER,
        entityType: 'document_version',
        entityId: DOC_V2_ID,
        action: 'document.downloaded',
        description: 'Downloaded PACKING_LIST v2',
        changes: {},
        userId: 'user-owner',
        userName: 'owner@exporter.io',
        ipAddress: '127.0.0.1',
        createdAt: new Date('2026-11-29T03:00:00Z'),
      },
      {
        id: 'al-owner-2',
        orgId: ORG_OWNER,
        entityType: 'shipment_partner',
        entityId: 'partner-1',
        action: 'oneship.partner_invited',
        description: 'Invited Demo Freight Forwarder',
        changes: {},
        userId: 'user-owner',
        userName: 'owner@exporter.io',
        ipAddress: '127.0.0.1',
        createdAt: new Date('2026-11-29T03:05:00Z'),
      },
      {
        id: 'al-outsider-1',
        orgId: ORG_OUTSIDER,
        entityType: 'document_version',
        entityId: 'secret-doc',
        action: 'document.downloaded',
        description: 'SECRET OUTSIDER AUDIT LOG',
        changes: {},
        userId: 'user-outsider',
        userName: 'outsider@corp.io',
        ipAddress: '10.0.0.1',
        createdAt: new Date('2026-11-29T03:10:00Z'),
      },
    ],
    integrationEvents: [
      {
        id: 'ie-owner-ok',
        orgId: ORG_OWNER,
        source: 'transporter_system',
        externalShipmentId: 'FWD-1024',
        shipmentId: SHIPMENT_ID,
        eventType: 'ARRIVED_AT_PORT',
        status: 'PROCESSED',
        errorMessage: null,
        receivedAt: new Date('2026-11-29T04:00:00Z'),
      },
      {
        id: 'ie-owner-rej',
        orgId: ORG_OWNER,
        source: 'unknown',
        externalShipmentId: 'FWD-1024',
        shipmentId: null,
        eventType: 'INVALID_SIGNATURE',
        status: 'REJECTED_INVALID_SIGNATURE',
        errorMessage: 'Invalid or missing X-Webhook-Signature',
        receivedAt: new Date('2026-11-29T04:05:00Z'),
      },
      {
        id: 'ie-outsider-rej',
        orgId: ORG_OUTSIDER,
        source: 'outsider_sys',
        externalShipmentId: 'OUT-99',
        shipmentId: null,
        eventType: 'RATE_LIMITED',
        status: 'REJECTED_RATE_LIMITED',
        errorMessage: 'Rate limit exceeded',
        receivedAt: new Date('2026-11-29T04:10:00Z'),
      },
    ],
    apiKeys: [
      {
        id: 'key-owner-1',
        orgId: ORG_OWNER,
        name: 'Exporter Active Key',
        keyPrefix: 'os_live_abcd',
        keyHash: 'SUPER_SECRET_HASH_MUST_NOT_LEAK',
        active: true,
        lastUsedAt: new Date('2026-11-29T04:00:00Z'),
        createdAt: new Date('2026-11-29T00:00:00Z'),
      },
      {
        id: 'key-owner-2',
        orgId: ORG_OWNER,
        name: 'Exporter Revoked Key',
        keyPrefix: 'os_live_efgh',
        keyHash: 'ANOTHER_SECRET_HASH',
        active: false,
        lastUsedAt: null,
        createdAt: new Date('2026-11-28T00:00:00Z'),
      },
      {
        id: 'key-outsider-1',
        orgId: ORG_OUTSIDER,
        name: 'Outsider Key',
        keyPrefix: 'os_live_zzzz',
        keyHash: 'OUTSIDER_HASH',
        active: true,
        lastUsedAt: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
      },
    ],
    shipmentEvents: [],
  };

  const pickSelected = (row: Record<string, any>, select?: Record<string, any>) => {
    if (!select) return { ...row };
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true) out[k] = row[k];
      else if (v && typeof v === 'object' && v.select && row[k]) out[k] = pickSelected(row[k], v.select);
    }
    return out;
  };

  const prisma: any = {
    organization: {
      findMany: jest.fn(async ({ where }: any) =>
        state.organizations.filter((o: any) => !where?.id?.in || where.id.in.includes(o.id)),
      ),
    },
    shipment: {
      findFirst: jest.fn(async ({ where }: any) => {
        const s = state.shipments.find((x: any) => x.id === where.id);
        if (!s) return null;
        const partners = state.partners.filter((p: any) => p.shipmentId === s.id);
        if (where.OR) {
          const allowed = where.OR.some((cond: any) => {
            if (cond.orgId && s.orgId === cond.orgId) return true;
            const pOrg = cond.partners?.some?.partnerOrgId;
            const pStatus = cond.partners?.some?.status;
            if (pOrg) {
              return partners.some((p: any) => p.partnerOrgId === pOrg && p.status === pStatus);
            }
            return false;
          });
          if (!allowed) return null;
        }
        return {
          ...s,
          partners,
        };
      }),
    },
    shipmentPartner: {
      findMany: jest.fn(async ({ where }: any) =>
        state.partners
          .filter((p: any) => (where?.orgId ? p.orgId === where.orgId : true))
          .map((p: any) => ({
            ...p,
            shipment: state.shipments.find((s: any) => s.id === p.shipmentId) ?? null,
          })),
      ),
    },
    documentVersion: {
      findMany: jest.fn(async ({ where }: any) =>
        state.documentVersions
          .filter((d: any) => {
            if (where?.orgId && d.orgId !== where.orgId) return false;
            if (where?.shipmentId && d.shipmentId !== where.shipmentId) return false;
            if (where?.documentGroupId && d.documentGroupId !== where.documentGroupId) return false;
            return true;
          })
          .sort((a: any, b: any) => a.version - b.version),
      ),
    },
    documentDiscrepancy: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.discrepancies.find((d: any) => {
          if (d.id !== where.id) return false;
          if (where.OR) {
            return where.OR.some((cond: any) => {
              if (cond.orgId && d.orgId === cond.orgId) return true;
              const pOrg = cond.shipment?.partners?.some?.partnerOrgId;
              const pStatus = cond.shipment?.partners?.some?.status;
              if (pOrg) {
                return state.partners.some(
                  (p: any) => p.shipmentId === d.shipmentId && p.partnerOrgId === pOrg && p.status === pStatus,
                );
              }
              return false;
            });
          }
          return true;
        }) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.discrepancies.filter(
          (d: any) =>
            (!where?.orgId || d.orgId === where.orgId) &&
            (!where?.shipmentId || d.shipmentId === where.shipmentId),
        ),
      ),
    },
    comment: {
      findMany: jest.fn(async ({ where }: any) =>
        state.comments
          .filter(
            (c: any) =>
              c.orgId === where.orgId &&
              c.entityType === where.entityType &&
              c.entityId === where.entityId &&
              c.deletedAt === null,
          )
          .sort((a: any, b: any) => a.createdAt.getTime() - b.createdAt.getTime()),
      ),
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: `comment-${state.comments.length + 1}`,
          deletedAt: null,
          createdAt: new Date(Date.now() + state.comments.length * 1000),
          updatedAt: new Date(),
          ...data,
        };
        state.comments.push(row);
        return row;
      }),
    },
    auditLog: {
      findMany: jest.fn(async ({ where, select }: any) =>
        state.auditLogs
          .filter((a: any) => {
            if (where?.orgId && a.orgId !== where.orgId) return false;
            if (where?.action && a.action !== where.action) return false;
            if (where?.entityType && a.entityType !== where.entityType) return false;
            return true;
          })
          .map((a: any) => pickSelected(a, select)),
      ),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `al-${state.auditLogs.length + 1}`, createdAt: new Date(), ...data };
        state.auditLogs.push(row);
        return row;
      }),
    },
    integrationEvent: {
      findMany: jest.fn(async ({ where, select }: any) =>
        state.integrationEvents
          .filter((e: any) => (!where?.orgId || e.orgId === where.orgId))
          .map((e: any) => pickSelected(e, select)),
      ),
    },
    apiKey: {
      findMany: jest.fn(async ({ where, select }: any) =>
        state.apiKeys
          .filter((k: any) => (!where?.orgId || k.orgId === where.orgId))
          .map((k: any) => pickSelected(k, select)),
      ),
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
  app.decorate('prisma', prisma as unknown as PrismaClient);
  app.addHook('preHandler', async (req) => {
    req.orgId = (req.headers['x-test-org'] as string) || ORG_OWNER;
    req.user = {
      sub: (req.headers['x-test-user'] as string) || 'user-owner',
      email: (req.headers['x-test-email'] as string) || 'owner@exporter.io',
      roles: ['admin'],
      permissions: ['*'],
      organizationId: req.orgId,
    } as any;
  });

  return { app, state };
}

describe('OneShip Phase 2 — Document Version Diff, Discrepancy Threads & Security Overview', () => {
  // ─── 1. Document Version Diff ─────────────────────────────────────────────
  describe('GET /api/v1/oneship/shipments/:shipmentId/documents/:documentGroupId/diff', () => {
    it('computes v1 -> v2 diff showing quantity: 120 -> 100 and added destination', async () => {
      const { app } = buildCollabTestApp();
      await app.register(oneshipCollaborationRoutes);
      await app.ready();

      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents/${DOC_GROUP_ID}/diff`,
        headers: { 'x-test-org': ORG_OWNER },
      });

      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.documentGroupId).toBe(DOC_GROUP_ID);
      expect(data.documentType).toBe('PACKING_LIST');
      expect(data.fromVersion).toEqual({
        id: DOC_V1_ID,
        version: 1,
        fileName: 'packing_list_v1.pdf',
        sha256: SHA_V1,
      });
      expect(data.toVersion).toEqual({
        id: DOC_V2_ID,
        version: 2,
        fileName: 'packing_list_v2.pdf',
        sha256: SHA_V2,
      });
      expect(data.changes).toHaveLength(15);
      expect(data.changedCount).toBe(2); // quantity CHANGED + destination ADDED

      const qtyChange = data.changes.find((c: any) => c.fieldName === 'quantity');
      expect(qtyChange).toEqual({
        fieldName: 'quantity',
        previousValue: 120,
        currentValue: 100,
        changeType: 'CHANGED',
        previousSnippet: 'Total Qty: 120 cartons',
        currentSnippet: 'Total Qty: 100 cartons',
      });

      const destChange = data.changes.find((c: any) => c.fieldName === 'destination');
      expect(destChange.changeType).toBe('ADDED');
      expect(destChange.currentValue).toBe('Hamburg, Germany');

      expect(data.resolvedDiscrepancies).toHaveLength(1);
      expect(data.openDiscrepancies).toHaveLength(0);
      await app.close();
    });

    it('returns 400 when document group has fewer than 2 versions', async () => {
      const { app } = buildCollabTestApp();
      await app.register(oneshipCollaborationRoutes);
      await app.ready();

      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents/${DOC_GROUP_SINGLE}/diff`,
        headers: { 'x-test-org': ORG_OWNER },
      });

      expect(res.statusCode).toBe(400);
      await app.close();
    });

    it('returns 404 for outsider org attempting to view version diff', async () => {
      const { app } = buildCollabTestApp();
      await app.register(oneshipCollaborationRoutes);
      await app.ready();

      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents/${DOC_GROUP_ID}/diff`,
        headers: { 'x-test-org': ORG_OUTSIDER },
      });

      expect(res.statusCode).toBe(404);
      await app.close();
    });
  });

  // ─── 2. Discrepancy Discussion Threads ────────────────────────────────────
  describe('Discrepancy Discussion Threads (POST & GET /discrepancies/:id/comments)', () => {
    it('allows owner and accepted partner to post and read chronological comments, writing AuditLog & ShipmentEvent', async () => {
      const { app, state } = buildCollabTestApp();
      await app.register(oneshipCollaborationRoutes);
      await app.ready();

      // Reject empty/whitespace body with 400
      const emptyRes = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}/comments`,
        headers: { 'x-test-org': ORG_OWNER },
        payload: { body: '   ' },
      });
      expect(emptyRes.statusCode).toBe(400);

      // Owner posts first comment
      const post1 = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}/comments`,
        headers: {
          'x-test-org': ORG_OWNER,
          'x-test-user': 'user-owner',
          'x-test-email': 'owner@exporter.io',
        },
        payload: { body: 'Confirmed warehouse pallet count is 100 cartons.' },
      });
      expect(post1.statusCode).toBe(201);
      expect(post1.json().data.entityType).toBe('document_discrepancy');
      expect(post1.json().data.visibleToCustomer).toBe(true);

      // Accepted partner posts reply
      const post2 = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}/comments`,
        headers: {
          'x-test-org': ORG_PARTNER,
          'x-test-user': 'user-forwarder',
          'x-test-email': 'ops@forwarder.io',
        },
        payload: { body: 'Uploading corrected Packing List v2 now.' },
      });
      expect(post2.statusCode).toBe(201);

      // GET comments returns both in chronological order
      const getRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}/comments`,
        headers: { 'x-test-org': ORG_PARTNER },
      });
      expect(getRes.statusCode).toBe(200);
      const comments = getRes.json().data;
      expect(comments).toHaveLength(2);
      expect(comments[0].authorName).toBe('owner@exporter.io');
      expect(comments[1].authorName).toBe('ops@forwarder.io');

      // AuditLog and ShipmentEvent created
      expect(state.auditLogs.some((a: any) => a.action === 'discrepancy.comment_added')).toBe(true);
      expect(state.shipmentEvents.some((e: any) => e.eventType === 'oneship.discrepancy_comment_added')).toBe(true);

      await app.close();
    });

    it('returns 404 for outsider org on GET and POST discrepancy comments', async () => {
      const { app } = buildCollabTestApp();
      await app.register(oneshipCollaborationRoutes);
      await app.ready();

      const getRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}/comments`,
        headers: { 'x-test-org': ORG_OUTSIDER },
      });
      expect(getRes.statusCode).toBe(404);

      const postRes = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}/comments`,
        headers: { 'x-test-org': ORG_OUTSIDER },
        payload: { body: 'Unauthorized intrusion attempt' },
      });
      expect(postRes.statusCode).toBe(404);

      await app.close();
    });
  });

  // ─── 3. Security & Audit Centre Overview ──────────────────────────────────
  describe('GET /api/v1/oneship/security/overview', () => {
    it('returns org-scoped security summary, filters audit logs, and never leaks outsider data or keyHash', async () => {
      const { app } = buildCollabTestApp();
      await app.register(oneshipCollaborationRoutes);
      await app.ready();

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/oneship/security/overview',
        headers: { 'x-test-org': ORG_OWNER },
      });

      expect(res.statusCode).toBe(200);
      const bodyStr = res.body;
      // Never leaks keyHash or outsider data
      expect(bodyStr).not.toContain('SUPER_SECRET_HASH');
      expect(bodyStr).not.toContain('SECRET OUTSIDER AUDIT LOG');
      expect(bodyStr).not.toContain('secret@outsider.io');

      const data = res.json().data;
      expect(data.status).toBe('ATTENTION'); // 1 rejected webhook for ORG_OWNER
      expect(data.summary).toEqual({
        totalAuditEvents: 2,
        documentDownloads: 1,
        partnerChanges: 1,
        rejectedWebhooks: 1,
        processedWebhooks: 1,
        activeApiKeys: 1,
        revokedApiKeys: 1,
        verifiedDocuments: 1,
        unverifiedDocuments: 2,
      });
      expect(data.recentAuditLogs).toHaveLength(2);
      expect(data.recentRejectedWebhooks).toHaveLength(1);
      expect(data.recentRejectedWebhooks[0].status).toBe('REJECTED_INVALID_SIGNATURE');
      expect(data.partnerGrants).toHaveLength(1);
      expect(data.partnerGrants[0].partnerOrgName).toBe('Demo Freight Forwarder');

      // Query filter by action
      const filtered = await app.inject({
        method: 'GET',
        url: '/api/v1/oneship/security/overview?action=document.downloaded',
        headers: { 'x-test-org': ORG_OWNER },
      });
      expect(filtered.statusCode).toBe(200);
      expect(filtered.json().data.recentAuditLogs).toHaveLength(1);
      expect(filtered.json().data.recentAuditLogs[0].action).toBe('document.downloaded');

      // Partner org with zero rejected webhooks gets HEALTHY status
      const partnerRes = await app.inject({
        method: 'GET',
        url: '/api/v1/oneship/security/overview',
        headers: { 'x-test-org': ORG_PARTNER },
      });
      expect(partnerRes.statusCode).toBe(200);
      expect(partnerRes.json().data.status).toBe('HEALTHY');
      expect(partnerRes.json().data.summary.totalAuditEvents).toBe(0);

      await app.close();
    });
  });
});
