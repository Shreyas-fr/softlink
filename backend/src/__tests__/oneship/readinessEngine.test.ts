import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  assessShipmentReadiness,
  type AssessShipmentReadinessInput,
} from '../../services/docIntelligence/ReadinessEngine';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';

const ORG_OWNER = '11111111-1111-4111-8111-111111111111';
const ORG_PARTNER = '22222222-2222-4222-8222-222222222222';
const ORG_OUTSIDER = '66666666-6666-4666-8666-666666666666';
const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('ReadinessEngine (pure unit tests)', () => {
  it('returns BLOCKED when mandatory documents are missing', () => {
    const input: AssessShipmentReadinessInput = {
      documents: [
        {
          id: 'doc-inv',
          documentType: 'COMMERCIAL_INVOICE',
          version: 1,
          isLatest: true,
          approvalStatus: 'APPROVED',
          fileName: 'invoice.pdf',
          extractionCompleted: true,
          verificationStatus: 'VERIFIED',
        },
      ],
      discrepancies: [],
      tasks: [],
    };

    const result = assessShipmentReadiness(input);

    expect(result.overallStatus).toBe('BLOCKED');
    expect(result.fullyVerified).toBe(false);
    expect(result.missingMandatoryDocuments).toEqual(['PACKING_LIST']);
    expect(result.readinessScore).toBe(80);
    expect(result.checks.find((c) => c.code === 'MANDATORY_DOCUMENTS')?.passed).toBe(false);
  });

  it('returns BLOCKED when HIGH or CRITICAL open discrepancy exists', () => {
    const input: AssessShipmentReadinessInput = {
      documents: [
        {
          id: 'doc-inv',
          documentType: 'COMMERCIAL_INVOICE',
          version: 1,
          isLatest: true,
          approvalStatus: 'APPROVED',
          fileName: 'invoice.pdf',
          extractionCompleted: true,
          verificationStatus: 'VERIFIED',
        },
        {
          id: 'doc-pl',
          documentType: 'PACKING_LIST',
          version: 1,
          isLatest: true,
          approvalStatus: 'APPROVED',
          fileName: 'packing-list.pdf',
          extractionCompleted: true,
          verificationStatus: 'VERIFIED',
        },
      ],
      discrepancies: [
        {
          id: 'disc-1',
          fieldName: 'quantity',
          discrepancyType: 'MISMATCH',
          severity: 'HIGH',
          reviewStatus: 'OPEN',
          explanation: 'Invoice 100 vs Packing List 90',
        },
      ],
      tasks: [],
    };

    const result = assessShipmentReadiness(input);

    expect(result.overallStatus).toBe('BLOCKED');
    expect(result.fullyVerified).toBe(false);
    expect(result.openDiscrepancies).toHaveLength(1);
    expect(result.readinessScore).toBe(80);
    expect(result.checks.find((c) => c.code === 'NO_OPEN_DISCREPANCIES')?.passed).toBe(false);
  });

  it('returns ACTION_REQUIRED when mandatory docs exist and no HIGH/CRITICAL discrepancies, but docs are unverified or tasks remain open', () => {
    const input: AssessShipmentReadinessInput = {
      documents: [
        {
          id: 'doc-inv',
          documentType: 'COMMERCIAL_INVOICE',
          version: 1,
          isLatest: true,
          approvalStatus: 'UNVERIFIED',
          fileName: 'invoice.pdf',
          extractionCompleted: true,
          verificationStatus: 'UNVERIFIED',
        },
        {
          id: 'doc-pl',
          documentType: 'PACKING_LIST',
          version: 1,
          isLatest: true,
          approvalStatus: 'APPROVED',
          fileName: 'packing-list.pdf',
          extractionCompleted: true,
          verificationStatus: 'VERIFIED',
        },
      ],
      discrepancies: [
        {
          id: 'disc-med',
          fieldName: 'unit',
          discrepancyType: 'MISMATCH',
          severity: 'MEDIUM',
          reviewStatus: 'OPEN',
          explanation: 'units vs cartons',
        },
      ],
      tasks: [
        {
          id: 'task-1',
          title: 'Confirm unit of measure',
          status: 'open',
          priority: 'medium',
          assigneeName: 'Demo Exporter',
        },
      ],
    };

    const result = assessShipmentReadiness(input);

    expect(result.overallStatus).toBe('ACTION_REQUIRED');
    expect(result.fullyVerified).toBe(false);
    expect(result.missingMandatoryDocuments).toEqual([]);
    expect(result.unverifiedDocuments).toHaveLength(1);
    expect(result.pendingApprovals).toHaveLength(1);
    expect(result.openDiscrepancies).toHaveLength(1);
    expect(result.outstandingTasks).toHaveLength(1);
    expect(result.verificationProgress).toEqual({
      verifiedCount: 1,
      totalCount: 2,
      percentage: 50,
    });
    expect(result.readinessScore).toBe(40);
  });

  it('returns READY and fullyVerified=true only when all 5 checks pass', () => {
    const input: AssessShipmentReadinessInput = {
      documents: [
        {
          id: 'doc-inv-v1',
          documentType: 'COMMERCIAL_INVOICE',
          version: 1,
          isLatest: false,
          approvalStatus: 'REJECTED',
          fileName: 'invoice-v1.pdf',
          extractionCompleted: true,
          verificationStatus: 'UNVERIFIED',
        },
        {
          id: 'doc-inv-v2',
          documentType: 'COMMERCIAL_INVOICE',
          version: 2,
          isLatest: true,
          approvalStatus: 'APPROVED',
          fileName: 'invoice-v2.pdf',
          extractionCompleted: true,
          verificationStatus: 'VERIFIED',
        },
        {
          id: 'doc-pl-v1',
          documentType: 'PACKING_LIST',
          version: 1,
          isLatest: true,
          approvalStatus: 'APPROVED',
          fileName: 'packing-list.pdf',
          extractionCompleted: true,
          verificationStatus: 'VERIFIED',
        },
      ],
      discrepancies: [
        {
          id: 'disc-old',
          fieldName: 'quantity',
          discrepancyType: 'MISMATCH',
          severity: 'HIGH',
          reviewStatus: 'CORRECTED',
        },
      ],
      tasks: [
        {
          id: 'task-1',
          title: 'Fix quantity',
          status: 'resolved',
          priority: 'high',
        },
      ],
    };

    const result = assessShipmentReadiness(input);

    expect(result.overallStatus).toBe('READY');
    expect(result.fullyVerified).toBe(true);
    expect(result.readinessScore).toBe(100);
    expect(result.missingMandatoryDocuments).toEqual([]);
    expect(result.unverifiedDocuments).toEqual([]);
    expect(result.pendingApprovals).toEqual([]);
    expect(result.openDiscrepancies).toEqual([]);
    expect(result.outstandingTasks).toEqual([]);
    expect(result.verificationProgress).toEqual({
      verifiedCount: 2,
      totalCount: 2,
      percentage: 100,
    });
    expect(result.checks.every((c) => c.passed)).toBe(true);
  });
});

describe('GET /api/v1/oneship/shipments/:shipmentId/readiness', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    const mockPrisma = {
      shipment: {
        findFirst: jest.fn(async ({ where }: any) => {
          const callerOrgId = where?.OR?.[0]?.orgId;
          if (where?.id !== SHIPMENT_ID) return null;
          if (callerOrgId === ORG_OWNER) {
            return { id: SHIPMENT_ID, orgId: ORG_OWNER, partners: [] };
          }
          if (callerOrgId === ORG_PARTNER) {
            return {
              id: SHIPMENT_ID,
              orgId: ORG_OWNER,
              partners: [
                {
                  id: 'partner-1',
                  orgId: ORG_OWNER,
                  shipmentId: SHIPMENT_ID,
                  partnerOrgId: ORG_PARTNER,
                  partnerRole: 'VIEWER',
                  status: 'ACCEPTED',
                },
              ],
            };
          }
          return null;
        }),
      },
      documentVersion: {
        findMany: jest.fn(async () => [
          {
            id: 'doc-1',
            documentType: 'COMMERCIAL_INVOICE',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            attachment: { fileName: 'invoice.pdf' },
            processingJobs: [{ status: 'COMPLETED' }],
            extractionResults: [{ id: 'ext-1', verificationStatus: 'VERIFIED' }],
          },
          {
            id: 'doc-2',
            documentType: 'PACKING_LIST',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            attachment: { fileName: 'packing.pdf' },
            processingJobs: [{ status: 'COMPLETED' }],
            extractionResults: [{ id: 'ext-2', verificationStatus: 'VERIFIED' }],
          },
        ]),
      },
      documentDiscrepancy: {
        findMany: jest.fn(async () => []),
      },
      issue: {
        findMany: jest.fn(async () => []),
      },
    } as unknown as PrismaClient;

    app = Fastify({ logger: false });
    app.decorate('prisma', mockPrisma);
    app.addHook('preHandler', async (req) => {
      req.orgId = (req.headers['x-test-org-id'] as string) ?? ORG_OWNER;
      req.user = { sub: 'user-1', email: 'user@demo.test', roles: ['admin'], permissions: ['*'] };
    });
    await app.register(oneshipCollaborationRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 200 with READY assessment for owner and accepted partner', async () => {
    const ownerRes = await app.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/readiness`,
      headers: { 'x-test-org-id': ORG_OWNER },
    });
    expect(ownerRes.statusCode).toBe(200);
    const body = ownerRes.json();
    expect(body.error).toBeNull();
    expect(body.data.overallStatus).toBe('READY');
    expect(body.data.fullyVerified).toBe(true);
    expect(body.data.readinessScore).toBe(100);

    const partnerRes = await app.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/readiness`,
      headers: { 'x-test-org-id': ORG_PARTNER },
    });
    expect(partnerRes.statusCode).toBe(200);
    expect(partnerRes.json().data.overallStatus).toBe('READY');
  });

  it('returns 404 for an outsider organization', async () => {
    const outsiderRes = await app.inject({
      method: 'GET',
      url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/readiness`,
      headers: { 'x-test-org-id': ORG_OUTSIDER },
    });
    expect(outsiderRes.statusCode).toBe(404);
    expect(outsiderRes.json().data).toBeNull();
  });
});
