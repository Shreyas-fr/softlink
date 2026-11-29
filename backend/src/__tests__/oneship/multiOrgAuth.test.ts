import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import type { PrismaClient } from '@prisma/client';
import {
  assertShipmentAccess,
  ShipmentAccessError,
  type ShipmentAccessAction,
} from '../../services/docIntelligence/shipmentAccess';
import { oneshipDocumentRoutes } from '../../routes/oneshipDocuments';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';
import { container } from '../../di/container';
import { TOKENS } from '../../di/tokens';

const ORG_OWNER = '11111111-1111-4111-8111-111111111111';
const ORG_FORWARDER = '22222222-2222-4222-8222-222222222222';
const ORG_BROKER = '33333333-3333-4333-8333-333333333333';
const ORG_TRANSPORTER = '44444444-4444-4444-8444-444444444444';
const ORG_VIEWER = '55555555-5555-4555-8555-555555555555';
const ORG_OUTSIDER = '66666666-6666-4666-8666-666666666666';

const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const JOB_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DISCREPANCY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ISSUE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PARTNER_INVITE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

interface MockState {
  organizations: Array<{ id: string; name: string }>;
  shipments: Array<any>;
  partners: Array<any>;
  externalReferences: Array<any>;
  attachments: Array<any>;
  documentVersions: Array<any>;
  jobs: Array<any>;
  extractionResults: Array<any>;
  discrepancies: Array<any>;
  issues: Array<any>;
  auditLogs: Array<any>;
  events: Array<any>;
  notifications: Array<any>;
}

function createInitialState(): MockState {
  return {
    organizations: [
      { id: ORG_OWNER, name: 'Demo Exporter' },
      { id: ORG_FORWARDER, name: 'Demo Freight Forwarder' },
      { id: ORG_BROKER, name: 'Demo Customs Broker' },
      { id: ORG_TRANSPORTER, name: 'Demo Transporter' },
      { id: ORG_VIEWER, name: 'Demo Viewer' },
      { id: ORG_OUTSIDER, name: 'Unauthorized Logistics Corp' },
    ],
    shipments: [
      {
        id: SHIPMENT_ID,
        orgId: ORG_OWNER,
        reference: 'SHP-MUM-HAM-001',
        status: 'in_progress',
        archived: false,
        deletedAt: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
        origin: { id: 'loc-1', name: 'Mumbai JNPT Port', city: 'Mumbai', country: 'India' },
        destination: { id: 'loc-2', name: 'Hamburg Port Terminal', city: 'Hamburg', country: 'Germany' },
        customer: { id: 'cust-1', name: 'Hamburg Maritime Imports GmbH' },
      },
    ],
    partners: [],
    externalReferences: [],
    attachments: [],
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
        approvedBy: null,
        approvedAt: null,
        createdAt: new Date('2026-11-29T01:00:00Z'),
        attachment: { id: 'att-1', fileName: '../secret invoice.pdf', mimeType: 'application/pdf', storageKey: 'files/att-1' },
      },
    ],
    jobs: [
      {
        id: JOB_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentVersionId: DOC_VERSION_ID,
        idempotencyKey: 'idem-1',
        correlationId: 'corr-1',
        schemaVersion: 'logistics-v1',
        status: 'COMPLETED',
        createdAt: new Date('2026-11-29T01:00:00Z'),
      },
    ],
    extractionResults: [
      {
        id: 'ext-1',
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentVersionId: DOC_VERSION_ID,
        jobId: JOB_ID,
        documentType: 'COMMERCIAL_INVOICE',
        schemaVersion: 'logistics-v1',
        fields: { totalAmount: { value: 50000, confidence: 0.95 } },
        warnings: [],
        verificationStatus: 'UNVERIFIED',
        verifiedBy: null,
        verifiedAt: null,
        createdAt: new Date('2026-11-29T01:01:00Z'),
      },
    ],
    discrepancies: [
      {
        id: DISCREPANCY_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        documentIds: [DOC_VERSION_ID],
        fieldName: 'grossWeight',
        discrepancyType: 'VALUE_MISMATCH',
        valueA: '12500',
        valueB: '14000',
        valueShipment: null,
        severity: 'HIGH',
        explanation: 'Gross weight differs between Invoice and Packing List',
        recommendedAction: 'Confirm scale ticket weight',
        reviewStatus: 'OPEN',
        correctionTaskId: ISSUE_ID,
        resolvedBy: null,
        resolvedAt: null,
        createdAt: new Date('2026-11-29T01:05:00Z'),
      },
    ],
    issues: [
      {
        id: ISSUE_ID,
        orgId: ORG_OWNER,
        title: '[OneShip Discrepancy] grossWeight mismatch on SHP-MUM-HAM-001',
        status: 'open',
        priority: 'high',
        category: 'compliance',
        sourceEntityType: 'shipment',
        sourceEntityId: SHIPMENT_ID,
        resolvedAt: null,
        resolvedBy: null,
        resolution: null,
        createdAt: new Date('2026-11-29T01:05:00Z'),
      },
    ],
    auditLogs: [],
    events: [
      {
        id: 'evt-1',
        shipmentId: SHIPMENT_ID,
        eventType: 'oneship.shipment_created',
        description: 'Shipment created',
        source: 'system',
        eventTime: new Date('2026-11-29T00:00:00Z'),
      },
    ],
    notifications: [
      {
        id: 'notif-owner-1',
        userId: 'user-owner',
        orgId: ORG_OWNER,
        title: 'Shipment SHP-MUM-HAM-001: ARRIVED_AT_PORT',
        body: 'Simulated transporter system reported ARRIVED_AT_PORT',
        category: 'shipment_update',
        severity: 'info',
        read: false,
        createdAt: new Date('2026-11-29T02:00:00Z'),
      },
      {
        id: 'notif-other-user',
        userId: 'user-other',
        orgId: ORG_OWNER,
        title: 'Other user notification',
        body: 'Should not leak to user-owner',
        category: 'shipment_update',
        severity: 'info',
        read: false,
        createdAt: new Date('2026-11-29T02:05:00Z'),
      },
      {
        id: 'notif-other-org',
        userId: 'user-owner',
        orgId: ORG_OUTSIDER,
        title: 'Other org notification',
        body: 'Should not leak across org boundary',
        category: 'shipment_update',
        severity: 'info',
        read: false,
        createdAt: new Date('2026-11-29T02:10:00Z'),
      },
    ],
  };
}

function createMockPrisma(state: MockState): PrismaClient {
  let seq = 1;
  const nextId = (prefixHex: string) =>
    `${prefixHex.padEnd(8, '0').slice(0, 8)}-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  function matchesShipmentOr(shipment: any, orClauses: any[]): boolean {
    return orClauses.some((clause) => {
      if (clause.orgId && shipment.orgId === clause.orgId) return true;
      if (clause.partners?.some) {
        const cond = clause.partners.some;
        return state.partners.some(
          (p) =>
            p.shipmentId === shipment.id &&
            (!cond.partnerOrgId || p.partnerOrgId === cond.partnerOrgId) &&
            (!cond.status || p.status === cond.status),
        );
      }
      return false;
    });
  }

  function matchesChildOr(row: any, orClauses: any[]): boolean {
    return orClauses.some((clause) => {
      if (clause.orgId && row.orgId === clause.orgId) return true;
      if (clause.shipment?.partners?.some) {
        const cond = clause.shipment.partners.some;
        return state.partners.some(
          (p) =>
            p.shipmentId === row.shipmentId &&
            (!cond.partnerOrgId || p.partnerOrgId === cond.partnerOrgId) &&
            (!cond.status || p.status === cond.status),
        );
      }
      return false;
    });
  }

  const prisma: any = {
    organization: {
      findUnique: async ({ where }: any) => state.organizations.find((o) => o.id === where.id) ?? null,
      findMany: async ({ where }: any) => {
        const ids = where?.id?.in ?? [];
        return state.organizations.filter((o) => ids.includes(o.id));
      },
    },
    shipment: {
      findFirst: async ({ where, include }: any) => {
        const found = state.shipments.find((s) => {
          if (where.id && s.id !== where.id) return false;
          if (where.orgId && s.orgId !== where.orgId) return false;
          if (where.OR && !matchesShipmentOr(s, where.OR)) return false;
          return true;
        });
        if (!found) return null;
        const result: any = { ...found };
        if (include?.partners) {
          const pWhere = include.partners.where;
          result.partners = state.partners.filter(
            (p) => p.shipmentId === found.id && (!pWhere?.partnerOrgId || p.partnerOrgId === pWhere.partnerOrgId),
          );
        }
        if (include?.externalReferences) {
          result.externalReferences = state.externalReferences.filter((r) => r.shipmentId === found.id);
        }
        if (include?._count) {
          result._count = {
            documentVersions: state.documentVersions.filter((d) => d.shipmentId === found.id).length,
            documentDiscrepancies: state.discrepancies.filter(
              (d) => d.shipmentId === found.id && d.reviewStatus === 'OPEN',
            ).length,
          };
        }
        return result;
      },
      findMany: async ({ where }: any) => {
        return state.shipments
          .filter((s) => {
            if (where.archived === false && s.archived) return false;
            if (where.deletedAt === null && s.deletedAt !== null) return false;
            if (where.OR && !matchesShipmentOr(s, where.OR)) return false;
            return true;
          })
          .map((s) => ({
            ...s,
            partners: state.partners.filter((p) => p.shipmentId === s.id),
            externalReferences: state.externalReferences.filter((r) => r.shipmentId === s.id),
            _count: {
              documentVersions: state.documentVersions.filter((d) => d.shipmentId === s.id).length,
              documentDiscrepancies: state.discrepancies.filter(
                (d) => d.shipmentId === s.id && d.reviewStatus === 'OPEN',
              ).length,
            },
          }));
      },
    },
    shipmentPartner: {
      findFirst: async ({ where }: any) =>
        state.partners.find(
          (p) =>
            (!where.id || p.id === where.id) &&
            (!where.orgId || p.orgId === where.orgId) &&
            (!where.shipmentId || p.shipmentId === where.shipmentId) &&
            (!where.partnerOrgId || p.partnerOrgId === where.partnerOrgId),
        ) ?? null,
      findUnique: async ({ where }: any) => state.partners.find((p) => p.id === where.id) ?? null,
      findMany: async ({ where }: any) =>
        state.partners
          .filter(
            (p) =>
              (!where.partnerOrgId || p.partnerOrgId === where.partnerOrgId) &&
              (!where.status || p.status === where.status),
          )
          .map((p) => ({
            ...p,
            shipment: state.shipments.find((s) => s.id === p.shipmentId) ?? null,
          })),
      create: async ({ data }: any) => {
        const row = {
          id: data.id ?? nextId('a1000001'),
          acceptedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.partners.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = state.partners.findIndex((p) => p.id === where.id && (!where.orgId || p.orgId === where.orgId));
        if (idx === -1) throw new Error('Partner not found');
        state.partners[idx] = { ...state.partners[idx], ...data, updatedAt: new Date() };
        return state.partners[idx];
      },
    },
    shipmentExternalReference: {
      upsert: async ({ where, create, update }: any) => {
        const key = where.orgId_refType_refValue;
        const idx = state.externalReferences.findIndex(
          (r) => r.orgId === key.orgId && r.refType === key.refType && r.refValue === key.refValue,
        );
        if (idx >= 0) {
          state.externalReferences[idx] = { ...state.externalReferences[idx], ...update };
          return state.externalReferences[idx];
        }
        const row = { id: nextId('a2000001'), createdAt: new Date(), ...create };
        state.externalReferences.push(row);
        return row;
      },
    },
    attachment: {
      create: async ({ data }: any) => {
        const row = { id: nextId('a3000001'), createdAt: new Date(), ...data };
        state.attachments.push(row);
        return row;
      },
    },
    documentVersion: {
      findFirst: async ({ where, orderBy }: any) => {
        const matches = state.documentVersions.filter((d) => {
          if (where.id && d.id !== where.id) return false;
          if (where.orgId && d.orgId !== where.orgId) return false;
          if (where.shipmentId && d.shipmentId !== where.shipmentId) return false;
          if (where.documentGroupId && d.documentGroupId !== where.documentGroupId) return false;
          if (where.documentType && d.documentType !== where.documentType) return false;
          if (where.isLatest !== undefined && d.isLatest !== where.isLatest) return false;
          if (where.OR && !matchesChildOr(d, where.OR)) return false;
          return true;
        });
        if (orderBy?.version === 'desc') {
          matches.sort((a, b) => b.version - a.version);
        }
        return matches[0] ?? null;
      },
      findMany: async ({ where }: any) => {
        return state.documentVersions
          .filter(
            (d) =>
              (!where.orgId || d.orgId === where.orgId) &&
              (!where.shipmentId || d.shipmentId === where.shipmentId) &&
              (where.isLatest === undefined || d.isLatest === where.isLatest),
          )
          .map((d) => ({
            ...d,
            processingJobs: state.jobs
              .filter((j) => j.documentVersionId === d.id)
              .map((j) => ({
                ...j,
                extractionResult: state.extractionResults.find((e) => e.jobId === j.id) ?? null,
              })),
            extractionResults: state.extractionResults.filter((e) => e.documentVersionId === d.id),
          }));
      },
      create: async ({ data }: any) => {
        const attachment = state.attachments.find((a) => a.id === data.attachmentId) ?? null;
        const row = { id: nextId('a4000001'), createdAt: new Date(), updatedAt: new Date(), attachment, ...data };
        state.documentVersions.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = state.documentVersions.findIndex((d) => d.id === where.id && d.orgId === where.orgId);
        if (idx === -1) throw new Error('DocumentVersion not found');
        state.documentVersions[idx] = { ...state.documentVersions[idx], ...data, updatedAt: new Date() };
        return state.documentVersions[idx];
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const d of state.documentVersions) {
          if (
            (!where.orgId || d.orgId === where.orgId) &&
            (!where.shipmentId || d.shipmentId === where.shipmentId) &&
            (!where.documentGroupId || d.documentGroupId === where.documentGroupId) &&
            (where.isLatest === undefined || d.isLatest === where.isLatest)
          ) {
            Object.assign(d, data);
            count++;
          }
        }
        return { count };
      },
    },
    documentProcessingJob: {
      findFirst: async ({ where }: any) => {
        const found = state.jobs.find((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.orgId && j.orgId !== where.orgId) return false;
          if (where.OR && !matchesChildOr(j, where.OR)) return false;
          return true;
        });
        if (!found) return null;
        return {
          ...found,
          extractionResult: state.extractionResults.find((e) => e.jobId === found.id) ?? null,
          documentVersion: state.documentVersions.find((d) => d.id === found.documentVersionId) ?? null,
        };
      },
      create: async ({ data }: any) => {
        const row = { id: nextId('a5000001'), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.jobs.push(row);
        return row;
      },
    },
    documentExtractionResult: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const e of state.extractionResults) {
          if (e.orgId === where.orgId && e.documentVersionId === where.documentVersionId) {
            Object.assign(e, data);
            count++;
          }
        }
        return { count };
      },
    },
    documentDiscrepancy: {
      findFirst: async ({ where }: any) =>
        state.discrepancies.find((d) => {
          if (where.id && d.id !== where.id) return false;
          if (where.orgId && d.orgId !== where.orgId) return false;
          if (where.OR && !matchesChildOr(d, where.OR)) return false;
          return true;
        }) ?? null,
      findMany: async ({ where }: any) =>
        state.discrepancies.filter(
          (d) => (!where.orgId || d.orgId === where.orgId) && (!where.shipmentId || d.shipmentId === where.shipmentId),
        ),
      count: async ({ where }: any) =>
        state.discrepancies.filter(
          (d) =>
            (!where.orgId || d.orgId === where.orgId) &&
            (!where.shipmentId || d.shipmentId === where.shipmentId) &&
            (!where.reviewStatus || d.reviewStatus === where.reviewStatus),
        ).length,
      update: async ({ where, data }: any) => {
        const idx = state.discrepancies.findIndex((d) => d.id === where.id && d.orgId === where.orgId);
        if (idx === -1) throw new Error('Discrepancy not found');
        state.discrepancies[idx] = { ...state.discrepancies[idx], ...data, updatedAt: new Date() };
        return state.discrepancies[idx];
      },
    },
    issue: {
      findFirst: async ({ where }: any) =>
        state.issues.find((i) => {
          if (where.id && i.id !== where.id) return false;
          if (where.orgId && i.orgId !== where.orgId) return false;
          if (where.sourceEntityType && i.sourceEntityType !== where.sourceEntityType) return false;
          if (where.sourceEntityId && i.sourceEntityId !== where.sourceEntityId) return false;
          return true;
        }) ?? null,
      findMany: async ({ where }: any) =>
        state.issues.filter((i) => {
          if (where.orgId && i.orgId !== where.orgId) return false;
          if (where.id?.in && !where.id.in.includes(i.id)) return false;
          if (where.sourceEntityType && i.sourceEntityType !== where.sourceEntityType) return false;
          if (where.sourceEntityId && i.sourceEntityId !== where.sourceEntityId) return false;
          return true;
        }),
      update: async ({ where, data }: any) => {
        const idx = state.issues.findIndex((i) => i.id === where.id && (!where.orgId || i.orgId === where.orgId));
        if (idx === -1) throw new Error('Issue not found');
        state.issues[idx] = { ...state.issues[idx], ...data, updatedAt: new Date() };
        return state.issues[idx];
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const i of state.issues) {
          if (i.id === where.id && i.orgId === where.orgId) {
            Object.assign(i, data);
            count++;
          }
        }
        return { count };
      },
    },
    notification: {
      findMany: async ({ where, take }: any) =>
        state.notifications
          .filter((n) => {
            if (where.userId && n.userId !== where.userId) return false;
            if (where.orgId && n.orgId !== where.orgId) return false;
            return true;
          })
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, take ?? 30),
    },
    auditLog: {
      create: async ({ data }: any) => {
        const row = { id: nextId('a6000001'), createdAt: new Date(), ...data };
        state.auditLogs.push(row);
        return row;
      },
    },
    shipmentEvent: {
      findMany: async ({ where }: any) =>
        state.events
          .filter((e) => {
            if (where.shipmentId && e.shipmentId !== where.shipmentId) return false;
            if (where.shipment?.orgId) {
              const ship = state.shipments.find((s) => s.id === e.shipmentId);
              if (!ship || ship.orgId !== where.shipment.orgId) return false;
            }
            return true;
          })
          .sort((a, b) => b.eventTime.getTime() - a.eventTime.getTime()),
      create: async ({ data }: any) => {
        const row = { id: nextId('a7000001'), createdAt: new Date(), ...data };
        state.events.push(row);
        return row;
      },
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(prisma),
  };

  return prisma as PrismaClient;
}

async function buildTestApp(state: MockState): Promise<FastifyInstance> {
  const prisma = createMockPrisma(state);

  container.bind(TOKENS.IBinaryStorageProvider).toFactory(() => ({
    store: jest.fn().mockResolvedValue(undefined),
    retrieve: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4')),
    delete: jest.fn().mockResolvedValue(undefined),
    exists: jest.fn().mockResolvedValue(true),
  }));
  container.bind(TOKENS.IQueueAdapter).toFactory(() => ({
    start: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn().mockResolvedValue(undefined),
    publish: jest.fn().mockResolvedValue('msg-1'),
    subscribe: jest.fn().mockResolvedValue(undefined),
  }));

  const server = Fastify();
  server.decorate('prisma', prisma);
  await server.register(multipart);

  // Inject caller org & user from test headers (simulating verified JWT + orgScope middleware)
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

  await server.register(oneshipDocumentRoutes);
  await server.register(oneshipCollaborationRoutes);
  await server.ready();
  return server;
}

describe('OneShip Multi-Org Authorization & Collaboration Security', () => {
  describe('assertShipmentAccess permission matrix', () => {
    const ALL_ACTIONS: ShipmentAccessAction[] = [
      'read',
      'upload_document',
      'verify_document',
      'resolve_discrepancy',
      'invite_partner',
      'compare',
    ];

    it('allows OWNER org to perform all actions', async () => {
      const state = createInitialState();
      const prisma = createMockPrisma(state);

      for (const action of ALL_ACTIONS) {
        const res = await assertShipmentAccess(prisma, {
          shipmentId: SHIPMENT_ID,
          callerOrgId: ORG_OWNER,
          action,
        });
        expect(res.isOwner).toBe(true);
        expect(res.accessRole).toBe('OWNER');
        expect(res.ownerOrgId).toBe(ORG_OWNER);
      }
    });

    it('denies INVITED (unaccepted), REVOKED, and non-participant orgs on all actions', async () => {
      const state = createInitialState();
      state.partners.push(
        { id: 'p-1', orgId: ORG_OWNER, shipmentId: SHIPMENT_ID, partnerOrgId: ORG_FORWARDER, partnerRole: 'FREIGHT_FORWARDER', status: 'INVITED' },
        { id: 'p-2', orgId: ORG_OWNER, shipmentId: SHIPMENT_ID, partnerOrgId: ORG_BROKER, partnerRole: 'CUSTOMS_BROKER', status: 'REVOKED' },
      );
      const prisma = createMockPrisma(state);

      for (const callerOrgId of [ORG_FORWARDER, ORG_BROKER, ORG_OUTSIDER]) {
        await expect(
          assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId, action: 'read' }),
        ).rejects.toBeInstanceOf(ShipmentAccessError);
      }
    });

    it('enforces exact role permissions for ACCEPTED partners', async () => {
      const state = createInitialState();
      state.partners.push(
        { id: 'p-fwd', orgId: ORG_OWNER, shipmentId: SHIPMENT_ID, partnerOrgId: ORG_FORWARDER, partnerRole: 'FREIGHT_FORWARDER', status: 'ACCEPTED' },
        { id: 'p-brk', orgId: ORG_OWNER, shipmentId: SHIPMENT_ID, partnerOrgId: ORG_BROKER, partnerRole: 'CUSTOMS_BROKER', status: 'ACCEPTED' },
        { id: 'p-trn', orgId: ORG_OWNER, shipmentId: SHIPMENT_ID, partnerOrgId: ORG_TRANSPORTER, partnerRole: 'TRANSPORTER', status: 'ACCEPTED' },
        { id: 'p-vwr', orgId: ORG_OWNER, shipmentId: SHIPMENT_ID, partnerOrgId: ORG_VIEWER, partnerRole: 'VIEWER', status: 'ACCEPTED' },
      );
      const prisma = createMockPrisma(state);

      // Forwarder & Broker: all except invite_partner
      for (const orgId of [ORG_FORWARDER, ORG_BROKER]) {
        for (const allowed of ['read', 'upload_document', 'verify_document', 'resolve_discrepancy', 'compare'] as ShipmentAccessAction[]) {
          const res = await assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId: orgId, action: allowed });
          expect(res.isOwner).toBe(false);
          expect(res.ownerOrgId).toBe(ORG_OWNER);
        }
        await expect(
          assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId: orgId, action: 'invite_partner' }),
        ).rejects.toMatchObject({ statusCode: 403 });
      }

      // Transporter: read & upload_document only
      for (const allowed of ['read', 'upload_document'] as ShipmentAccessAction[]) {
        const res = await assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId: ORG_TRANSPORTER, action: allowed });
        expect(res.accessRole).toBe('TRANSPORTER');
      }
      for (const denied of ['verify_document', 'resolve_discrepancy', 'invite_partner', 'compare'] as ShipmentAccessAction[]) {
        await expect(
          assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId: ORG_TRANSPORTER, action: denied }),
        ).rejects.toMatchObject({ statusCode: 403 });
      }

      // Viewer: read only
      const viewerRes = await assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId: ORG_VIEWER, action: 'read' });
      expect(viewerRes.accessRole).toBe('VIEWER');
      for (const denied of ['upload_document', 'verify_document', 'resolve_discrepancy', 'invite_partner', 'compare'] as ShipmentAccessAction[]) {
        await expect(
          assertShipmentAccess(prisma, { shipmentId: SHIPMENT_ID, callerOrgId: ORG_VIEWER, action: denied }),
        ).rejects.toMatchObject({ statusCode: 403 });
      }
    });
  });

  describe('HTTP Route Multi-Org Isolation & Workflows', () => {
    let server: FastifyInstance;
    let state: MockState;

    beforeEach(async () => {
      state = createInitialState();
      server = await buildTestApp(state);
    });

    afterEach(async () => {
      await server.close();
    });

    it('blocks uninvited outsider org from reading Org A shipments, documents, jobs, discrepancies, tasks, and timeline', async () => {
      const headers = { 'x-test-org-id': ORG_OUTSIDER };

      const listRes = await server.inject({ method: 'GET', url: '/api/v1/oneship/shipments', headers });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().data).toHaveLength(0);

      for (const url of [
        `/api/v1/oneship/shipments/${SHIPMENT_ID}`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        `/api/v1/oneship/jobs/${JOB_ID}`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/discrepancies`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/tasks`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/timeline`,
      ]) {
        const res = await server.inject({ method: 'GET', url, headers });
        expect([403, 404]).toContain(res.statusCode);
      }

      // Outsider cannot verify doc or resolve discrepancy
      const verifyRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/verify`,
        headers,
        payload: { status: 'APPROVED' },
      });
      expect([403, 404]).toContain(verifyRes.statusCode);

      const patchRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
        headers,
        payload: { reviewStatus: 'CORRECTED' },
      });
      expect([403, 404]).toContain(patchRes.statusCode);
    });

    it('blocks INVITED-but-not-accepted org until they accept, and rejects a third org trying to accept their invite (403)', async () => {
      // 1. Owner invites Forwarder
      const inviteRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/partners`,
        headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
        payload: {
          partnerOrgId: ORG_FORWARDER,
          partnerRole: 'FREIGHT_FORWARDER',
          invitedEmail: 'forwarder@oneship.demo',
        },
      });
      expect(inviteRes.statusCode).toBe(201);
      const partnerId = inviteRes.json().data.id;

      // 2. While INVITED, Forwarder CANNOT read shipment, docs, jobs, or discrepancies
      for (const url of [
        `/api/v1/oneship/shipments/${SHIPMENT_ID}`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        `/api/v1/oneship/jobs/${JOB_ID}`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/discrepancies`,
      ]) {
        const res = await server.inject({
          method: 'GET',
          url,
          headers: { 'x-test-org-id': ORG_FORWARDER },
        });
        expect([403, 404]).toContain(res.statusCode);
      }

      // 3. Forwarder sees the pending invitation in GET /invitations
      const invListRes = await server.inject({
        method: 'GET',
        url: '/api/v1/oneship/invitations',
        headers: { 'x-test-org-id': ORG_FORWARDER },
      });
      expect(invListRes.statusCode).toBe(200);
      expect(invListRes.json().data).toHaveLength(1);
      expect(invListRes.json().data[0].id).toBe(partnerId);

      // 4. Third org (ORG_OUTSIDER) tries to accept Forwarder's invitation -> 403!
      const hijackRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/partners/${partnerId}/accept`,
        headers: { 'x-test-org-id': ORG_OUTSIDER },
      });
      expect(hijackRes.statusCode).toBe(403);

      // 5. Forwarder accepts the invitation -> 200
      const acceptRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/partners/${partnerId}/accept`,
        headers: { 'x-test-org-id': ORG_FORWARDER, 'x-test-user-id': 'user-fwd' },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json().data.status).toBe('ACCEPTED');

      // 6. Now Forwarder CAN read shipment, documents, job, discrepancies, timeline
      for (const url of [
        `/api/v1/oneship/shipments/${SHIPMENT_ID}`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        `/api/v1/oneship/jobs/${JOB_ID}`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/discrepancies`,
        `/api/v1/oneship/shipments/${SHIPMENT_ID}/timeline`,
      ]) {
        const res = await server.inject({
          method: 'GET',
          url,
          headers: { 'x-test-org-id': ORG_FORWARDER },
        });
        expect(res.statusCode).toBe(200);
      }

      // 7. Forwarder CANNOT invite another partner -> 403
      const fwdInviteRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/partners`,
        headers: { 'x-test-org-id': ORG_FORWARDER },
        payload: { partnerOrgId: ORG_BROKER, partnerRole: 'CUSTOMS_BROKER' },
      });
      expect(fwdInviteRes.statusCode).toBe(403);

      // 8. Forwarder CAN resolve discrepancy & linked Issue is marked resolved
      const resolveRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
        headers: { 'x-test-org-id': ORG_FORWARDER, 'x-test-user-id': 'user-fwd' },
        payload: { reviewStatus: 'CORRECTED', resolutionNotes: 'Updated packing list weight to 12500 kg' },
      });
      expect(resolveRes.statusCode).toBe(200);
      expect(resolveRes.json().data.reviewStatus).toBe('CORRECTED');
      expect(state.issues[0].status).toBe('resolved');
      expect(state.events.some((e) => e.eventType === 'oneship.discrepancy_resolved')).toBe(true);
    });

    it('allows ACCEPTED TRANSPORTER to read & upload, but blocks verify_document and resolve_discrepancy (403)', async () => {
      state.partners.push({
        id: PARTNER_INVITE_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_TRANSPORTER,
        partnerRole: 'TRANSPORTER',
        status: 'ACCEPTED',
      });

      const headers = { 'x-test-org-id': ORG_TRANSPORTER, 'x-test-user-id': 'user-trn' };

      // Can read shipment & documents
      const shipRes = await server.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}`, headers });
      expect(shipRes.statusCode).toBe(200);

      const docsRes = await server.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        headers,
      });
      expect(docsRes.statusCode).toBe(200);

      // Can attach external reference (uses upload_document permission)
      const extRefRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/external-references`,
        headers,
        payload: { refType: 'CARRIER_PRO', refValue: 'PRO-9988', source: 'transporter_system' },
      });
      expect(extRefRes.statusCode).toBe(201);

      // CANNOT verify document -> 403
      const verifyRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/verify`,
        headers,
        payload: { status: 'APPROVED' },
      });
      expect(verifyRes.statusCode).toBe(403);

      // CANNOT resolve discrepancy -> 403
      const resolveRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
        headers,
        payload: { reviewStatus: 'CORRECTED' },
      });
      expect(resolveRes.statusCode).toBe(403);
    });

    it('allows OWNER to verify documents, updating DocumentVersion, DocumentExtractionResult, AuditLog, and ShipmentEvent', async () => {
      const verifyRes = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/verify`,
        headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
        payload: { status: 'APPROVED', notes: 'All commercial invoice fields confirmed' },
      });
      expect(verifyRes.statusCode).toBe(200);
      expect(verifyRes.json().data.approvalStatus).toBe('APPROVED');
      expect(state.extractionResults[0].verificationStatus).toBe('VERIFIED');
      expect(state.auditLogs.some((a) => a.action === 'oneship.document_verified')).toBe(true);
      expect(state.events.some((e) => e.eventType === 'oneship.document_verified')).toBe(true);
    });

    it('auto-increments DocumentVersion in the same documentGroupId on re-upload of same documentType while preserving all prior versions', async () => {
      const buildMultipart = (fileName: string, docType: string, content: string) => {
        const boundary = '----OneShipBoundary123';
        const body = [
          `--${boundary}`,
          'Content-Disposition: form-data; name="documentType"',
          '',
          docType,
          `--${boundary}`,
          `Content-Disposition: form-data; name="file"; filename="${fileName}"`,
          'Content-Type: text/plain',
          '',
          content,
          `--${boundary}--`,
          '',
        ].join('\r\n');
        return {
          payload: body,
          contentType: `multipart/form-data; boundary=${boundary}`,
        };
      };

      const v1Form = buildMultipart('packing-list-v1.txt', 'PACKING_LIST', 'Packing List Qty: 120 units');
      const res1 = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        headers: {
          'x-test-org-id': ORG_OWNER,
          'x-test-user-id': 'user-owner',
          'content-type': v1Form.contentType,
        },
        payload: v1Form.payload,
      });
      expect(res1.statusCode).toBe(201);
      const v1 = res1.json().data.documentVersion;
      const job1 = res1.json().data.job;
      expect(v1.version).toBe(1);
      expect(v1.isLatest).toBe(true);
      expect(v1.approvalStatus).toBe('UNVERIFIED');

      // Upload corrected PACKING_LIST WITHOUT documentGroupId -> auto-reuses v1's documentGroupId
      const v2Form = buildMultipart('packing-list-v2.txt', 'PACKING_LIST', 'Packing List Qty: 100 units');
      const res2 = await server.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/documents`,
        headers: {
          'x-test-org-id': ORG_OWNER,
          'x-test-user-id': 'user-owner',
          'content-type': v2Form.contentType,
        },
        payload: v2Form.payload,
      });
      expect(res2.statusCode).toBe(201);
      const v2 = res2.json().data.documentVersion;
      const job2 = res2.json().data.job;

      expect(v2.documentGroupId).toBe(v1.documentGroupId);
      expect(v2.version).toBe(2);
      expect(v2.isLatest).toBe(true);
      expect(v2.approvalStatus).toBe('UNVERIFIED');
      expect(job2.idempotencyKey).not.toBe(job1.idempotencyKey);

      // Verify v1 is preserved and marked isLatest: false
      const plVersions = state.documentVersions.filter((d) => d.documentType === 'PACKING_LIST');
      expect(plVersions).toHaveLength(2);
      const storedV1 = plVersions.find((d) => d.id === v1.id);
      expect(storedV1?.isLatest).toBe(false);
      expect(storedV1?.version).toBe(1);
      expect(state.attachments).toHaveLength(2);
    });

    it('requires non-empty resolutionNotes (>= 3 chars) on PATCH /discrepancies/:id for ACKNOWLEDGED and DISMISSED, and never auto-approves documents', async () => {
      const headers = { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' };

      // Missing / blank / too-short reason -> 400
      for (const reviewStatus of ['ACKNOWLEDGED', 'DISMISSED'] as const) {
        for (const payload of [
          { reviewStatus },
          { reviewStatus, resolutionNotes: '   ' },
          { reviewStatus, resolutionNotes: 'ok' },
        ]) {
          const badRes = await server.inject({
            method: 'PATCH',
            url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
            headers,
            payload,
          });
          expect(badRes.statusCode).toBe(400);
          expect(badRes.json().error).toContain('resolutionNotes');
        }
      }

      // Cross-org outsider still receives 404/403 even with missing resolutionNotes
      const outsiderRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
        headers: { 'x-test-org-id': ORG_OUTSIDER },
        payload: { reviewStatus: 'DISMISSED' },
      });
      expect([403, 404]).toContain(outsiderRes.statusCode);

      // ACKNOWLEDGED with valid reason -> 200, persists notes, keeps Issue open, does NOT auto-approve docs
      const ackRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
        headers,
        payload: { reviewStatus: 'ACKNOWLEDGED', resolutionNotes: 'Supplier confirmed corrected packing list is incoming' },
      });
      expect(ackRes.statusCode).toBe(200);
      expect(ackRes.json().data.reviewStatus).toBe('ACKNOWLEDGED');
      expect(state.issues[0].status).toBe('open');
      expect(state.issues[0].resolution).toBe('Supplier confirmed corrected packing list is incoming');
      expect(state.documentVersions[0].approvalStatus).toBe('UNVERIFIED');
      expect(state.extractionResults[0].verificationStatus).toBe('UNVERIFIED');

      // DISMISSED with valid reason -> 200, resolves Issue with notes, writes AuditLog & ShipmentEvent, does NOT auto-approve docs
      const dismissRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/discrepancies/${DISCREPANCY_ID}`,
        headers,
        payload: { reviewStatus: 'DISMISSED', resolutionNotes: 'Weight variance accepted per customs broker tolerance' },
      });
      expect(dismissRes.statusCode).toBe(200);
      expect(dismissRes.json().data.reviewStatus).toBe('DISMISSED');
      expect(state.issues[0].status).toBe('resolved');
      expect(state.issues[0].resolution).toBe('Weight variance accepted per customs broker tolerance');
      expect(state.documentVersions[0].approvalStatus).toBe('UNVERIFIED');
      expect(state.extractionResults[0].verificationStatus).toBe('UNVERIFIED');

      const latestAudit = state.auditLogs[state.auditLogs.length - 1];
      expect(latestAudit.changes).toMatchObject({
        reviewStatus: 'DISMISSED',
        resolutionNotes: 'Weight variance accepted per customs broker tolerance',
      });
      const latestEvent = state.events[state.events.length - 1];
      expect(latestEvent.rawPayload).toMatchObject({
        discrepancyId: DISCREPANCY_ID,
        reviewStatus: 'DISMISSED',
        resolutionNotes: 'Weight variance accepted per customs broker tolerance',
      });
    });

    it('GET /documents/:docVersionId/download enforces shipment access, sanitizes headers, logs AuditLog, and returns 404 to outsider', async () => {
      state.partners.push({
        id: PARTNER_INVITE_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_VIEWER,
        partnerRole: 'VIEWER',
        status: 'ACCEPTED',
      });

      // Owner download succeeds with sanitized filename and security headers
      const ownerRes = await server.inject({
        method: 'GET',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/download`,
        headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
      });
      expect(ownerRes.statusCode).toBe(200);
      expect(ownerRes.headers['content-type']).toBe('application/pdf');
      expect(ownerRes.headers['content-disposition']).toBe('attachment; filename="secret_invoice.pdf"');
      expect(ownerRes.headers['x-content-type-options']).toBe('nosniff');
      expect(ownerRes.headers['cache-control']).toBe('private, no-store');
      expect(ownerRes.rawPayload.toString('utf8')).toBe('%PDF-1.4');

      const downloadAudit = state.auditLogs.find((a) => a.action === 'document.downloaded');
      expect(downloadAudit).toMatchObject({
        orgId: ORG_OWNER,
        entityType: 'document_version',
        entityId: DOC_VERSION_ID,
        action: 'document.downloaded',
        userId: 'user-owner',
      });

      // Accepted partner (even VIEWER) can download
      const viewerRes = await server.inject({
        method: 'GET',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/download`,
        headers: { 'x-test-org-id': ORG_VIEWER, 'x-test-user-id': 'user-viewer' },
      });
      expect(viewerRes.statusCode).toBe(200);

      // Outsider fails closed with 404
      const outsiderRes = await server.inject({
        method: 'GET',
        url: `/api/v1/oneship/documents/${DOC_VERSION_ID}/download`,
        headers: { 'x-test-org-id': ORG_OUTSIDER, 'x-test-user-id': 'user-outsider' },
      });
      expect(outsiderRes.statusCode).toBe(404);
    });

    it('DELETE /shipments/:shipmentId/partners/:partnerId is owner-only and immediately revokes partner access', async () => {
      state.partners.push({
        id: PARTNER_INVITE_ID,
        orgId: ORG_OWNER,
        shipmentId: SHIPMENT_ID,
        partnerOrgId: ORG_FORWARDER,
        partnerRole: 'FREIGHT_FORWARDER',
        status: 'ACCEPTED',
      });

      // Partner cannot revoke itself or others (403)
      const partnerAttempt = await server.inject({
        method: 'DELETE',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/partners/${PARTNER_INVITE_ID}`,
        headers: { 'x-test-org-id': ORG_FORWARDER },
      });
      expect(partnerAttempt.statusCode).toBe(403);

      // Partner can read shipment before revoke
      const beforeRevoke = await server.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}`,
        headers: { 'x-test-org-id': ORG_FORWARDER },
      });
      expect(beforeRevoke.statusCode).toBe(200);

      // Owner revokes partner
      const revokeRes = await server.inject({
        method: 'DELETE',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/partners/${PARTNER_INVITE_ID}`,
        headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
      });
      expect(revokeRes.statusCode).toBe(200);
      expect(revokeRes.json().data.status).toBe('REVOKED');

      expect(state.auditLogs.find((a) => a.action === 'partner.revoked')).toBeDefined();
      expect(state.events.find((e) => e.eventType === 'oneship.partner_revoked')).toBeDefined();

      // Partner is immediately blocked (404) on subsequent shipment read
      const afterRevoke = await server.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}`,
        headers: { 'x-test-org-id': ORG_FORWARDER },
      });
      expect(afterRevoke.statusCode).toBe(404);
    });

    it('PATCH /tasks/:taskId enforces resolve_discrepancy RBAC, updates Issue, and writes AuditLog & ShipmentEvent', async () => {
      state.partners.push(
        {
          id: 'p-fwd',
          orgId: ORG_OWNER,
          shipmentId: SHIPMENT_ID,
          partnerOrgId: ORG_FORWARDER,
          partnerRole: 'FREIGHT_FORWARDER',
          status: 'ACCEPTED',
        },
        {
          id: 'p-viewer',
          orgId: ORG_OWNER,
          shipmentId: SHIPMENT_ID,
          partnerOrgId: ORG_VIEWER,
          partnerRole: 'VIEWER',
          status: 'ACCEPTED',
        },
      );

      // Outsider -> 404
      const outsiderRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/tasks/${ISSUE_ID}`,
        headers: { 'x-test-org-id': ORG_OUTSIDER },
        payload: { status: 'resolved' },
      });
      expect(outsiderRes.statusCode).toBe(404);

      // Viewer -> 403
      const viewerRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/tasks/${ISSUE_ID}`,
        headers: { 'x-test-org-id': ORG_VIEWER },
        payload: { status: 'in_progress' },
      });
      expect(viewerRes.statusCode).toBe(403);

      // Accepted Freight Forwarder -> 200, resolves task & populates resolvedAt/resolvedBy
      const fwdRes = await server.inject({
        method: 'PATCH',
        url: `/api/v1/oneship/tasks/${ISSUE_ID}`,
        headers: { 'x-test-org-id': ORG_FORWARDER, 'x-test-user-id': 'user-fwd' },
        payload: {
          status: 'resolved',
          assigneeName: 'Demo Freight Forwarder',
          resolution: 'Scale ticket verified and packing list re-issued',
        },
      });
      expect(fwdRes.statusCode).toBe(200);
      const updatedTask = fwdRes.json().data;
      expect(updatedTask.status).toBe('resolved');
      expect(updatedTask.assigneeName).toBe('Demo Freight Forwarder');
      expect(updatedTask.resolution).toBe('Scale ticket verified and packing list re-issued');
      expect(updatedTask.resolvedBy).toBe('user-fwd');
      expect(updatedTask.resolvedAt).toBeTruthy();

      expect(state.auditLogs.find((a) => a.action === 'task.updated')).toBeDefined();
      expect(state.events.find((e) => e.eventType === 'oneship.task_updated')).toBeDefined();
    });

    it('GET /notifications returns only notifications scoped to caller userId and orgId', async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/api/v1/oneship/notifications',
        headers: { 'x-test-org-id': ORG_OWNER, 'x-test-user-id': 'user-owner' },
      });
      expect(res.statusCode).toBe(200);
      const notifications = res.json().data;
      expect(notifications).toHaveLength(1);
      expect(notifications[0].id).toBe('notif-owner-1');
    });
  });
});
