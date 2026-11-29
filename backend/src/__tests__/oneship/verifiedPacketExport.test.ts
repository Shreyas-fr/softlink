import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';

const ORG_OWNER = '11111111-1111-4111-8111-111111111111';
const ORG_FORWARDER = '22222222-2222-4222-8222-222222222222';
const ORG_PENDING = '33333333-3333-4333-8333-333333333333';
const ORG_OUTSIDER = '66666666-6666-4666-8666-666666666666';

const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_CI_V1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const DOC_CI_V2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const DOC_PL_V1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
const DISCREPANCY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ISSUE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

interface MockState {
  organizations: Array<{ id: string; name: string }>;
  shipments: Array<any>;
  partners: Array<any>;
  externalReferences: Array<any>;
  documentVersions: Array<any>;
  extractionResults: Array<any>;
  discrepancies: Array<any>;
  issues: Array<any>;
  auditLogs: Array<any>;
  events: Array<any>;
}

function createInitialState(): MockState {
  return {
    organizations: [
      { id: ORG_OWNER, name: 'Demo Exporter Ltd' },
      { id: ORG_FORWARDER, name: 'Global Freight Forwarder' },
      { id: ORG_PENDING, name: 'Pending Customs Broker' },
      { id: ORG_OUTSIDER, name: 'Unrelated Logistics Corp' },
    ],
    shipments: [
      {
        id: SHIPMENT_ID,
        orgId: ORG_OWNER,
        reference: 'SHP-EXP-2026-001',
        status: 'in_progress',
        archived: false,
        deletedAt: null,
        origin: { id: 'loc-1', name: 'Mumbai JNPT Port', city: 'Mumbai', country: 'India' },
        destination: { id: 'loc-2', name: 'Hamburg Port Terminal', city: 'Hamburg', country: 'Germany' },
        customer: { id: 'cust-1', name: 'Hamburg Maritime Imports GmbH' },
      },
    ],
    partners: [
      {
        id: 'partner-fwd',
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_FORWARDER,
        partnerRole: 'FREIGHT_FORWARDER',
        status: 'ACCEPTED',
        acceptedAt: new Date('2026-11-29T00:30:00Z'),
        createdAt: new Date('2026-11-29T00:10:00Z'),
      },
      {
        id: 'partner-pending',
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_PENDING,
        partnerRole: 'CUSTOMS_BROKER',
        status: 'INVITED',
        acceptedAt: null,
        createdAt: new Date('2026-11-29T00:20:00Z'),
      },
    ],
    externalReferences: [
      {
        id: 'ref-1',
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        refType: 'BL_NUMBER',
        refValue: 'MAEU-987654321',
        source: 'carrier',
        createdAt: new Date('2026-11-29T00:15:00Z'),
      },
    ],
    documentVersions: [
      {
        id: DOC_CI_V1_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        attachmentId: 'att-ci-1',
        documentGroupId: 'grp-ci',
        documentType: 'COMMERCIAL_INVOICE',
        version: 1,
        isLatest: false,
        uploadedByOrgId: ORG_OWNER,
        uploadedBy: 'user-owner',
        approvalStatus: 'UNVERIFIED',
        approvedBy: null,
        approvedAt: null,
        createdAt: new Date('2026-11-29T01:00:00Z'),
        attachment: { fileName: 'invoice_v1.pdf', mimeType: 'application/pdf', fileSize: 12040 },
      },
      {
        id: DOC_CI_V2_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        attachmentId: 'att-ci-2',
        documentGroupId: 'grp-ci',
        documentType: 'COMMERCIAL_INVOICE',
        version: 2,
        isLatest: true,
        uploadedByOrgId: ORG_OWNER,
        uploadedBy: 'user-owner',
        approvalStatus: 'UNVERIFIED',
        approvedBy: null,
        approvedAt: null,
        createdAt: new Date('2026-11-29T02:00:00Z'),
        attachment: { fileName: 'invoice_v2.pdf', mimeType: 'application/pdf', fileSize: 13500 },
      },
      {
        id: DOC_PL_V1_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        attachmentId: 'att-pl-1',
        documentGroupId: 'grp-pl',
        documentType: 'PACKING_LIST',
        version: 1,
        isLatest: true,
        uploadedByOrgId: ORG_FORWARDER,
        uploadedBy: 'user-fwd',
        approvalStatus: 'UNVERIFIED',
        approvedBy: null,
        approvedAt: null,
        createdAt: new Date('2026-11-29T02:10:00Z'),
        attachment: { fileName: 'packing_list.pdf', mimeType: 'application/pdf', fileSize: 9800 },
      },
    ],
    extractionResults: [
      {
        id: 'ext-ci-2',
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentVersionId: DOC_CI_V2_ID,
        documentType: 'COMMERCIAL_INVOICE',
        schemaVersion: 'logistics-v1',
        fields: {
          invoiceNumber: {
            value: 'INV-2026-009',
            confidence: 0.98,
            sourcePage: 1,
            sourceSnippet: 'Invoice No: INV-2026-009',
          },
          grossWeightKg: {
            value: 12500,
            confidence: 0.91,
            sourcePage: 1,
            sourceSnippet: 'Gross Weight: 12,500 KG',
          },
        },
        warnings: ['Verify HS code digit length'],
        model: 'qwen2.5:7b-instruct',
        isCachedFallback: false,
        verificationStatus: 'UNVERIFIED',
        verifiedBy: null,
        verifiedAt: null,
        createdAt: new Date('2026-11-29T02:01:00Z'),
      },
      {
        id: 'ext-pl-1',
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentVersionId: DOC_PL_V1_ID,
        documentType: 'PACKING_LIST',
        schemaVersion: 'logistics-v1',
        fields: {
          grossWeightKg: {
            value: 12500,
            confidence: 0.96,
            sourcePage: 1,
            sourceSnippet: 'Total Gross Weight: 12500 kg',
          },
        },
        warnings: [],
        model: 'qwen2.5:7b-instruct',
        isCachedFallback: true,
        verificationStatus: 'UNVERIFIED',
        verifiedBy: null,
        verifiedAt: null,
        createdAt: new Date('2026-11-29T02:11:00Z'),
      },
    ],
    discrepancies: [],
    issues: [],
    auditLogs: [],
    events: [
      {
        id: 'evt-2',
        shipmentId: SHIPMENT_ID,
        eventType: 'oneship.document_uploaded',
        description: 'Uploaded COMMERCIAL_INVOICE v2 (invoice_v2.pdf)',
        source: 'user',
        eventTime: new Date('2026-11-29T02:00:00Z'),
        rawPayload: { documentVersionId: DOC_CI_V2_ID },
      },
      {
        id: 'evt-1',
        shipmentId: SHIPMENT_ID,
        eventType: 'oneship.shipment_created',
        description: 'Shipment created',
        source: 'system',
        eventTime: new Date('2026-11-29T00:00:00Z'),
        rawPayload: null,
      },
    ],
  };
}

function createMockPrisma(state: MockState): PrismaClient {
  let seq = 1;
  const prisma: any = {
    organization: {
      findMany: async ({ where }: any) => {
        const ids = where?.id?.in ?? [];
        return state.organizations.filter((o) => ids.includes(o.id));
      },
    },
    shipment: {
      findFirst: async ({ where, include, select }: any) => {
        const matchesOr = (s: any, orClauses: any[]): boolean =>
          orClauses.some((clause) => {
            if (clause.orgId && s.orgId === clause.orgId) return true;
            if (clause.partners?.some) {
              const cond = clause.partners.some;
              return state.partners.some(
                (p) =>
                  p.shipmentId === s.id &&
                  (!cond.partnerOrgId || p.partnerOrgId === cond.partnerOrgId) &&
                  (!cond.status || p.status === cond.status),
              );
            }
            return false;
          });

        const found = state.shipments.find((s) => {
          if (where.id && s.id !== where.id) return false;
          if (where.orgId && s.orgId !== where.orgId) return false;
          if (where.OR && !matchesOr(s, where.OR)) return false;
          return true;
        });
        if (!found) return null;

        const partnersFilter = include?.partners?.where ?? select?.partners?.where;
        const partners = state.partners.filter(
          (p) =>
            p.shipmentId === found.id &&
            (!partnersFilter?.partnerOrgId || p.partnerOrgId === partnersFilter.partnerOrgId),
        );
        const externalReferences = state.externalReferences.filter((r) => r.shipmentId === found.id);

        return {
          ...found,
          partners,
          externalReferences,
        };
      },
    },
    documentVersion: {
      findMany: async ({ where }: any) => {
        return state.documentVersions
          .filter(
            (d) =>
              (!where.orgId || d.orgId === where.orgId) &&
              (!where.shipmentId || d.shipmentId === where.shipmentId),
          )
          .sort((a, b) => {
            const typeCmp = a.documentType.localeCompare(b.documentType);
            return typeCmp !== 0 ? typeCmp : b.version - a.version;
          })
          .map((d) => ({
            ...d,
            extractionResults: state.extractionResults
              .filter((e) => e.documentVersionId === d.id)
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, 1),
          }));
      },
    },
    documentDiscrepancy: {
      findMany: async ({ where }: any) =>
        state.discrepancies.filter(
          (d) => (!where.orgId || d.orgId === where.orgId) && (!where.shipmentId || d.shipmentId === where.shipmentId),
        ),
    },
    issue: {
      findMany: async ({ where }: any) =>
        state.issues.filter((i) => {
          if (where.orgId && i.orgId !== where.orgId) return false;
          if (where.id?.in && !where.id.in.includes(i.id)) return false;
          return true;
        }),
    },
    shipmentEvent: {
      findMany: async ({ where, orderBy }: any) => {
        const list = state.events.filter((e) => {
          if (where.shipmentId && e.shipmentId !== where.shipmentId) return false;
          if (where.shipment?.orgId) {
            const ship = state.shipments.find((s) => s.id === e.shipmentId);
            if (!ship || ship.orgId !== where.shipment.orgId) return false;
          }
          return true;
        });
        const dir = Array.isArray(orderBy) ? orderBy[0]?.eventTime : orderBy?.eventTime;
        return [...list].sort((a, b) =>
          dir === 'asc'
            ? a.eventTime.getTime() - b.eventTime.getTime()
            : b.eventTime.getTime() - a.eventTime.getTime(),
        );
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        const row = { id: `audit-${seq++}`, createdAt: new Date(), ...data };
        state.auditLogs.push(row);
        return row;
      },
    },
  };
  return prisma as PrismaClient;
}

async function buildTestApp(state: MockState): Promise<FastifyInstance> {
  const prisma = createMockPrisma(state);
  const server = Fastify();
  server.decorate('prisma', prisma);

  server.addHook('preHandler', async (req) => {
    const orgId = req.headers['x-test-org-id'] as string | undefined;
    const userId = (req.headers['x-test-user-id'] as string | undefined) ?? 'user-test';
    req.orgId = orgId;
    req.user = {
      sub: userId,
      email: `${userId}@oneship.demo`,
      roles: ['admin'],
      permissions: ['*'],
      organizationId: orgId,
      iat: 0,
      exp: 9999999999,
      iss: 'open-tms-auth',
    };
  });

  await server.register(oneshipCollaborationRoutes);
  await server.ready();
  return server;
}

describe('OneShip Verified-Packet JSON Export (GET /api/v1/oneship/shipments/:shipmentId/export)', () => {
  let state: MockState;
  let server: FastifyInstance;

  beforeEach(async () => {
    state = createInitialState();
    server = await buildTestApp(state);
  });

  afterEach(async () => {
    await server.close();
  });

  it('returns 404 for uninvited outsider org and pending INVITED org', async () => {
    const outsiderRes = await server.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/export`,
      headers: { 'x-test-org-id': ORG_OUTSIDER },
    });
    expect(outsiderRes.statusCode).toBe(404);
    expect(state.auditLogs).toHaveLength(0);

    const pendingRes = await server.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/export`,
      headers: { 'x-test-org-id': ORG_PENDING },
    });
    expect(pendingRes.statusCode).toBe(404);
    expect(state.auditLogs).toHaveLength(0);
  });

  it('returns 200 with fullyVerified=false and explicit UNVERIFIED flags when documents are not verified', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/export`,
      headers: { 'x-test-org-id': ORG_FORWARDER, 'x-test-user-id': 'user-fwd' },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.error).toBeNull();

    const packet = body.data;
    expect(packet.schemaVersion).toBe('oneship-verified-packet-v1');
    expect(packet.disclaimer).toBe(
      'Export format for downstream systems; not an integration with Logi-Sys or Live IMPEX.',
    );
    expect(typeof packet.generatedAt).toBe('string');
    expect(packet.fullyVerified).toBe(false);
    expect(packet.unverifiedDocumentCount).toBe(2);
    expect(packet.openDiscrepancyCount).toBe(0);

    // Shipment & partner metadata
    expect(packet.shipment.reference).toBe('SHP-EXP-2026-001');
    expect(packet.shipment.externalReferences).toHaveLength(1);
    expect(packet.partners).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          partnerOrgName: 'Global Freight Forwarder',
          partnerRole: 'FREIGHT_FORWARDER',
          status: 'ACCEPTED',
        }),
      ]),
    );

    // All 3 document versions included (ordered by documentType asc, version desc)
    expect(packet.documents).toHaveLength(3);
    expect(packet.documents[0].id).toBe(DOC_CI_V2_ID);
    expect(packet.documents[1].id).toBe(DOC_CI_V1_ID);
    expect(packet.documents[2].id).toBe(DOC_PL_V1_ID);

    for (const doc of packet.documents) {
      expect(doc.approvalStatus).toBe('UNVERIFIED');
      expect(doc.verificationStatus).toBe('UNVERIFIED');
      expect(doc.verifiedBy).toBeNull();
      expect(doc.verifiedAt).toBeNull();
    }

    // Extracted fields preserve value, confidence, sourcePage, sourceSnippet
    expect(packet.documents[0].extractedFields.invoiceNumber).toEqual({
      value: 'INV-2026-009',
      confidence: 0.98,
      sourcePage: 1,
      sourceSnippet: 'Invoice No: INV-2026-009',
    });
    expect(packet.documents[2].isCachedFallback).toBe(true);

    // Correction history ordered eventTime asc
    expect(packet.correctionHistory.map((e: any) => e.id)).toEqual(['evt-1', 'evt-2']);

    // Audit log recorded
    expect(state.auditLogs).toHaveLength(1);
    expect(state.auditLogs[0]).toMatchObject({
      orgId: ORG_OWNER,
      entityType: 'shipment',
      entityId: SHIPMENT_ID,
      action: 'shipment.packet_exported',
      userId: 'user-fwd',
    });
  });

  it('returns 200 with fullyVerified=true when latest documents are APPROVED & VERIFIED and no OPEN discrepancies exist', async () => {
    const verifiedAt = new Date('2026-11-29T03:00:00Z');
    for (const doc of state.documentVersions) {
      if (doc.isLatest) {
        doc.approvalStatus = 'APPROVED';
        doc.approvedBy = 'user-owner';
        doc.approvedAt = verifiedAt;
      }
    }
    for (const ext of state.extractionResults) {
      ext.verificationStatus = 'VERIFIED';
      ext.verifiedBy = 'user-owner';
      ext.verifiedAt = verifiedAt;
    }

    const res = await server.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/export`,
      headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
    });

    expect(res.statusCode).toBe(200);
    const packet = res.json().data;
    expect(packet.fullyVerified).toBe(true);
    expect(packet.unverifiedDocumentCount).toBe(0);
    expect(packet.openDiscrepancyCount).toBe(0);

    const latestDocs = packet.documents.filter((d: any) => d.isLatest);
    expect(latestDocs).toHaveLength(2);
    for (const doc of latestDocs) {
      expect(doc.approvalStatus).toBe('APPROVED');
      expect(doc.verificationStatus).toBe('VERIFIED');
      expect(doc.verifiedBy).toBe('user-owner');
      expect(doc.verifiedAt).toBe(verifiedAt.toISOString());
    }
  });

  it('keeps fullyVerified=false when all documents are verified but an OPEN discrepancy remains', async () => {
    const verifiedAt = new Date('2026-11-29T03:00:00Z');
    for (const doc of state.documentVersions) {
      if (doc.isLatest) {
        doc.approvalStatus = 'APPROVED';
        doc.approvedBy = 'user-owner';
        doc.approvedAt = verifiedAt;
      }
    }
    for (const ext of state.extractionResults) {
      ext.verificationStatus = 'VERIFIED';
      ext.verifiedBy = 'user-owner';
      ext.verifiedAt = verifiedAt;
    }

    state.issues.push({
      id: ISSUE_ID,
      orgId: ORG_OWNER,
      title: '[OneShip Discrepancy] grossWeightKg mismatch on SHP-EXP-2026-001',
      status: 'open',
      priority: 'high',
      resolution: null,
      resolvedAt: null,
    });
    state.discrepancies.push({
      id: DISCREPANCY_ID,
      orgId: ORG_OWNER,
      shipmentId: SHIPMENT_ID,
      documentIds: [DOC_CI_V2_ID, DOC_PL_V1_ID],
      fieldName: 'grossWeightKg',
      discrepancyType: 'VALUE_MISMATCH',
      valueA: '12500',
      valueB: '14000',
      valueShipment: null,
      severity: 'HIGH',
      explanation: 'Gross weight differs between Commercial Invoice and Packing List',
      recommendedAction: 'Verify scale ticket weight',
      reviewStatus: 'OPEN',
      correctionTaskId: ISSUE_ID,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: new Date('2026-11-29T02:30:00Z'),
    });

    const res = await server.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/export`,
      headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
    });

    expect(res.statusCode).toBe(200);
    const packet = res.json().data;
    expect(packet.unverifiedDocumentCount).toBe(0);
    expect(packet.openDiscrepancyCount).toBe(1);
    expect(packet.fullyVerified).toBe(false);
    expect(packet.discrepancies).toHaveLength(1);
    expect(packet.discrepancies[0].correctionTask).toEqual({
      id: ISSUE_ID,
      title: '[OneShip Discrepancy] grossWeightKg mismatch on SHP-EXP-2026-001',
      status: 'open',
      priority: 'high',
      resolution: null,
      resolvedAt: null,
    });
  });
});
