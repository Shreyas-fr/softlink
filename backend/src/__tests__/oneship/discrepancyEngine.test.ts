import type { PrismaClient } from '@prisma/client';
import {
  compareShipmentDocuments,
  normalizePartyName,
  type ComparisonDocument,
  type ExtractedFieldsMap,
} from '../../services/docIntelligence/DiscrepancyEngine';
import { runShipmentComparison } from '../../services/docIntelligence/DiscrepancyOrchestrator';

function field(value: string | number | null, snippet?: string, page = 1) {
  return {
    value,
    confidence: value === null ? 0 : 0.95,
    sourcePage: value === null ? null : page,
    sourceSnippet: snippet ?? (value === null ? null : String(value)),
  };
}

function makeInvoiceDoc(overrides: Partial<ExtractedFieldsMap> = {}, id = 'doc-inv-1'): ComparisonDocument {
  return {
    documentVersionId: id,
    documentType: 'COMMERCIAL_INVOICE',
    fields: {
      documentNumber: field('INV-2026-001', 'Invoice No: INV-2026-001'),
      shipmentReference: field('SHP-2026-100', 'Ref: SHP-2026-100'),
      exporter: field('Shenzhen Precision Mfg Ltd', 'Exporter: Shenzhen Precision Mfg Ltd'),
      consignee: field('Pacific Retail Imports Inc', 'Consignee: Pacific Retail Imports Inc'),
      destination: field('Port of Los Angeles', 'Port of Discharge: Port of Los Angeles'),
      quantity: field(100, 'Qty: 100 units'),
      grossWeight: field(1250, 'Gross Weight: 1250 kg'),
      netWeight: field(1180, 'Net Weight: 1180 kg'),
      cargoDescription: field('Industrial Hydraulic Pumps Model X200', 'Goods: Industrial Hydraulic Pumps Model X200'),
      currency: field('USD', 'Currency: USD'),
      declaredValue: field(45000, 'Total Value: USD 45,000.00'),
      ...overrides,
    },
  };
}

function makePackingListDoc(overrides: Partial<ExtractedFieldsMap> = {}, id = 'doc-pl-1'): ComparisonDocument {
  return {
    documentVersionId: id,
    documentType: 'PACKING_LIST',
    fields: {
      documentNumber: field('PL-2026-001', 'Packing List: PL-2026-001'),
      shipmentReference: field('SHP-2026-100', 'Ref: SHP-2026-100'),
      exporter: field('Shenzhen Precision Mfg Ltd', 'Shipper: Shenzhen Precision Mfg Ltd'),
      consignee: field('Pacific Retail Imports Inc', 'Consignee: Pacific Retail Imports Inc'),
      quantity: field(100, 'Total Qty: 100 units'),
      grossWeight: field(1250, 'Total Gross Weight: 1250 kg'),
      netWeight: field(1180, 'Total Net Weight: 1180 kg'),
      cargoDescription: field('Industrial Hydraulic Pumps Model X200', 'Description: Industrial Hydraulic Pumps Model X200'),
      ...overrides,
    },
  };
}

function makeBolDoc(overrides: Partial<ExtractedFieldsMap> = {}, id = 'doc-bol-1'): ComparisonDocument {
  return {
    documentVersionId: id,
    documentType: 'BILL_OF_LADING',
    fields: {
      documentNumber: field('BOL-2026-001'),
      shipmentReference: field('SHP-2026-100'),
      consignee: field('Pacific Retail Imports Inc'),
      destination: field('Port of Los Angeles'),
      issueDate: field('2026-11-15'),
      ...overrides,
    },
  };
}

describe('OneShip DiscrepancyEngine', () => {
  it('returns 0 discrepancies for a clean matching Invoice + Packing List + Shipment', () => {
    const results = compareShipmentDocuments({
      documents: [makeInvoiceDoc(), makePackingListDoc(), makeBolDoc()],
      shipment: {
        reference: 'SHP-2026-100',
        exporter: 'Shenzhen Precision Mfg Ltd',
        consignee: 'Pacific Retail Imports Inc',
        destination: 'Port of Los Angeles',
        quantity: 100,
        currency: 'USD',
        declaredValue: 45000,
        grossWeight: 1250,
        netWeight: 1180,
        pickupDate: '2026-11-15',
      },
    });

    expect(results).toEqual([]);
  });

  it('emits ONLY quantity HIGH mismatch when Invoice (100, 1250 kg) vs Packing List (120, 1254 kg within 0.5% tolerance)', () => {
    const invoice = makeInvoiceDoc({
      quantity: field(100, '100 cartons'),
      grossWeight: field(1250, '1250 kg'),
    });
    const packingList = makePackingListDoc({
      quantity: field(120, '120 cartons'),
      grossWeight: field(1254, '1254 kg'), // 4/1254 = 0.319% <= 0.5% tolerance
    });

    const results = compareShipmentDocuments({
      documents: [invoice, packingList],
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      fieldName: 'quantity',
      discrepancyType: 'MISMATCH',
      severity: 'HIGH',
      valueA: '100',
      valueB: '120',
      documentIds: ['doc-inv-1', 'doc-pl-1'],
    });
    expect(results[0].explanation).toContain('100');
    expect(results[0].explanation).toContain('120');
  });

  it('emits grossWeight MEDIUM mismatch when weight variance exceeds 0.5% tolerance (1250 vs 1270 kg = 1.6%)', () => {
    const invoice = makeInvoiceDoc({ grossWeight: field(1250) });
    const packingList = makePackingListDoc({ grossWeight: field(1270) });

    const results = compareShipmentDocuments({
      documents: [invoice, packingList],
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      fieldName: 'grossWeight',
      discrepancyType: 'MISMATCH',
      severity: 'MEDIUM',
      valueA: '1250',
      valueB: '1270',
    });
  });

  it('emits netWeight MEDIUM mismatch when net weight variance exceeds tolerance', () => {
    const invoice = makeInvoiceDoc({ netWeight: field(1000) });
    const packingList = makePackingListDoc({ netWeight: field(1020) }); // ~2% diff

    const results = compareShipmentDocuments({
      documents: [invoice, packingList],
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      fieldName: 'netWeight',
      discrepancyType: 'MISMATCH',
      severity: 'MEDIUM',
      valueA: '1000',
      valueB: '1020',
    });
  });

  it('emits HIGH mismatches for consignee, exporter, and shipmentReference differences (and LOW for punctuation-only diff)', () => {
    const invoice = makeInvoiceDoc({
      consignee: field('Pacific Retail Imports Inc'),
      exporter: field('Shenzhen Precision Mfg Ltd'),
      shipmentReference: field('SHP-2026-100'),
    });
    const packingList = makePackingListDoc({
      consignee: field('Atlantic Wholesale Corp'),
      exporter: field('Guangzhou Industrial Co'),
      shipmentReference: field('SHP-2026-999'),
    });

    const results = compareShipmentDocuments({
      documents: [invoice, packingList],
    });

    expect(results).toHaveLength(3);
    const byField = Object.fromEntries(results.map((r) => [r.fieldName, r]));
    expect(byField.consignee).toMatchObject({ severity: 'HIGH', discrepancyType: 'MISMATCH' });
    expect(byField.exporter).toMatchObject({ severity: 'HIGH', discrepancyType: 'MISMATCH' });
    expect(byField.shipmentReference).toMatchObject({ severity: 'HIGH', discrepancyType: 'MISMATCH' });

    // Minor formatting difference (punctuation/spacing only) -> LOW
    const minorResults = compareShipmentDocuments({
      documents: [
        makeInvoiceDoc({ shipmentReference: field('SHP-2026-100') }),
        makePackingListDoc({ shipmentReference: field('SHP 2026 100') }),
      ],
    });
    expect(minorResults).toHaveLength(1);
    expect(minorResults[0]).toMatchObject({
      fieldName: 'shipmentReference',
      severity: 'LOW',
      discrepancyType: 'MISMATCH',
    });
  });

  it('handles cargoDescription fuzzy matching: passes case/whitespace differences, flags different cargo as MEDIUM', () => {
    const passing = compareShipmentDocuments({
      documents: [
        makeInvoiceDoc({ cargoDescription: field('  Industrial   HYDRAULIC pumps model x200 ') }),
        makePackingListDoc({ cargoDescription: field('industrial hydraulic pumps model x200') }),
      ],
    });
    expect(passing).toHaveLength(0);

    const failing = compareShipmentDocuments({
      documents: [
        makeInvoiceDoc({ cargoDescription: field('Industrial Hydraulic Pumps Model X200') }),
        makePackingListDoc({ cargoDescription: field('Frozen Atlantic Salmon Fillets Grade A') }),
      ],
    });
    expect(failing).toHaveLength(1);
    expect(failing[0]).toMatchObject({
      fieldName: 'cargoDescription',
      discrepancyType: 'MISMATCH',
      severity: 'MEDIUM',
    });
  });

  it('compares Invoice vs Shipment for quantity, currency, declaredValue, exporter, consignee (HIGH) and destination (MEDIUM)', () => {
    const results = compareShipmentDocuments({
      documents: [makeInvoiceDoc()],
      shipment: {
        quantity: 95,
        currency: 'EUR',
        declaredValue: 42000,
        exporter: 'Different Exporter LLC',
        consignee: 'Different Consignee LLC',
        destination: 'Port of Rotterdam',
      },
    });

    expect(results).toHaveLength(6);
    const byField = Object.fromEntries(results.map((r) => [r.fieldName, r]));
    expect(byField.quantity).toMatchObject({ severity: 'HIGH', valueA: '100', valueShipment: '95' });
    expect(byField.currency).toMatchObject({ severity: 'HIGH', valueA: 'USD', valueShipment: 'EUR' });
    expect(byField.declaredValue).toMatchObject({ severity: 'HIGH', valueA: '45000', valueShipment: '42000' });
    expect(byField.exporter).toMatchObject({ severity: 'HIGH' });
    expect(byField.consignee).toMatchObject({ severity: 'HIGH' });
    expect(byField.destination).toMatchObject({ severity: 'MEDIUM' });
  });

  it('compares Packing List vs Shipment for quantity (HIGH) and grossWeight/netWeight with tolerance (MEDIUM)', () => {
    const results = compareShipmentDocuments({
      documents: [makePackingListDoc({ quantity: field(100), grossWeight: field(1250), netWeight: field(1180) })],
      shipment: {
        quantity: 110,
        grossWeight: 1300, // 3.85% > 0.5%
        netWeight: 1182, // 0.17% <= 0.5% -> no discrepancy
      },
    });

    expect(results).toHaveLength(2);
    const byField = Object.fromEntries(results.map((r) => [r.fieldName, r]));
    expect(byField.quantity).toMatchObject({ severity: 'HIGH', valueA: '100', valueShipment: '110' });
    expect(byField.grossWeight).toMatchObject({ severity: 'MEDIUM', valueA: '1250', valueShipment: '1300' });
    expect(byField.netWeight).toBeUndefined();
  });

  it('compares Bill of Lading vs Shipment for shipmentReference/consignee (HIGH), destination (MEDIUM), and dates (LOW)', () => {
    const results = compareShipmentDocuments({
      documents: [makeBolDoc()],
      shipment: {
        reference: 'SHP-2026-999',
        consignee: 'Other Consignee Corp',
        destination: 'Port of Hamburg',
        pickupDate: '2026-11-20',
      },
    });

    expect(results).toHaveLength(4);
    const byField = Object.fromEntries(results.map((r) => [r.fieldName, r]));
    expect(byField.shipmentReference).toMatchObject({ severity: 'HIGH', discrepancyType: 'MISMATCH' });
    expect(byField.consignee).toMatchObject({ severity: 'HIGH', discrepancyType: 'MISMATCH' });
    expect(byField.destination).toMatchObject({ severity: 'MEDIUM', discrepancyType: 'MISMATCH' });
    expect(byField.dates).toMatchObject({
      severity: 'LOW',
      discrepancyType: 'MISMATCH',
      valueA: '2026-11-15',
      valueShipment: '2026-11-20',
    });
  });

  it('emits MISSING discrepancies for missing/null required fields without crashing', () => {
    const incompleteInvoice: ComparisonDocument = {
      documentVersionId: 'doc-inv-missing',
      documentType: 'COMMERCIAL_INVOICE',
      fields: {
        documentNumber: field(null),
        exporter: field('   '),
        consignee: field(null),
        quantity: field(null),
        currency: field(''),
        // declaredValue omitted entirely
      },
    };
    const incompletePackingList: ComparisonDocument = {
      documentVersionId: 'doc-pl-missing',
      documentType: 'PACKING_LIST',
      fields: {
        documentNumber: field('PL-1'),
        exporter: field('Acme'),
        consignee: field('Beta'),
        quantity: field(10),
        grossWeight: field(null),
      },
    };

    const results = compareShipmentDocuments({
      documents: [incompleteInvoice, incompletePackingList],
    });

    const missingInvoice = results.filter((r) => r.documentIds.includes('doc-inv-missing'));
    expect(missingInvoice).toHaveLength(6);
    const invByField = Object.fromEntries(missingInvoice.map((r) => [r.fieldName, r]));
    expect(invByField.documentNumber).toMatchObject({ discrepancyType: 'MISSING', severity: 'LOW' });
    expect(invByField.exporter).toMatchObject({ discrepancyType: 'MISSING', severity: 'HIGH' });
    expect(invByField.consignee).toMatchObject({ discrepancyType: 'MISSING', severity: 'HIGH' });
    expect(invByField.quantity).toMatchObject({ discrepancyType: 'MISSING', severity: 'HIGH' });
    expect(invByField.currency).toMatchObject({ discrepancyType: 'MISSING', severity: 'MEDIUM' });
    expect(invByField.declaredValue).toMatchObject({ discrepancyType: 'MISSING', severity: 'HIGH' });

    const missingPl = results.filter((r) => r.documentIds.includes('doc-pl-missing'));
    expect(missingPl).toHaveLength(1);
    expect(missingPl[0]).toMatchObject({
      fieldName: 'grossWeight',
      discrepancyType: 'MISSING',
      severity: 'MEDIUM',
    });
  });

  describe('STEP 5a Matcher Refinement (Consignee & Structured Destination)', () => {
    it('normalizePartyName lowercases, strips punctuation, removes legal suffixes, and collapses whitespace', () => {
      expect(normalizePartyName('Hamburg Maritime Imports GmbH')).toBe('hamburg maritime imports');
      expect(normalizePartyName('Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany')).toBe(
        'hamburg maritime imports hafencity hamburg germany',
      );
      expect(normalizePartyName('Mumbai Textiles Export Pvt. Ltd.')).toBe('mumbai textiles export');
      expect(normalizePartyName('Pacific Retail Imports, Inc. / LLC')).toBe('pacific retail imports');
    });

    it('matches Invoice consignee with full address against Shipment customer name (one-way word-bounded containment)', () => {
      const invoice = makeInvoiceDoc({
        consignee: field('Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany'),
      });

      const results = compareShipmentDocuments({
        documents: [invoice],
        shipment: {
          consignee: 'Hamburg Maritime Imports GmbH',
        },
      });

      expect(results).toEqual([]);
    });

    it('flags HIGH consignee mismatch for Berlin Imports GmbH vs Hamburg Maritime Imports GmbH', () => {
      const invoice = makeInvoiceDoc({
        consignee: field('Berlin Imports GmbH'),
      });

      const results = compareShipmentDocuments({
        documents: [invoice],
        shipment: {
          consignee: 'Hamburg Maritime Imports GmbH',
        },
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        fieldName: 'consignee',
        discrepancyType: 'MISMATCH',
        severity: 'HIGH',
        valueA: 'Berlin Imports GmbH',
        valueShipment: 'Hamburg Maritime Imports GmbH',
      });
    });

    it('enforces one-direction consignee check: short doc consignee "Hamburg" vs "Hamburg Maritime Imports GmbH" STILL flags HIGH mismatch', () => {
      const invoice = makeInvoiceDoc({
        consignee: field('Hamburg'),
      });

      const results = compareShipmentDocuments({
        documents: [invoice],
        shipment: {
          consignee: 'Hamburg Maritime Imports GmbH',
        },
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        fieldName: 'consignee',
        discrepancyType: 'MISMATCH',
        severity: 'HIGH',
        valueA: 'Hamburg',
        valueShipment: 'Hamburg Maritime Imports GmbH',
      });
    });

    it('matches destination "Hamburg (DEHAM), Germany" against Shipment destinationCity="Hamburg", destinationCountry="DE" (ignoring Location.name)', () => {
      const invoice = makeInvoiceDoc({
        consignee: field('Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany'),
        destination: field('Hamburg (DEHAM), Germany'),
      });
      const bol = makeBolDoc({
        consignee: field('Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany'),
        destination: field('Hamburg (DEHAM), Germany'),
      });

      const results = compareShipmentDocuments({
        documents: [invoice, bol],
        shipment: {
          consignee: 'Hamburg Maritime Imports GmbH',
          destination: 'Eurogate Container Terminal Hamburg', // Location.name — must NOT cause false mismatch
          destinationCity: 'Hamburg',
          destinationCountry: 'DE',
        },
      });

      expect(results).toEqual([]);
    });

    it('matches destination via destinationUnLocode when present', () => {
      const invoice = makeInvoiceDoc({
        destination: field('DEHAM Port Terminal'),
      });

      const results = compareShipmentDocuments({
        documents: [invoice],
        shipment: {
          destinationCity: 'Hamburg',
          destinationCountry: 'DE',
          destinationUnLocode: 'DEHAM',
        },
      });

      expect(results).toEqual([]);
    });

    it('flags MEDIUM destination mismatch for "Rotterdam, Netherlands" vs destinationCity="Hamburg", destinationCountry="DE"', () => {
      const invoice = makeInvoiceDoc({
        destination: field('Rotterdam, Netherlands'),
      });

      const results = compareShipmentDocuments({
        documents: [invoice],
        shipment: {
          destinationCity: 'Hamburg',
          destinationCountry: 'DE',
        },
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        fieldName: 'destination',
        discrepancyType: 'MISMATCH',
        severity: 'MEDIUM',
        valueA: 'Rotterdam, Netherlands',
        valueShipment: 'Hamburg, DE',
      });
    });

    it('flags missing consignee (HIGH) and missing destination (MEDIUM) when values are absent', () => {
      const invoice = makeInvoiceDoc({
        consignee: field(null),
        destination: field(null),
      });

      const results = compareShipmentDocuments({
        documents: [invoice],
        shipment: {
          consignee: 'Hamburg Maritime Imports GmbH',
          destinationCity: 'Hamburg',
          destinationCountry: 'DE',
        },
      });

      expect(results).toHaveLength(2);
      const byField = Object.fromEntries(results.map((r) => [r.fieldName, r]));
      expect(byField.consignee).toMatchObject({
        fieldName: 'consignee',
        discrepancyType: 'MISSING',
        severity: 'HIGH',
      });
      expect(byField.destination).toMatchObject({
        fieldName: 'destination',
        discrepancyType: 'MISSING',
        severity: 'MEDIUM',
        valueShipment: 'Hamburg, DE',
      });
    });

    it('full mismatch pair (INV-2026-001 100u/1250kg + PKL-2026-001 120u/1254kg + SHP-MUM-HAM-001 Hamburg/DE) produces EXACTLY ONE discrepancy (quantity 100 vs 120, HIGH)', () => {
      const invoice = makeInvoiceDoc(
        {
          documentNumber: field('INV-2026-001'),
          shipmentReference: field('SHP-MUM-HAM-001'),
          exporter: field('Mumbai Textiles Export Pvt Ltd'),
          consignee: field('Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany'),
          destination: field('Hamburg (DEHAM), Germany'),
          quantity: field(100, 'Total Quantity: 100 units'),
          grossWeight: field(1250, 'Gross Weight: 1250 kg'),
          netWeight: field(1180, 'Net Weight: 1180 kg'),
          cargoDescription: field('Cotton Textiles Grade A'),
          currency: field('USD'),
          declaredValue: field(45000),
        },
        'doc-inv-2026-001',
      );
      const packingList = makePackingListDoc(
        {
          documentNumber: field('PKL-2026-001'),
          shipmentReference: field('SHP-MUM-HAM-001'),
          exporter: field('Mumbai Textiles Export Pvt Ltd'),
          consignee: field('Hamburg Maritime Imports GmbH, HafenCity, Hamburg, Germany'),
          quantity: field(120, 'Total Quantity: 120 units'),
          grossWeight: field(1254, 'Gross Weight: 1254 kg'), // 0.319% <= 0.5% tolerance
          netWeight: field(1180, 'Net Weight: 1180 kg'),
          cargoDescription: field('Cotton Textiles Grade A'),
        },
        'doc-pkl-2026-001',
      );

      const results = compareShipmentDocuments({
        documents: [invoice, packingList],
        shipment: {
          reference: 'SHP-MUM-HAM-001',
          consignee: 'Hamburg Maritime Imports GmbH',
          destination: 'Hamburg Port Warehouse',
          destinationCity: 'Hamburg',
          destinationCountry: 'DE',
        },
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        fieldName: 'quantity',
        discrepancyType: 'MISMATCH',
        severity: 'HIGH',
        valueA: '100',
        valueB: '120',
        documentIds: ['doc-inv-2026-001', 'doc-pkl-2026-001'],
      });
    });
  });
});

describe('OneShip DiscrepancyOrchestrator (idempotency & side effects)', () => {
  it('creates DocumentDiscrepancy, Issue, AuditLog, and ShipmentEvent ONLY ONCE across repeated runs', async () => {
    const storedDiscrepancies: any[] = [];
    const createdIssues: any[] = [];
    const createdAuditLogs: any[] = [];
    const createdShipmentEvents: any[] = [];

    const invoiceFields = makeInvoiceDoc({ quantity: field(100), grossWeight: field(1250) }).fields;
    const plFields = makePackingListDoc({ quantity: field(120), grossWeight: field(1254) }).fields;

    const txClient = {
      issue: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `issue-${createdIssues.length + 1}`, ...data };
          createdIssues.push(row);
          return row;
        }),
      },
      documentDiscrepancy: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `disc-${storedDiscrepancies.length + 1}`, ...data };
          storedDiscrepancies.push(row);
          return row;
        }),
      },
      auditLog: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `audit-${createdAuditLogs.length + 1}`, ...data };
          createdAuditLogs.push(row);
          return row;
        }),
      },
      shipmentEvent: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `evt-${createdShipmentEvents.length + 1}`, ...data };
          createdShipmentEvents.push(row);
          return row;
        }),
      },
    };

    const mockPrisma = {
      shipment: {
        findFirst: jest.fn(async () => ({
          id: 'ship-1',
          orgId: 'org-1',
          reference: 'SHP-2026-100',
          pickupDate: null,
          deliveryDate: null,
          customFieldValues: null,
          customer: { name: 'Pacific Retail Imports Inc' },
          origin: { name: 'Shenzhen Warehouse' },
          destination: { name: 'Port of Los Angeles' },
        })),
      },
      documentVersion: {
        findMany: jest.fn(async () => [
          {
            id: 'doc-inv-1',
            orgId: 'org-1',
            shipmentId: 'ship-1',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            uploadedByOrgId: 'org-supplier',
            extractionResults: [{ id: 'ext-1', fields: invoiceFields }],
          },
          {
            id: 'doc-pl-1',
            orgId: 'org-1',
            shipmentId: 'ship-1',
            documentType: 'PACKING_LIST',
            isLatest: true,
            uploadedByOrgId: 'org-supplier',
            extractionResults: [{ id: 'ext-2', fields: plFields }],
          },
        ]),
      },
      organization: {
        findUnique: jest.fn(async () => ({ name: 'Supplier Co Ltd' })),
      },
      documentDiscrepancy: {
        findMany: jest.fn(async () => [...storedDiscrepancies]),
        count: jest.fn(async () => storedDiscrepancies.filter((d) => d.reviewStatus === 'OPEN').length),
      },
      $transaction: jest.fn(async (fn: any) => fn(txClient)),
    } as unknown as PrismaClient;

    // First run: detects quantity mismatch and creates 1 discrepancy + 1 issue + 1 audit log + 1 timeline event
    const run1 = await runShipmentComparison(mockPrisma, {
      orgId: 'org-1',
      shipmentId: 'ship-1',
      triggeredBy: 'user-1',
      triggeredByOrgId: 'org-supplier',
    });

    expect(run1.created).toHaveLength(1);
    expect(run1.existingCount).toBe(0);
    expect(run1.totalOpen).toBe(1);
    expect(run1.created[0]).toMatchObject({
      fieldName: 'quantity',
      discrepancyType: 'MISMATCH',
      severity: 'HIGH',
      correctionTaskId: 'issue-1',
    });

    expect(createdIssues).toHaveLength(1);
    expect(createdIssues[0]).toMatchObject({
      orgId: 'org-1',
      title: '[OneShip Discrepancy] quantity mismatch on SHP-2026-100',
      status: 'open',
      priority: 'high',
      category: 'compliance',
      sourceEntityType: 'shipment',
      sourceEntityId: 'ship-1',
      assigneeName: 'Supplier Co Ltd',
    });
    expect(createdAuditLogs).toHaveLength(1);
    expect(createdAuditLogs[0]).toMatchObject({
      orgId: 'org-1',
      entityType: 'document_discrepancy',
      action: 'discrepancy.detected',
      userId: 'user-1',
    });
    expect(createdShipmentEvents).toHaveLength(1);
    expect(createdShipmentEvents[0]).toMatchObject({
      shipmentId: 'ship-1',
      eventType: 'oneship.discrepancy_detected',
      source: 'system',
    });

    // Second run: idempotent! Must NOT create duplicates
    const run2 = await runShipmentComparison(mockPrisma, {
      orgId: 'org-1',
      shipmentId: 'ship-1',
      triggeredBy: 'user-1',
      triggeredByOrgId: 'org-supplier',
    });

    expect(run2.created).toHaveLength(0);
    expect(run2.autoCorrected).toHaveLength(0);
    expect(run2.existingCount).toBe(1);
    expect(run2.totalOpen).toBe(1);
    expect(storedDiscrepancies).toHaveLength(1);
    expect(createdIssues).toHaveLength(1);
    expect(createdAuditLogs).toHaveLength(1);
    expect(createdShipmentEvents).toHaveLength(1);
  });

  it('leaves quantity discrepancy OPEN with zero duplicates on uncorrected Packing List v2 re-upload (120 units)', async () => {
    const storedDiscrepancies: any[] = [];
    const createdIssues: any[] = [];
    const createdAuditLogs: any[] = [];
    const createdShipmentEvents: any[] = [];

    const invoiceFields = makeInvoiceDoc({ quantity: field(100), grossWeight: field(1250) }).fields;
    let activePackingListVersion = {
      id: 'doc-pl-1',
      orgId: 'org-1',
      shipmentId: 'ship-1',
      documentType: 'PACKING_LIST',
      isLatest: true,
      uploadedByOrgId: 'org-supplier',
      extractionResults: [
        { id: 'ext-pl-1', fields: makePackingListDoc({ quantity: field(120), grossWeight: field(1254) }).fields },
      ],
    };

    const txClient = {
      issue: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `issue-${createdIssues.length + 1}`, ...data };
          createdIssues.push(row);
          return row;
        }),
        updateMany: jest.fn(async ({ where, data }) => {
          let count = 0;
          for (const issue of createdIssues) {
            if (issue.id === where.id && issue.orgId === where.orgId) {
              Object.assign(issue, data);
              count++;
            }
          }
          return { count };
        }),
      },
      documentDiscrepancy: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `disc-${storedDiscrepancies.length + 1}`, ...data };
          storedDiscrepancies.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }) => {
          const row = storedDiscrepancies.find((d) => d.id === where.id && d.orgId === where.orgId);
          Object.assign(row, data);
          return row;
        }),
      },
      auditLog: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `audit-${createdAuditLogs.length + 1}`, ...data };
          createdAuditLogs.push(row);
          return row;
        }),
      },
      shipmentEvent: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `evt-${createdShipmentEvents.length + 1}`, ...data };
          createdShipmentEvents.push(row);
          return row;
        }),
      },
    };

    const mockPrisma = {
      shipment: {
        findFirst: jest.fn(async () => ({
          id: 'ship-1',
          orgId: 'org-1',
          reference: 'SHP-2026-100',
          pickupDate: null,
          deliveryDate: null,
          customFieldValues: null,
          customer: { name: 'Pacific Retail Imports Inc' },
          origin: { name: 'Shenzhen Warehouse' },
          destination: { name: 'Port of Los Angeles' },
        })),
      },
      documentVersion: {
        findMany: jest.fn(async () => [
          {
            id: 'doc-inv-1',
            orgId: 'org-1',
            shipmentId: 'ship-1',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            uploadedByOrgId: 'org-supplier',
            extractionResults: [{ id: 'ext-inv-1', fields: invoiceFields }],
          },
          activePackingListVersion,
        ]),
      },
      organization: {
        findUnique: jest.fn(async () => ({ name: 'Supplier Co Ltd' })),
      },
      documentDiscrepancy: {
        findMany: jest.fn(async () => storedDiscrepancies.map((d) => ({ ...d }))),
        count: jest.fn(async () => storedDiscrepancies.filter((d) => d.reviewStatus === 'OPEN').length),
      },
      $transaction: jest.fn(async (fn: any) => fn(txClient)),
    } as unknown as PrismaClient;

    // Initial run: detects quantity mismatch (100 vs 120)
    const run1 = await runShipmentComparison(mockPrisma, {
      orgId: 'org-1',
      shipmentId: 'ship-1',
      triggeredBy: 'user-1',
      triggeredByOrgId: 'org-supplier',
    });
    expect(run1.created).toHaveLength(1);
    expect(run1.autoCorrected).toHaveLength(0);
    expect(run1.totalOpen).toBe(1);

    // Uncorrected Packing List v2 uploaded (new documentVersionId, still 120 units)
    activePackingListVersion = {
      id: 'doc-pl-2',
      orgId: 'org-1',
      shipmentId: 'ship-1',
      documentType: 'PACKING_LIST',
      isLatest: true,
      uploadedByOrgId: 'org-supplier',
      extractionResults: [
        { id: 'ext-pl-2', fields: makePackingListDoc({ quantity: field(120), grossWeight: field(1254) }).fields },
      ],
    };

    const run2 = await runShipmentComparison(mockPrisma, {
      orgId: 'org-1',
      shipmentId: 'ship-1',
      triggeredBy: 'user-2',
      triggeredByOrgId: 'org-supplier',
    });

    expect(run2.created).toHaveLength(0);
    expect(run2.autoCorrected).toHaveLength(0);
    expect(run2.existingCount).toBe(1);
    expect(run2.totalOpen).toBe(1);
    expect(storedDiscrepancies).toHaveLength(1);
    expect(storedDiscrepancies[0].reviewStatus).toBe('OPEN');
    expect(createdIssues).toHaveLength(1);
    expect(createdIssues[0].status).toBe('open');
  });

  it('auto-closes quantity discrepancy as CORRECTED, resolves linked Issue, and writes AuditLog + ShipmentEvent when corrected Packing List v2 (100 units) is uploaded', async () => {
    const storedDiscrepancies: any[] = [];
    const createdIssues: any[] = [];
    const createdAuditLogs: any[] = [];
    const createdShipmentEvents: any[] = [];

    const invoiceFields = makeInvoiceDoc({ quantity: field(100), grossWeight: field(1250) }).fields;
    let activePackingListVersion = {
      id: 'doc-pl-1',
      orgId: 'org-1',
      shipmentId: 'ship-1',
      documentType: 'PACKING_LIST',
      isLatest: true,
      uploadedByOrgId: 'org-supplier',
      extractionResults: [
        { id: 'ext-pl-1', fields: makePackingListDoc({ quantity: field(120), grossWeight: field(1254) }).fields },
      ],
    };

    const txClient = {
      issue: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `issue-${createdIssues.length + 1}`, ...data };
          createdIssues.push(row);
          return row;
        }),
        updateMany: jest.fn(async ({ where, data }) => {
          let count = 0;
          for (const issue of createdIssues) {
            if (issue.id === where.id && issue.orgId === where.orgId) {
              Object.assign(issue, data);
              count++;
            }
          }
          return { count };
        }),
      },
      documentDiscrepancy: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `disc-${storedDiscrepancies.length + 1}`, ...data };
          storedDiscrepancies.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }) => {
          const row = storedDiscrepancies.find((d) => d.id === where.id && d.orgId === where.orgId);
          Object.assign(row, data);
          return row;
        }),
      },
      auditLog: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `audit-${createdAuditLogs.length + 1}`, ...data };
          createdAuditLogs.push(row);
          return row;
        }),
      },
      shipmentEvent: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `evt-${createdShipmentEvents.length + 1}`, ...data };
          createdShipmentEvents.push(row);
          return row;
        }),
      },
    };

    const mockPrisma = {
      shipment: {
        findFirst: jest.fn(async () => ({
          id: 'ship-1',
          orgId: 'org-1',
          reference: 'SHP-2026-100',
          pickupDate: null,
          deliveryDate: null,
          customFieldValues: null,
          customer: { name: 'Pacific Retail Imports Inc' },
          origin: { name: 'Shenzhen Warehouse' },
          destination: { name: 'Port of Los Angeles' },
        })),
      },
      documentVersion: {
        findMany: jest.fn(async () => [
          {
            id: 'doc-inv-1',
            orgId: 'org-1',
            shipmentId: 'ship-1',
            documentType: 'COMMERCIAL_INVOICE',
            isLatest: true,
            uploadedByOrgId: 'org-supplier',
            extractionResults: [{ id: 'ext-inv-1', fields: invoiceFields }],
          },
          activePackingListVersion,
        ]),
      },
      organization: {
        findUnique: jest.fn(async () => ({ name: 'Supplier Co Ltd' })),
      },
      documentDiscrepancy: {
        findMany: jest.fn(async () => storedDiscrepancies.map((d) => ({ ...d }))),
        count: jest.fn(async () => storedDiscrepancies.filter((d) => d.reviewStatus === 'OPEN').length),
      },
      $transaction: jest.fn(async (fn: any) => fn(txClient)),
    } as unknown as PrismaClient;

    // Step 1: initial mismatch (100 vs 120)
    const run1 = await runShipmentComparison(mockPrisma, {
      orgId: 'org-1',
      shipmentId: 'ship-1',
      triggeredBy: 'user-1',
      triggeredByOrgId: 'org-supplier',
    });
    expect(run1.created).toHaveLength(1);
    expect(run1.totalOpen).toBe(1);

    // Step 2: corrected Packing List v2 uploaded (100 units)
    activePackingListVersion = {
      id: 'doc-pl-2',
      orgId: 'org-1',
      shipmentId: 'ship-1',
      documentType: 'PACKING_LIST',
      isLatest: true,
      uploadedByOrgId: 'org-supplier',
      extractionResults: [
        { id: 'ext-pl-2', fields: makePackingListDoc({ quantity: field(100), grossWeight: field(1250) }).fields },
      ],
    };

    const run2 = await runShipmentComparison(mockPrisma, {
      orgId: 'org-1',
      shipmentId: 'ship-1',
      triggeredBy: 'user-2',
      triggeredByOrgId: 'org-supplier',
    });

    expect(run2.created).toHaveLength(0);
    expect(run2.autoCorrected).toHaveLength(1);
    expect(run2.autoCorrected[0]).toMatchObject({
      id: 'disc-1',
      fieldName: 'quantity',
      discrepancyType: 'MISMATCH',
      correctionTaskId: 'issue-1',
    });
    expect(run2.existingCount).toBe(0);
    expect(run2.totalOpen).toBe(0);

    // Verify DocumentDiscrepancy updated to CORRECTED
    expect(storedDiscrepancies[0]).toMatchObject({
      id: 'disc-1',
      reviewStatus: 'CORRECTED',
      resolvedBy: 'user-2',
    });
    expect(storedDiscrepancies[0].resolvedAt).toBeInstanceOf(Date);

    // Verify linked Issue resolved
    expect(createdIssues[0]).toMatchObject({
      id: 'issue-1',
      status: 'resolved',
      resolvedBy: 'user-2',
      resolution: 'Auto-resolved after corrected document version upload',
    });
    expect(createdIssues[0].resolvedAt).toBeInstanceOf(Date);

    // Verify AuditLog entry
    const autoAudit = createdAuditLogs.find((a) => a.action === 'discrepancy.auto_corrected');
    expect(autoAudit).toBeDefined();
    expect(autoAudit).toMatchObject({
      orgId: 'org-1',
      entityType: 'document_discrepancy',
      entityId: 'disc-1',
      action: 'discrepancy.auto_corrected',
      userId: 'user-2',
    });

    // Verify ShipmentEvent entry
    const autoEvent = createdShipmentEvents.find((e) => e.eventType === 'oneship.discrepancy_resolved');
    expect(autoEvent).toBeDefined();
    expect(autoEvent).toMatchObject({
      shipmentId: 'ship-1',
      eventType: 'oneship.discrepancy_resolved',
      source: 'system',
      rawPayload: {
        discrepancyId: 'disc-1',
        fieldName: 'quantity',
        reviewStatus: 'CORRECTED',
        correctionTaskId: 'issue-1',
        autoResolved: true,
      },
    });
  });

  it('detects unit mismatch (MEDIUM) when Invoice & Packing List quantities match numerically but units differ', () => {
    const invoice = makeInvoiceDoc({
      quantity: field(100),
      unit: field('units'),
    });
    const packingList = makePackingListDoc({
      quantity: field(100),
      unit: field('cartons'),
    });

    const result = compareShipmentDocuments({
      documents: [invoice, packingList],
    });

    const unitDisc = result.find((d) => d.fieldName === 'unit');
    expect(unitDisc).toBeDefined();
    expect(unitDisc).toMatchObject({
      fieldName: 'unit',
      discrepancyType: 'MISMATCH',
      severity: 'MEDIUM',
      valueA: 'units',
      valueB: 'cartons',
    });

    // Normalized synonyms (pcs vs units, ctn vs boxes) should NOT flag a mismatch
    const matchingResult = compareShipmentDocuments({
      documents: [
        makeInvoiceDoc({ quantity: field(100), unit: field('pcs') }),
        makePackingListDoc({ quantity: field(100), unit: field('EACH') }),
      ],
    });
    expect(matchingResult.find((d) => d.fieldName === 'unit')).toBeUndefined();
  });

  it('detects countryOfOrigin conflict (MEDIUM) against shipment originCountry using ISO-2 <-> full country name normalization', () => {
    const invoiceConflict = makeInvoiceDoc({
      countryOfOrigin: field('China'),
    });
    const packingConflict = makePackingListDoc({
      countryOfOrigin: field('DE'),
    });

    const conflictResult = compareShipmentDocuments({
      documents: [invoiceConflict, packingConflict],
      shipment: {
        originCountry: 'IN',
      },
    });

    const originConflicts = conflictResult.filter((d) => d.fieldName === 'countryOfOrigin');
    expect(originConflicts).toHaveLength(2);
    for (const disc of originConflicts) {
      expect(disc.discrepancyType).toBe('MISMATCH');
      expect(disc.severity).toBe('MEDIUM');
      expect(disc.valueShipment).toBe('IN');
    }

    // ISO-2 'IN' vs full name 'India' should match with no discrepancy
    const matchingResult = compareShipmentDocuments({
      documents: [
        makeInvoiceDoc({ countryOfOrigin: field('India') }),
        makePackingListDoc({ countryOfOrigin: field('IN') }),
      ],
      shipment: {
        originCountry: 'India',
      },
    });
    expect(matchingResult.find((d) => d.fieldName === 'countryOfOrigin')).toBeUndefined();
  });

  it('detects Invoice vs Packing List currency mismatch (HIGH) using normalized ISO-4217 codes', () => {
    const invoice = makeInvoiceDoc({
      currency: field('USD'),
    });
    const packingList = makePackingListDoc({
      currency: field('EUR'),
    });

    const result = compareShipmentDocuments({
      documents: [invoice, packingList],
    });

    const currencyDisc = result.find((d) => d.fieldName === 'currency');
    expect(currencyDisc).toBeDefined();
    expect(currencyDisc).toMatchObject({
      fieldName: 'currency',
      discrepancyType: 'MISMATCH',
      severity: 'HIGH',
      valueA: 'USD',
      valueB: 'EUR',
    });

    // Normalized case/whitespace match should not flag a discrepancy
    const matchingResult = compareShipmentDocuments({
      documents: [
        makeInvoiceDoc({ currency: field('usd') }),
        makePackingListDoc({ currency: field(' USD ') }),
      ],
    });
    expect(matchingResult.find((d) => d.fieldName === 'currency')).toBeUndefined();
  });
});
