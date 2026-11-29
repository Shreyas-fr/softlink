import Fastify from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  assessTradeCompliance,
  normalizeCountryCode,
  TRADE_COMPLIANCE_DISCLAIMER,
} from '../../services/docIntelligence/TradeComplianceEngine';
import { oneshipCollaborationRoutes } from '../../routes/oneshipCollaboration';

const ORG_OWNER = '11111111-1111-4111-8111-111111111111';
const ORG_PARTNER = '22222222-2222-4222-8222-222222222222';
const ORG_OUTSIDER = '33333333-3333-4333-8333-333333333333';
const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('OneShip Option A — Smart Trade Compliance Engine', () => {
  describe('Pure deterministic rules (assessTradeCompliance)', () => {
    it('evaluates IN->DE corridor as COMPLIANT when all mandatory, recommended, HS code, currency, and gross weight are present', () => {
      const result = assessTradeCompliance({
        originCountry: 'India',
        destinationCountry: 'Germany',
        documents: [
          {
            id: 'doc-ci',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            fileName: 'commercial_invoice.pdf',
            extractedFields: {
              cargoDescription: { value: 'Industrial CNC Valves (HS 8481.80.30)' },
              currency: { value: 'EUR' },
              grossWeight: { value: 1450.5 },
            },
          },
          {
            id: 'doc-pl',
            documentType: 'PACKING_LIST',
            isLatest: true,
            fileName: 'packing_list.pdf',
            extractedFields: { grossWeight: { value: 1450.5 } },
          },
          {
            id: 'doc-bol',
            documentType: 'BILL_OF_LADING',
            isLatest: true,
            fileName: 'bill_of_lading.pdf',
            extractedFields: {},
          },
          {
            id: 'doc-coo',
            documentType: 'CERTIFICATE_OF_ORIGIN',
            isLatest: true,
            fileName: 'certificate_of_origin.pdf',
            extractedFields: {},
          },
        ],
      });

      expect(result.corridor).toBe('IN->DE');
      expect(result.originCountry).toBe('IN');
      expect(result.destinationCountry).toBe('DE');
      expect(result.status).toBe('COMPLIANT');
      expect(result.complianceScore).toBe(100);
      expect(result.missingMandatoryDocs).toEqual([]);
      expect(result.missingRecommendedDocs).toEqual([]);
      expect(result.hsCodeDetected).toBe('8481.80.30');
      expect(result.disclaimer).toBe(TRADE_COMPLIANCE_DISCLAIMER);
    });

    it('flags missing recommended B/L and Certificate of Origin as WARNINGS on IN->DE corridor', () => {
      const result = assessTradeCompliance({
        originCountry: 'IN',
        destinationCountry: 'DE',
        documents: [
          {
            id: 'doc-ci',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            fileName: 'inv.pdf',
            extractedFields: {
              hsCode: { value: '847130' },
              currency: { value: 'EUR' },
              grossWeight: { value: 520 },
            },
          },
          {
            id: 'doc-pl',
            documentType: 'PACKING_LIST',
            isLatest: true,
            fileName: 'pl.pdf',
            extractedFields: {},
          },
        ],
      });

      expect(result.corridor).toBe('IN->DE');
      expect(result.status).toBe('WARNINGS');
      expect(result.missingMandatoryDocs).toEqual([]);
      expect(result.missingRecommendedDocs).toEqual(['BILL_OF_LADING', 'CERTIFICATE_OF_ORIGIN']);
      expect(result.hsCodeDetected).toBe('847130');
      expect(result.complianceScore).toBeGreaterThan(0);
      expect(result.complianceScore).toBeLessThan(100);
    });

    it('detects missing HS code vs present HS code and marks missing mandatory docs as NON_COMPLIANT', () => {
      const missingHs = assessTradeCompliance({
        originCountry: 'IN',
        destinationCountry: 'FR', // EU member state -> IN->EU
        documents: [
          {
            id: 'doc-ci',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            extractedFields: {
              cargoDescription: { value: 'Cotton apparel assortment' },
              currency: { value: 'EUR' },
              grossWeight: { value: 300 },
            },
          },
        ],
      });

      expect(missingHs.corridor).toBe('IN->EU');
      expect(missingHs.status).toBe('NON_COMPLIANT');
      expect(missingHs.missingMandatoryDocs).toEqual(['PACKING_LIST']);
      expect(missingHs.hsCodeDetected).toBeNull();
      const hsCheck = missingHs.checks.find((c) => c.code === 'HS_CODE_PRESENT');
      expect(hsCheck?.passed).toBe(false);
      expect(hsCheck?.severity).toBe('WARNING');
    });

    it('applies IN->US corridor rules including ISF 10+2 check and default international fallback', () => {
      const usResult = assessTradeCompliance({
        originCountry: 'IN',
        destinationCountry: 'United States',
        documents: [
          {
            id: 'doc-ci',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            extractedFields: {
              hsCode: '6204.62',
              currency: 'USD',
              grossWeight: '850 kg',
            },
          },
          {
            id: 'doc-pl',
            documentType: 'PACKING_LIST',
            isLatest: true,
          },
          {
            id: 'doc-bol',
            documentType: 'BILL_OF_LADING',
            isLatest: true,
          },
        ],
      });

      expect(usResult.corridor).toBe('IN->US');
      expect(usResult.checks.some((c) => c.code === 'US_ISF_10_PLUS_2' && !c.passed)).toBe(true);
      expect(usResult.status).toBe('WARNINGS');

      const fallback = assessTradeCompliance({
        originCountry: 'SG',
        destinationCountry: 'AU',
        documents: [
          { id: '1', documentType: 'COMMERCIAL_INVOICE', isLatest: true, extractedFields: { hsCode: '850440', currency: 'AUD', grossWeight: 100 } },
          { id: '2', documentType: 'PACKING_LIST', isLatest: true },
          { id: '3', documentType: 'BILL_OF_LADING', isLatest: true },
        ],
      });
      expect(fallback.corridor).toBe('SG->AU');
      expect(fallback.status).toBe('COMPLIANT');
      expect(normalizeCountryCode('uk')).toBe('GB');
    });
  });

  describe('GET /api/v1/oneship/shipments/:shipmentId/compliance', () => {
    function buildApp() {
      const shipments = [
        {
          id: SHIPMENT_ID,
          orgId: ORG_OWNER,
          reference: 'SHP-COMP-001',
          status: 'in_progress',
          archived: false,
          deletedAt: null,
          origin: { country: 'India' },
          destination: { country: 'Germany' },
          partners: [
            {
              id: 'p-1',
              orgId: ORG_OWNER,
              shipmentId: SHIPMENT_ID,
              partnerOrgId: ORG_PARTNER,
              partnerRole: 'CUSTOMS_BROKER',
              status: 'ACCEPTED',
            },
          ],
        },
      ];

      const docVersions = [
        {
          id: 'dv-1',
          orgId: ORG_OWNER,
          shipmentId: SHIPMENT_ID,
          documentType: 'COMMERCIAL_INVOICE',
          version: 1,
          isLatest: true,
          attachment: { fileName: 'invoice_de.pdf' },
          extractionResults: [
            {
              fields: {
                cargoDescription: { value: 'Precision Bearings HS 8482.10' },
                currency: { value: 'EUR' },
                grossWeight: { value: 920 },
              },
            },
          ],
        },
        {
          id: 'dv-2',
          orgId: ORG_OWNER,
          shipmentId: SHIPMENT_ID,
          documentType: 'PACKING_LIST',
          version: 1,
          isLatest: true,
          attachment: { fileName: 'packing_de.pdf' },
          extractionResults: [{ fields: {} }],
        },
      ];

      const mockPrisma = {
        shipment: {
          findFirst: jest.fn(async ({ where }: any) => {
            return (
              shipments.find((s) => {
                if (where.id && s.id !== where.id) return false;
                if (where.orgId && s.orgId !== where.orgId) return false;
                if (Array.isArray(where.OR)) {
                  const matchedOr = where.OR.some((clause: any) => {
                    if (clause.orgId && s.orgId === clause.orgId) return true;
                    if (clause.partners?.some) {
                      const cond = clause.partners.some;
                      return s.partners.some(
                        (p) =>
                          (!cond.partnerOrgId || p.partnerOrgId === cond.partnerOrgId) &&
                          (!cond.status || p.status === cond.status),
                      );
                    }
                    return false;
                  });
                  if (!matchedOr) return false;
                }
                return true;
              }) ?? null
            );
          }),
        },
        shipmentPartner: {
          findFirst: jest.fn(async ({ where }: any) => {
            const s = shipments.find((sh) => sh.id === where.shipmentId);
            if (!s) return null;
            return (
              s.partners.find(
                (p) => p.partnerOrgId === where.partnerOrgId && p.status === where.status,
              ) ?? null
            );
          }),
        },
        documentVersion: {
          findMany: jest.fn(async ({ where }: any) => {
            return docVersions.filter(
              (d) => d.orgId === where.orgId && d.shipmentId === where.shipmentId && d.isLatest,
            );
          }),
        },
      } as unknown as PrismaClient;

      const app = Fastify();
      app.decorate('prisma', mockPrisma);
      app.addHook('onRequest', async (req) => {
        req.orgId = (req.headers['x-test-org-id'] as string) || ORG_OWNER;
        req.user = {
          sub: 'user-1',
          email: 'ops@shipper.test',
          roles: ['admin'],
          permissions: ['*'],
          organizationId: req.orgId,
        };
      });
      app.register(oneshipCollaborationRoutes);
      return app;
    }

    it('returns compliance assessment for owner and accepted partner, and 404 for outsider org', async () => {
      const app = buildApp();
      await app.ready();

      const ownerRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance`,
        headers: { 'x-test-org-id': ORG_OWNER },
      });
      expect(ownerRes.statusCode).toBe(200);
      const ownerBody = ownerRes.json();
      expect(ownerBody.error).toBeNull();
      expect(ownerBody.data.corridor).toBe('IN->DE');
      expect(ownerBody.data.hsCodeDetected).toBe('8482.10');
      expect(ownerBody.data.missingRecommendedDocs).toEqual([
        'BILL_OF_LADING',
        'CERTIFICATE_OF_ORIGIN',
      ]);
      expect(ownerBody.data.status).toBe('WARNINGS');

      const partnerRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance`,
        headers: { 'x-test-org-id': ORG_PARTNER },
      });
      expect(partnerRes.statusCode).toBe(200);
      expect(partnerRes.json().data.corridor).toBe('IN->DE');

      const outsiderRes = await app.inject({
        method: 'GET',
        url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/compliance`,
        headers: { 'x-test-org-id': ORG_OUTSIDER },
      });
      expect(outsiderRes.statusCode).toBe(404);
      expect(outsiderRes.json().data).toBeNull();

      await app.close();
    });
  });
});
