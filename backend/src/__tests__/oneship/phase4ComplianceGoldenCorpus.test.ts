import Fastify from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  evaluatePhase4Compliance,
  EVALUATOR_VERSION,
  PHASE4_COMPLIANCE_DISCLAIMER,
  type ComplianceDocumentEvidenceInput,
} from '../../services/docIntelligence/compliance/ComplianceEvaluator';
import {
  HS_REFERENCE_DISCLAIMER,
  REFERENCE_DATA_MANIFEST,
} from '../../services/docIntelligence/compliance/referenceData';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';

const OWNER_ORG_ID = '11111111-1111-4111-8111-111111111111';
const BROKER_ORG_ID = '22222222-2222-4222-8222-222222222222';
const TRANSPORTER_ORG_ID = '33333333-3333-4333-8333-333333333333';
const OUTSIDER_ORG_ID = '44444444-4444-4444-8444-444444444444';
const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_ID = '99999999-9999-4999-8999-999999999991';

function verifiedCoreDocs(extra: ComplianceDocumentEvidenceInput[] = []): ComplianceDocumentEvidenceInput[] {
  return [
    {
      id: 'doc-ci-v1',
      documentType: 'COMMERCIAL_INVOICE',
      version: 1,
      isLatest: true,
      approvalStatus: 'APPROVED',
      verificationStatus: 'VERIFIED',
      fileName: 'commercial_invoice.pdf',
      sha256: 'a'.repeat(64),
      sourcePage: 1,
      extractedFields: {
        hsCode: '8471.30',
        currency: 'USD',
        grossWeight: 1200,
        netWeight: 1050,
        incoterms: 'FOB',
      },
    },
    {
      id: 'doc-pl-v1',
      documentType: 'PACKING_LIST',
      version: 1,
      isLatest: true,
      approvalStatus: 'APPROVED',
      verificationStatus: 'VERIFIED',
      fileName: 'packing_list.pdf',
      sha256: 'b'.repeat(64),
      sourcePage: 1,
      extractedFields: {
        grossWeight: 1200,
        netWeight: 1050,
      },
    },
    {
      id: 'doc-bl-v1',
      documentType: 'BILL_OF_LADING',
      version: 1,
      isLatest: true,
      approvalStatus: 'APPROVED',
      verificationStatus: 'VERIFIED',
      fileName: 'bill_of_lading.pdf',
      sha256: 'c'.repeat(64),
      sourcePage: 1,
      extractedFields: {
        grossWeight: 1200,
      },
    },
    ...extra,
  ];
}

describe('OneShip Phase 4 — Trade Compliance Golden Test Corpus & Governance', () => {
  describe('Reference Data Governance', () => {
    it('provides version, source attribution, license, retrieval date and SHA-256 checksum for all datasets', () => {
      const ids = REFERENCE_DATA_MANIFEST.map((d) => d.id);
      expect(ids).toEqual(
        expect.arrayContaining([
          'iso-3166-1-corridor-map',
          'iso-4217-currencies',
          'icc-incoterms-2020',
          'wco-hs-2022-chapters',
        ]),
      );

      for (const ds of REFERENCE_DATA_MANIFEST) {
        expect(ds.version).toMatch(/^\d{4}\.\d+\.\d+$/);
        expect(ds.sourceAttribution.length).toBeGreaterThan(10);
        expect(ds.license.length).toBeGreaterThan(5);
        expect(Date.parse(ds.retrievedAt)).not.toBeNaN();
        expect(ds.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(ds.entryCount).toBeGreaterThan(0);
      }

      const hsDs = REFERENCE_DATA_MANIFEST.find((d) => d.id === 'wco-hs-2022-chapters');
      expect(hsDs?.disclaimer).toBe(HS_REFERENCE_DISCLAIMER);
      expect(hsDs?.disclaimer).toContain('does NOT validate the legal correctness');
    });
  });

  describe('Golden Corridor Corpus (6 Corridors)', () => {
    const asOf2026 = new Date('2026-06-15T00:00:00Z');

    it('IN -> EU (IN->DE): PASS when all mandatory, CoO & ICS2 ENS docs are verified', () => {
      const result = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'India',
        destinationCountry: 'Germany',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs([
          {
            id: 'doc-coo',
            documentType: 'CERTIFICATE_OF_ORIGIN',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'rex_coo.pdf',
            sha256: 'd'.repeat(64),
          },
          {
            id: 'doc-ics2',
            documentType: 'ICS2_ENS',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'eu_ics2_ens.pdf',
            sha256: 'e'.repeat(64),
          },
        ]),
      });

      expect(result.corridor).toBe('IN->DE');
      expect(result.rulePackId).toBe('IN_EU_EXPORT');
      expect(result.rulePackVersion).toBe('2026.1.0');
      expect(result.evaluatorVersion).toBe(EVALUATOR_VERSION);
      expect(result.overallStatus).toBe('PASS');
      expect(result.complianceScore).toBe(100);
      expect(result.disclaimer).toBe(PHASE4_COMPLIANCE_DISCLAIMER);
    });

    it('IN -> US: evaluates IN_US_EXPORT pack and surfaces US_ISF_10_PLUS_2 as REVIEW_REQUIRED when missing', () => {
      const result = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'United States',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs(),
      });

      expect(result.corridor).toBe('IN->US');
      expect(result.rulePackId).toBe('IN_US_EXPORT');
      expect(result.overallStatus).toBe('REVIEW_REQUIRED');
      const isf = result.findings.find((f) => f.ruleId === 'US_ISF_10_PLUS_2');
      expect(isf?.status).toBe('REVIEW_REQUIRED');
    });

    it('IN -> GB: evaluates IN_GB_EXPORT pack with UK DCTS CoO & GB-EORI advisories', () => {
      const result = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'United Kingdom',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs(),
      });

      expect(result.corridor).toBe('IN->GB');
      expect(result.rulePackId).toBe('IN_GB_EXPORT');
      expect(result.findings.some((f) => f.ruleId === 'UK_GB_EORI_ADVISORY')).toBe(true);
      expect(result.overallStatus).toBe('REVIEW_REQUIRED');
    });

    it('IN -> AE / GCC: requires IN_GCC_DOC_COO_MANDATORY (REVIEW_REQUIRED when missing, FAIL when only quarantined)', () => {
      const missingCoo = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'UAE',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs(),
      });
      expect(missingCoo.corridor).toBe('IN->AE');
      expect(missingCoo.rulePackId).toBe('IN_GCC_EXPORT');
      // Missing info is NEVER FAIL -> REVIEW_REQUIRED
      expect(missingCoo.overallStatus).toBe('REVIEW_REQUIRED');
      expect(missingCoo.missingMandatoryDocs).toContain('CERTIFICATE_OF_ORIGIN');

      const quarantinedCoo = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'AE',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs([
          {
            id: 'doc-coo-quarantined',
            documentType: 'CERTIFICATE_OF_ORIGIN',
            version: 1,
            isLatest: false,
            approvalStatus: 'QUARANTINED',
            fileName: 'bad_coo.pdf',
            sha256: 'f'.repeat(64),
          },
        ]),
      });
      expect(quarantinedCoo.overallStatus).toBe('FAIL');
      const cooFinding = quarantinedCoo.findings.find((f) => f.ruleId === 'IN_GCC_DOC_COO_MANDATORY');
      expect(cooFinding?.status).toBe('FAIL');
    });

    it('EU -> US (DE->US): evaluates EU_US_EXPORT pack with transatlantic ISF 10+2 check', () => {
      const result = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'DE',
        destinationCountry: 'US',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs([
          {
            id: 'doc-isf',
            documentType: 'ISF_10_PLUS_2',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'transatlantic_isf.pdf',
            sha256: '1'.repeat(64),
          },
        ]),
      });

      expect(result.corridor).toBe('DE->US');
      expect(result.rulePackId).toBe('EU_US_EXPORT');
      expect(result.overallStatus).toBe('PASS');
    });

    it('CN / SG -> EU / US: evaluates APAC_WEST_EXPORT pack across both CN->NL and SG->US', () => {
      const cnEu = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'China',
        destinationCountry: 'Netherlands',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs(),
      });
      expect(cnEu.corridor).toBe('CN->NL');
      expect(cnEu.rulePackId).toBe('APAC_WEST_EXPORT');
      expect(cnEu.findings.some((f) => f.ruleId === 'APAC_WEST_SECURITY_FILING')).toBe(true);

      const sgUs = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'Singapore',
        destinationCountry: 'US',
        asOfDate: asOf2026,
        documents: verifiedCoreDocs(),
      });
      expect(sgUs.corridor).toBe('SG->US');
      expect(sgUs.rulePackId).toBe('APAC_WEST_EXPORT');
    });
  });

  describe('3-State Classification Invariants (Missing, Ambiguous, Unverified, Conflicting, Confirmed Violation)', () => {
    it('NEVER classifies missing documents or UNVERIFIED AI extractions as FAIL', () => {
      const empty = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'DE',
        documents: [],
      });
      expect(empty.overallStatus).toBe('REVIEW_REQUIRED');
      expect(empty.findings.every((f) => f.status !== 'FAIL')).toBe(true);

      const unverified = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'DE',
        documents: [
          {
            id: 'doc-ci-unverified',
            documentType: 'COMMERCIAL_INVOICE',
            version: 1,
            isLatest: true,
            approvalStatus: 'UNVERIFIED',
            verificationStatus: 'UNVERIFIED',
            fileName: 'ci.pdf',
            extractedFields: {
              hsCode: '8471.30',
              currency: 'USD',
              grossWeight: 500,
              netWeight: 450,
              incoterms: 'CIF',
            },
          },
        ],
      });
      expect(unverified.overallStatus).toBe('REVIEW_REQUIRED');
      expect(unverified.findings.every((f) => f.status === 'REVIEW_REQUIRED')).toBe(true);
    });

    it('classifies ambiguous corridor and conflicting document fields as REVIEW_REQUIRED', () => {
      const result = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: null,
        destinationCountry: '   ',
        documents: [
          {
            id: 'doc-1',
            documentType: 'COMMERCIAL_INVOICE',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'ci1.pdf',
            extractedFields: { currency: 'USD', hsCode: '847130', grossWeight: 500 },
          },
          {
            id: 'doc-2',
            documentType: 'PACKING_LIST',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'pl1.pdf',
            extractedFields: { currency: 'EUR', hsCode: '850440', grossWeight: 500 },
          },
        ],
      });

      expect(result.rulePackId).toBe('GLOBAL_BASELINE');
      expect(result.findings.find((f) => f.ruleId === 'CORRIDOR_COUNTRIES_RESOLVED')?.status).toBe('REVIEW_REQUIRED');
      expect(result.findings.find((f) => f.ruleId === 'BASE_ISO_4217_CURRENCY')?.status).toBe('REVIEW_REQUIRED');
      expect(result.findings.find((f) => f.ruleId === 'BASE_HS_CODE_FORMAT')?.status).toBe('REVIEW_REQUIRED');
      expect(result.overallStatus).toBe('REVIEW_REQUIRED');
    });

    it('classifies confirmed deterministic violations on VERIFIED documents as FAIL', () => {
      const result = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'DE',
        documents: [
          {
            id: 'doc-ci-bad',
            documentType: 'COMMERCIAL_INVOICE',
            version: 1,
            isLatest: true,
            approvalStatus: 'APPROVED',
            verificationStatus: 'VERIFIED',
            fileName: 'bad_verified_ci.pdf',
            sha256: '9'.repeat(64),
            extractedFields: {
              hsCode: '770100', // Reserved WCO chapter 77
              currency: 'ZZZ', // Invalid ISO-4217
              grossWeight: 100,
              netWeight: 150, // Net > Gross violation
              incoterms: 'INVALIDTERM',
            },
          },
        ],
      });

      expect(result.overallStatus).toBe('FAIL');
      expect(result.findings.find((f) => f.ruleId === 'BASE_HS_CODE_FORMAT')?.status).toBe('FAIL');
      expect(result.findings.find((f) => f.ruleId === 'BASE_ISO_4217_CURRENCY')?.status).toBe('FAIL');
      expect(result.findings.find((f) => f.ruleId === 'BASE_WEIGHT_NET_LE_GROSS')?.status).toBe('FAIL');
      expect(result.findings.find((f) => f.ruleId === 'BASE_INCOTERMS_2020')?.status).toBe('FAIL');
    });
  });

  describe('Rule Versioning & Effective Dates', () => {
    it('selects IN_EU_EXPORT@2025.1.0 before 2026-01-01 and 2026.1.0 (with ICS2 ENS) on/after 2026-01-01', () => {
      const eval2025 = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'DE',
        asOfDate: new Date('2025-09-01T00:00:00Z'),
        documents: verifiedCoreDocs(),
      });
      expect(eval2025.rulePackVersion).toBe('2025.1.0');
      expect(eval2025.findings.some((f) => f.ruleId === 'EU_ICS2_ENS_ADVISORY')).toBe(false);

      const eval2026 = evaluatePhase4Compliance({
        shipmentId: SHIPMENT_ID,
        originCountry: 'IN',
        destinationCountry: 'DE',
        asOfDate: new Date('2026-02-01T00:00:00Z'),
        documents: verifiedCoreDocs(),
      });
      expect(eval2026.rulePackVersion).toBe('2026.1.0');
      expect(eval2026.findings.some((f) => f.ruleId === 'EU_ICS2_ENS_ADVISORY')).toBe(true);
    });
  });

  describe('Immutable Snapshots, RBAC Overrides & Cross-Tenant Isolation (HTTP)', () => {
    function buildComplianceApp(callerOrgId: string) {
      const state = {
        snapshots: [] as any[],
        overrides: [] as any[],
        auditLogs: [] as any[],
        events: [] as any[],
      };

      const partners = [
        { shipmentId: SHIPMENT_ID, partnerOrgId: BROKER_ORG_ID, partnerRole: 'CUSTOMS_BROKER', status: 'ACCEPTED' },
        { shipmentId: SHIPMENT_ID, partnerOrgId: TRANSPORTER_ORG_ID, partnerRole: 'TRANSPORTER', status: 'ACCEPTED' },
      ];

      const prismaOps: any = {
        shipment: {
          findFirst: jest.fn(async ({ where }: any) => {
            if (where.id !== SHIPMENT_ID) return null;
            if (where.orgId && where.orgId !== OWNER_ORG_ID) return null;
            if (Array.isArray(where.OR)) {
              const allowed = where.OR.some((clause: any) => {
                if (clause.orgId === OWNER_ORG_ID) return true;
                if (clause.partners?.some) {
                  const pClause = clause.partners.some;
                  return partners.some(
                    (p) =>
                      p.partnerOrgId === pClause.partnerOrgId &&
                      (!pClause.status || p.status === pClause.status),
                  );
                }
                return false;
              });
              if (!allowed) return null;
            }
            return {
              id: SHIPMENT_ID,
              orgId: OWNER_ORG_ID,
              reference: 'SHP-MUM-HAM-001',
              status: 'in_transit',
              origin: { country: 'India' },
              destination: { country: 'Germany' },
              partners,
            };
          }),
          findUnique: jest.fn(async ({ where }: any) => {
            if (where.id !== SHIPMENT_ID) return null;
            return {
              id: SHIPMENT_ID,
              orgId: OWNER_ORG_ID,
              reference: 'SHP-MUM-HAM-001',
              status: 'in_transit',
              partners,
            };
          }),
        },
        shipmentPartner: {
          findFirst: jest.fn(async ({ where }: any) => {
            return (
              partners.find(
                (p) =>
                  p.shipmentId === where.shipmentId &&
                  p.partnerOrgId === where.partnerOrgId &&
                  (!where.status || p.status === where.status),
              ) ?? null
            );
          }),
        },
        documentVersion: {
          findMany: jest.fn(async () => [
            {
              id: 'doc-ci-v1',
              documentType: 'COMMERCIAL_INVOICE',
              version: 1,
              isLatest: true,
              approvalStatus: 'APPROVED',
              attachment: { fileName: 'ci.pdf', description: `OneShip COMMERCIAL_INVOICE | sha256:${'a'.repeat(64)}` },
              extractionResults: [
                {
                  verificationStatus: 'VERIFIED',
                  fields: { hsCode: '8471.30', currency: 'USD', grossWeight: 1200, netWeight: 1050, incoterms: 'FOB' },
                },
              ],
            },
          ]),
        },
        shipmentComplianceSnapshot: {
          create: jest.fn(async ({ data }: any) => {
            const snap = { id: `snap-${state.snapshots.length + 1}`, createdAt: new Date(), ...data };
            state.snapshots.push(snap);
            return snap;
          }),
          findMany: jest.fn(async ({ where }: any) =>
            state.snapshots
              .filter((s) => s.orgId === where.orgId && s.shipmentId === where.shipmentId)
              .map((s) => ({ ...s, overrides: state.overrides.filter((o) => o.snapshotId === s.id) })),
          ),
          count: jest.fn(async ({ where }: any) =>
            state.snapshots.filter((s) => s.orgId === where.orgId && s.shipmentId === where.shipmentId).length,
          ),
        },
        complianceFindingOverride: {
          create: jest.fn(async ({ data }: any) => {
            const ov = { id: `ov-${state.overrides.length + 1}`, createdAt: new Date(), ...data };
            state.overrides.push(ov);
            return ov;
          }),
          findMany: jest.fn(async ({ where }: any) =>
            state.overrides.filter((o) => o.orgId === where.orgId && o.shipmentId === where.shipmentId),
          ),
        },
        auditLog: {
          create: jest.fn(async ({ data }: any) => {
            state.auditLogs.push(data);
            return { id: `audit-${state.auditLogs.length}`, ...data };
          }),
        },
        shipmentEvent: {
          create: jest.fn(async ({ data }: any) => {
            state.events.push(data);
            return { id: `evt-${state.events.length}`, ...data };
          }),
        },
      };

      const mockPrisma = {
        ...prismaOps,
        $transaction: jest.fn(async (fn: any) => fn(prismaOps)),
      } as unknown as PrismaClient;

      const app = Fastify();
      app.decorate('prisma', mockPrisma);
      app.addHook('onRequest', async (req) => {
        req.orgId = callerOrgId;
        req.user = {
          sub: USER_ID,
          email: 'reviewer@oneship.test',
          roles: ['user'],
          permissions: ['*'],
          organizationId: callerOrgId,
        };
      });
      app.register(oneshipCollaborationRoutes);

      return { app, state };
    }

    it('preserves immutable historical snapshots on re-evaluation (never overwrites prior snapshots)', async () => {
      const { app, state } = buildComplianceApp(OWNER_ORG_ID);
      await app.ready();

      const eval1 = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/evaluate`,
        payload: { asOf: '2025-06-01T00:00:00Z' },
      });
      expect(eval1.statusCode).toBe(201);
      expect(eval1.json().data.snapshot.rulePackVersion).toBe('2025.1.0');

      const eval2 = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/evaluate`,
        payload: { asOf: '2026-06-01T00:00:00Z' },
      });
      expect(eval2.statusCode).toBe(201);
      expect(eval2.json().data.snapshot.rulePackVersion).toBe('2026.1.0');

      const listRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/snapshots`,
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().data).toHaveLength(2);
      expect(state.snapshots[0].id).not.toBe(state.snapshots[1].id);
      expect(state.snapshots[0].rulePackVersion).toBe('2025.1.0');
      expect(state.snapshots[1].rulePackVersion).toBe('2026.1.0');
      expect(state.snapshots[1].documentManifestJson[0].sha256).toBe('a'.repeat(64));

      await app.close();
    });

    it('enforces RBAC on overrides, preserves original finding verbatim, and writes AuditLog + ShipmentEvent', async () => {
      // 1. TRANSPORTER must be denied (403)
      const transporter = buildComplianceApp(TRANSPORTER_ORG_ID);
      await transporter.app.ready();
      const denied = await transporter.app.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/overrides`,
        payload: {
          ruleId: 'EU_ICS2_ENS_ADVISORY',
          overrideDecision: 'WAIVED',
          justification: 'Carrier filed ENS directly via port community system.',
        },
      });
      expect(denied.statusCode).toBe(403);
      await transporter.app.close();

      // 2. CUSTOMS_BROKER succeeds (201) and original finding is preserved
      const broker = buildComplianceApp(BROKER_ORG_ID);
      await broker.app.ready();
      const ok = await broker.app.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/overrides`,
        payload: {
          ruleId: 'EU_ICS2_ENS_ADVISORY',
          overrideDecision: 'WAIVED',
          justification: 'Carrier filed ENS directly via Hamburg ATLAS MRN 26DE12345678.',
        },
      });
      expect(ok.statusCode).toBe(201);
      const ov = ok.json().data;
      expect(ov.originalStatus).toBe('REVIEW_REQUIRED');
      expect(ov.originalFindingJson.ruleId).toBe('EU_ICS2_ENS_ADVISORY');
      expect(broker.state.auditLogs.map((l) => l.action)).toContain('compliance.finding_overridden');
      expect(broker.state.events.map((e) => e.eventType)).toContain('compliance.finding_overridden');

      // Re-reading /compliance preserves original finding.status === 'REVIEW_REQUIRED' while setting effectiveStatus === 'PASS'
      const compAfter = await broker.app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance`,
      });
      expect(compAfter.statusCode).toBe(200);
      const ensFinding = compAfter.json().data.findings.find((f: any) => f.ruleId === 'EU_ICS2_ENS_ADVISORY');
      expect(ensFinding.status).toBe('REVIEW_REQUIRED'); // Original NEVER erased
      expect(ensFinding.effectiveStatus).toBe('PASS');
      expect(ensFinding.overrideRefs).toHaveLength(1);

      await broker.app.close();
    });

    it('denies outsider organization access (404) across all compliance endpoints', async () => {
      const { app } = buildComplianceApp(OUTSIDER_ORG_ID);
      await app.ready();

      const endpoints: Array<{ method: 'GET' | 'POST'; url: string; payload?: any }> = [
        { method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance` },
        { method: 'POST', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/evaluate`, payload: {} },
        { method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/snapshots` },
        { method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/overrides` },
        {
          method: 'POST',
          url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/overrides`,
          payload: {
            ruleId: 'EU_ICS2_ENS_ADVISORY',
            overrideDecision: 'WAIVED',
            justification: 'Unauthorized cross-tenant override attempt.',
          },
        },
      ];

      for (const ep of endpoints) {
        const res = await app.inject(ep);
        expect(res.statusCode).toBe(404);
      }

      await app.close();
    });

    it('Assurance Check A: exposes no PUT/PATCH/DELETE mutation or deletion routes for compliance snapshots', async () => {
      const { app } = buildComplianceApp(OWNER_ORG_ID);
      await app.ready();

      const snapId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const forbiddenMutations: Array<{ method: 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: any }> = [
        { method: 'PUT', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/snapshots/${snapId}`, payload: { overallStatus: 'PASS' } },
        { method: 'PATCH', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/snapshots/${snapId}`, payload: { overallStatus: 'PASS' } },
        { method: 'DELETE', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/snapshots/${snapId}` },
        { method: 'DELETE', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/snapshots` },
      ];

      for (const req of forbiddenMutations) {
        const res = await app.inject(req);
        expect(res.statusCode).toBe(404);
      }

      await app.close();
    });

    it('Assurance Check C: rejects override mutations/deletions and preserves original finding across repeated evaluations', async () => {
      const { app, state } = buildComplianceApp(OWNER_ORG_ID);
      await app.ready();

      const ovRes = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/overrides`,
        payload: {
          ruleId: 'EU_ICS2_ENS_ADVISORY',
          overrideDecision: 'ACCEPTED_RISK',
          justification: 'Exporter verified carrier ENS filing reference prior to vessel cutoff.',
        },
      });
      expect(ovRes.statusCode).toBe(201);
      const ovId = ovRes.json().data.id;

      // No DELETE or PATCH route exists to erase an override
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/overrides/${ovId}`,
      });
      expect(delRes.statusCode).toBe(404);

      // Snapshot taken after override still preserves original finding.status verbatim alongside overrideRefs
      const snapRes = await app.inject({
        method: 'POST',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance/evaluate`,
        payload: {},
      });
      expect(snapRes.statusCode).toBe(201);
      const snapFindings = snapRes.json().data.snapshot.findingsJson as any[];
      const ens = snapFindings.find((f) => f.ruleId === 'EU_ICS2_ENS_ADVISORY');
      expect(ens.status).toBe('REVIEW_REQUIRED');
      expect(ens.effectiveStatus).toBe('PASS');
      expect(ens.overrideRefs).toHaveLength(1);
      expect(ens.overrideRefs[0].overrideDecision).toBe('ACCEPTED_RISK');
      expect(state.auditLogs.filter((l) => l.action === 'compliance.finding_overridden')).toHaveLength(1);
      expect(state.events.filter((e) => e.eventType === 'compliance.finding_overridden')).toHaveLength(1);

      await app.close();
    });
  });
});
