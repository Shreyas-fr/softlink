import Fastify from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  buildShipmentDigitalTwin,
  canonicalizeValue,
  computeTwinStructuralDiff,
  DigitalTwinRoleError,
  redactTwinForRole,
  TWIN_SCHEMA_VERSION,
  type TwinBuilderInput,
} from '../../services/docIntelligence/digitalTwin/DigitalTwinBuilder';
import {
  ONESHIP_TWIN_EVENT_CATALOG,
  ONESHIP_TWIN_EVENT_TYPES,
} from '../../services/docIntelligence/digitalTwin/eventContracts';
import {
  detectStaleProjection,
  DigitalTwinConcurrencyError,
  reconcileShipmentDigitalTwin,
} from '../../services/docIntelligence/digitalTwin/DigitalTwinService';
import { oneshipDigitalTwinRoutes } from '../../routes/oneshipDigitalTwin';
import { resetOneShipApiRateLimitStore } from '../../services/docIntelligence/rateLimiter';

const OWNER_ORG = '11111111-1111-4111-8111-111111111111';
const EXPORTER_ORG = '22222222-2222-4222-8222-222222222222';
const FORWARDER_ORG = '33333333-3333-4333-8333-333333333333';
const BROKER_ORG = '44444444-4444-4444-8444-444444444444';
const TRANSPORTER_ORG = '55555555-5555-4555-8555-555555555555';
const REVOKED_ORG = '66666666-6666-4666-8666-666666666666';
const OUTSIDER_ORG = '77777777-7777-4777-8777-777777777777';
const SHIPMENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_ID = '99999999-9999-4999-8999-999999999991';

function makeBaseInput(overrides: Partial<TwinBuilderInput> = {}): TwinBuilderInput {
  return {
    shipment: {
      id: SHIPMENT_ID,
      orgId: OWNER_ORG,
      reference: 'SHP-MUM-HAM-001',
      status: 'in_transit',
      createdAt: '2026-11-28T08:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
      trackingNumber: 'FWD-1024',
      origin: { name: 'Nhava Sheva', city: 'Mumbai', country: 'India' },
      destination: { name: 'Port of Hamburg', city: 'Hamburg', country: 'Germany' },
    },
    ownerOrgName: 'Mumbai Exports Ltd',
    externalReferences: [
      { id: 'ref-1', refType: 'FORWARDER_REF', refValue: 'FWD-1024', source: 'user', createdAt: '2026-11-28T08:05:00.000Z' },
    ],
    partners: [
      {
        id: 'p-1',
        partnerOrgId: BROKER_ORG,
        partnerOrgName: 'Hamburg Customs GmbH',
        partnerRole: 'CUSTOMS_BROKER',
        status: 'ACCEPTED',
        invitedEmail: 'broker@oneship.demo',
        acceptedAt: '2026-11-28T09:00:00.000Z',
        createdAt: '2026-11-28T08:30:00.000Z',
        updatedAt: '2026-11-28T09:00:00.000Z',
      },
      {
        id: 'p-2',
        partnerOrgId: TRANSPORTER_ORG,
        partnerOrgName: 'EuroTrans Freight',
        partnerRole: 'TRANSPORTER',
        status: 'ACCEPTED',
        invitedEmail: 'transporter@oneship.demo',
        acceptedAt: '2026-11-28T09:10:00.000Z',
        createdAt: '2026-11-28T08:35:00.000Z',
        updatedAt: '2026-11-28T09:10:00.000Z',
      },
    ],
    authorizedUsers: [
      { id: USER_ID, organizationId: OWNER_ORG, email: 'exporter@oneship.demo', firstName: 'Priya', lastName: 'Sharma' },
    ],
    documentVersions: [
      {
        id: 'doc-ci-v1',
        documentGroupId: 'grp-ci',
        documentType: 'COMMERCIAL_INVOICE',
        version: 1,
        isLatest: true,
        uploadedByOrgId: OWNER_ORG,
        uploadedBy: USER_ID,
        approvalStatus: 'UNVERIFIED',
        approvedBy: null,
        approvedAt: null,
        createdAt: '2026-11-29T09:00:00.000Z',
        updatedAt: '2026-11-29T09:05:00.000Z',
        fileName: 'commercial_invoice.pdf',
        sha256: 'a'.repeat(64),
        latestJobStatus: 'COMPLETED',
        extraction: {
          id: 'ex-1',
          schemaVersion: 'logistics-v1',
          fields: {
            currency: 'USD',
            declaredValue: 48500.5,
            grossWeight: 1200,
            netWeight: 1050,
            hsCode: '8471.30',
          },
          warnings: [],
          model: 'qwen2.5:7b',
          isCachedFallback: false,
          verificationStatus: 'UNVERIFIED',
          verifiedBy: null,
          verifiedAt: null,
          updatedAt: '2026-11-29T09:05:00.000Z',
        },
      },
    ],
    discrepancies: [
      {
        id: 'disc-1',
        documentIds: ['doc-ci-v1', 'doc-pl-v1'],
        fieldName: 'declaredValue',
        discrepancyType: 'VALUE_MISMATCH',
        valueA: '48500.50',
        valueB: '49000.00',
        valueShipment: null,
        severity: 'HIGH',
        explanation: 'Declared value mismatch',
        recommendedAction: 'Upload corrected invoice',
        reviewStatus: 'OPEN',
        correctionTaskId: 'task-1',
        resolvedBy: null,
        resolvedAt: null,
        createdAt: '2026-11-29T09:10:00.000Z',
        updatedAt: '2026-11-29T09:10:00.000Z',
      },
    ],
    tasks: [
      {
        id: 'task-1',
        title: 'Resolve declared value discrepancy',
        status: 'open',
        priority: 'high',
        assigneeName: 'Priya Sharma',
        dueDate: '2026-12-01T12:00:00.000Z',
        createdAt: '2026-11-29T09:11:00.000Z',
        updatedAt: '2026-11-29T09:11:00.000Z',
      },
    ],
    complianceSnapshots: [],
    complianceOverrides: [],
    events: [
      {
        id: 'evt-1',
        eventType: 'DEPARTED',
        description: 'Vessel departed Mumbai',
        source: 'system',
        eventTime: '2026-11-29T06:00:00.000Z',
      },
    ],
    integrationEvents: [],
    auditLogs: [
      {
        id: 'aud-1',
        action: 'document.uploaded',
        entityType: 'document_version',
        entityId: 'doc-ci-v1',
        userId: USER_ID,
        createdAt: '2026-11-29T09:00:00.000Z',
      },
    ],
    asOfDate: new Date('2026-11-29T12:00:00.000Z'),
    ...overrides,
  };
}

describe('OneShip Phase 5 Stage 1 — Shipment Digital Twin Core', () => {
  describe('1. Pure DigitalTwinBuilder (Determinism, Provenance, Conflicts, Unverified AI)', () => {
    it('produces identical canonical state and SHA-256 hash regardless of input array/property ordering', () => {
      const a = makeBaseInput();
      const b = makeBaseInput({
        partners: [...a.partners].reverse(),
        documentVersions: [
          {
            ...a.documentVersions[0],
            extraction: {
              ...a.documentVersions[0].extraction!,
              // Reversed key order + -0 / float formatting
              fields: {
                hsCode: '8471.30',
                netWeight: 1050.0,
                grossWeight: 1200.0,
                declaredValue: 48500.5,
                currency: 'USD',
              },
            },
          },
        ],
      });

      const builtA = buildShipmentDigitalTwin(a);
      const builtB = buildShipmentDigitalTwin(b);

      expect(builtA.payload.twinSchemaVersion).toBe(TWIN_SCHEMA_VERSION);
      expect(builtA.stateHashSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(builtA.stateHashSha256).toBe(builtB.stateHashSha256);
      expect(JSON.stringify(canonicalizeValue(builtA.payload))).toBe(
        JSON.stringify(canonicalizeValue(builtB.payload)),
      );
    });

    it('tags explicit provenance across all 10 domains and distinguishes AI_UNVERIFIED vs HUMAN_VERIFIED', () => {
      const unverified = buildShipmentDigitalTwin(makeBaseInput());
      expect(unverified.payload.identity.provenance.dataClass).toBe('AUTHORITATIVE_TMS');
      expect(unverified.payload.extractions.provenance.dataClass).toBe('AI_GENERATED');
      expect(unverified.payload.extractions.records[0].dataOrigin).toBe('AI_UNVERIFIED');
      expect(unverified.payload.extractions.aiUnverifiedCount).toBe(1);
      expect(unverified.payload.extractions.humanVerifiedCount).toBe(0);

      const verifiedInput = makeBaseInput();
      verifiedInput.documentVersions[0].approvalStatus = 'APPROVED';
      verifiedInput.documentVersions[0].extraction!.verificationStatus = 'VERIFIED';
      verifiedInput.documentVersions[0].extraction!.verifiedBy = USER_ID;
      verifiedInput.documentVersions[0].extraction!.verifiedAt = '2026-11-29T10:00:00.000Z';

      const verified = buildShipmentDigitalTwin(verifiedInput);
      expect(verified.payload.extractions.provenance.dataClass).toBe('HUMAN_VERIFIED');
      expect(verified.payload.extractions.records[0].dataOrigin).toBe('HUMAN_VERIFIED');
      expect(verified.payload.extractions.humanVerifiedCount).toBe(1);
    });

    it('handles missing records cleanly without crashing', () => {
      const empty = buildShipmentDigitalTwin(
        makeBaseInput({
          externalReferences: [],
          partners: [],
          authorizedUsers: [],
          documentVersions: [],
          discrepancies: [],
          tasks: [],
          complianceSnapshots: [],
          complianceOverrides: [],
          events: [],
          integrationEvents: [],
          auditLogs: [],
        }),
      );

      expect(empty.payload.documents.activeCount).toBe(0);
      expect(empty.payload.documents.provenance.verificationStatus).toBe('MISSING');
      expect(empty.payload.extractions.provenance.verificationStatus).toBe('MISSING');
      expect(empty.payload.milestonesAndEvents.conflictStatus).toBe('NONE');
    });

    it('detects milestone conflicts without overriding authoritative Shipment.status', () => {
      const input = makeBaseInput({
        shipment: {
          ...makeBaseInput().shipment,
          status: 'booked', // Authoritative status is still booked!
        },
        events: [
          {
            id: 'evt-dep',
            eventType: 'DEPARTED',
            description: 'Departed Mumbai',
            source: 'system',
            eventTime: '2026-11-29T10:00:00.000Z',
          },
          {
            id: 'evt-del-webhook',
            eventType: 'DELIVERED',
            description: 'Simulated transporter webhook reported DELIVERED',
            source: 'webhook',
            eventTime: '2026-11-29T08:00:00.000Z', // Earlier than DEPARTED AND conflicts with booked!
          },
          {
            id: 'evt-dep-webhook',
            eventType: 'DEPARTED',
            description: 'Webhook reported different departure time',
            source: 'webhook',
            eventTime: '2026-11-29T15:00:00.000Z', // 5h apart from system DEPARTED
          },
        ],
      });

      const built = buildShipmentDigitalTwin(input);
      // Authoritative shipment status MUST remain 'booked'
      expect(built.payload.identity.status).toBe('booked');
      expect(built.payload.milestonesAndEvents.conflictStatus).toBe('CONFLICTS_DETECTED');
      const types = built.payload.milestonesAndEvents.conflicts.map((c) => c.conflictType);
      expect(types).toContain('OUT_OF_ORDER_MILESTONE');
      expect(types).toContain('EXTERNAL_VS_AUTHORITATIVE_MISMATCH');
      expect(types).toContain('CONFLICTING_MILESTONE_TIMESTAMPS');
      // Both conflicting evidence records preserved
      expect(built.payload.milestonesAndEvents.conflicts[0].evidence).toHaveLength(2);
    });

    it('defines complete Stage 2 event contracts without emitting events in Stage 1', () => {
      expect(Object.keys(ONESHIP_TWIN_EVENT_TYPES).length).toBe(ONESHIP_TWIN_EVENT_CATALOG.length);
      for (const spec of ONESHIP_TWIN_EVENT_CATALOG) {
        expect(spec.eventName.startsWith('oneship.')).toBe(true);
        expect(spec.idempotencyStrategy.length).toBeGreaterThan(10);
      }
    });
  });

  describe('2. Request-Time Role Redaction (Fail-Closed)', () => {
    it('allows full commercial visibility for OWNER/EXPORTER/FREIGHT_FORWARDER/CUSTOMS_BROKER, redacts for TRANSPORTER/VIEWER, and fails closed on unknown roles', () => {
      const canonical = buildShipmentDigitalTwin(makeBaseInput()).payload;

      for (const fullRole of ['OWNER', 'EXPORTER', 'FREIGHT_FORWARDER', 'CUSTOMS_BROKER']) {
        const res = redactTwinForRole(canonical, fullRole);
        expect(res.redactionApplied).toBe(false);
        expect(res.twin.extractions.records[0].fields.declaredValue).toBe(48500.5);
        expect(res.twin.extractions.records[0].fields.currency).toBe('USD');
        expect(res.twin.discrepancies.items[0].valueA).toBe('48500.50');
      }

      for (const restrictedRole of ['TRANSPORTER', 'VIEWER']) {
        const res = redactTwinForRole(canonical, restrictedRole);
        expect(res.redactionApplied).toBe(true);
        expect(res.twin.extractions.records[0].fields.declaredValue).toBe('[REDACTED_BY_ROLE]');
        expect(res.twin.extractions.records[0].fields.currency).toBe('[REDACTED_BY_ROLE]');
        // Operational fields like grossWeight remain visible
        expect(res.twin.extractions.records[0].fields.grossWeight).toBe(1200);
        expect(res.twin.discrepancies.items[0].valueA).toBe('[REDACTED_BY_ROLE]');
      }

      // F-3: Raw personal emails MUST NOT exist in canonical checkpoint payload (even when user names are missing)
      const noNameInput = makeBaseInput({
        authorizedUsers: [
          { id: USER_ID, organizationId: OWNER_ORG, email: 'secret.person@oneship.demo', firstName: null, lastName: null },
        ],
      });
      const canonicalNoPii = buildShipmentDigitalTwin(noNameInput).payload;
      const serialized = JSON.stringify(canonicalNoPii);
      expect(serialized).not.toContain('secret.person@oneship.demo');
      expect(serialized).not.toContain('broker@oneship.demo');
      expect(serialized).not.toContain('transporter@oneship.demo');
      expect(canonicalNoPii.participants.authorizedUsers[0]).toEqual({ id: USER_ID, organizationId: OWNER_ORG });
      expect(canonicalNoPii.participants.partners[0].hasInvitedEmail).toBe(true);

      // F-2: Recursive redaction for nested objects, lineItems arrays, snake_case & hyphenated commercial keys
      const nestedInput = makeBaseInput();
      nestedInput.documentVersions[0].extraction!.fields = {
        grossWeight: 1200,
        pricing: { declared_value: 52000, invoice_currency: 'EUR', freight_charges: 800 },
        lineItems: [
          { sku: 'VALVE-1', quantity: 10, unitPrice: 500, 'total-amount': 5000, 'unit-price': 500 },
        ],
      };
      nestedInput.discrepancies[0].fieldName = 'declared_value';
      const nestedCanonical = buildShipmentDigitalTwin(nestedInput).payload;
      const redactedNested = redactTwinForRole(nestedCanonical, 'TRANSPORTER');
      const f = redactedNested.twin.extractions.records[0].fields as any;
      expect(f.grossWeight).toBe(1200);
      expect(f.pricing.declared_value).toBe('[REDACTED_BY_ROLE]');
      expect(f.pricing.invoice_currency).toBe('[REDACTED_BY_ROLE]');
      expect(f.pricing.freight_charges).toBe('[REDACTED_BY_ROLE]');
      expect(f.lineItems[0].sku).toBe('VALVE-1');
      expect(f.lineItems[0].quantity).toBe(10);
      expect(f.lineItems[0].unitPrice).toBe('[REDACTED_BY_ROLE]');
      expect(f.lineItems[0]['total-amount']).toBe('[REDACTED_BY_ROLE]');
      expect(f.lineItems[0]['unit-price']).toBe('[REDACTED_BY_ROLE]');
      expect(redactedNested.twin.discrepancies.items[0].valueA).toBe('[REDACTED_BY_ROLE]');
      // Canonical object remains unredacted
      expect((nestedCanonical.extractions.records[0].fields as any).pricing.declared_value).toBe(52000);

      // Canonical object was NEVER mutated
      expect(canonical.extractions.records[0].fields.declaredValue).toBe(48500.5);

      // Unknown role fails closed (403)
      expect(() => redactTwinForRole(canonical, 'SUPER_ADMIN_UNKNOWN')).toThrow(DigitalTwinRoleError);
      expect(() => redactTwinForRole(canonical, '')).toThrow(DigitalTwinRoleError);
    });
  });

  describe('3. Concurrency, Checkpoints, Reconciliation, Diff & Security HTTP Routes', () => {
    function buildTwinApp(callerOrgId: string, initialShipmentUpdatedAt = '2026-11-29T10:00:00.000Z') {
      const db = {
        shipmentUpdatedAt: new Date(initialShipmentUpdatedAt),
        shipmentStatus: 'in_transit',
        twinState: null as any,
        checkpoints: [] as any[],
        auditLogs: [] as any[],
        failNextTx: false,
      };

      const partners = [
        { id: 'p-exp', shipmentId: SHIPMENT_ID, partnerOrgId: EXPORTER_ORG, partnerRole: 'EXPORTER', status: 'ACCEPTED', invitedEmail: 'exp@test.io', acceptedAt: new Date('2026-11-28T09:00:00Z'), createdAt: new Date('2026-11-28T08:00:00Z'), updatedAt: new Date('2026-11-28T09:00:00Z') },
        { id: 'p-fwd', shipmentId: SHIPMENT_ID, partnerOrgId: FORWARDER_ORG, partnerRole: 'FREIGHT_FORWARDER', status: 'ACCEPTED', invitedEmail: 'fwd@test.io', acceptedAt: new Date('2026-11-28T09:00:00Z'), createdAt: new Date('2026-11-28T08:00:00Z'), updatedAt: new Date('2026-11-28T09:00:00Z') },
        { id: 'p-brk', shipmentId: SHIPMENT_ID, partnerOrgId: BROKER_ORG, partnerRole: 'CUSTOMS_BROKER', status: 'ACCEPTED', invitedEmail: 'brk@test.io', acceptedAt: new Date('2026-11-28T09:00:00Z'), createdAt: new Date('2026-11-28T08:00:00Z'), updatedAt: new Date('2026-11-28T09:00:00Z') },
        { id: 'p-trn', shipmentId: SHIPMENT_ID, partnerOrgId: TRANSPORTER_ORG, partnerRole: 'TRANSPORTER', status: 'ACCEPTED', invitedEmail: 'trn@test.io', acceptedAt: new Date('2026-11-28T09:00:00Z'), createdAt: new Date('2026-11-28T08:00:00Z'), updatedAt: new Date('2026-11-28T09:00:00Z') },
        { id: 'p-rev', shipmentId: SHIPMENT_ID, partnerOrgId: REVOKED_ORG, partnerRole: 'EXPORTER', status: 'REVOKED', invitedEmail: 'rev@test.io', acceptedAt: null, createdAt: new Date('2026-11-28T08:00:00Z'), updatedAt: new Date('2026-11-28T09:00:00Z') },
      ];

      const prismaOps: any = {
        shipment: {
          findFirst: jest.fn(async ({ where }: any) => {
            if (where.id !== SHIPMENT_ID) return null;
            if (where.orgId && where.orgId !== OWNER_ORG) return null;
            if (Array.isArray(where.OR)) {
              const allowed = where.OR.some((clause: any) => {
                if (clause.orgId === OWNER_ORG) return true;
                if (clause.partners?.some) {
                  return partners.some(
                    (p) =>
                      p.partnerOrgId === clause.partners.some.partnerOrgId &&
                      (!clause.partners.some.status || p.status === clause.partners.some.status),
                  );
                }
                return false;
              });
              if (!allowed) return null;
            }
            return {
              id: SHIPMENT_ID,
              orgId: OWNER_ORG,
              reference: 'SHP-MUM-HAM-001',
              status: db.shipmentStatus,
              createdAt: new Date('2026-11-28T08:00:00Z'),
              updatedAt: db.shipmentUpdatedAt,
              pickupDate: null,
              deliveryDate: null,
              trackingNumber: 'FWD-1024',
              origin: { name: 'Nhava Sheva', city: 'Mumbai', country: 'India' },
              destination: { name: 'Hamburg', city: 'Hamburg', country: 'Germany' },
              externalReferences: [],
              partners,
            };
          }),
        },
        organization: {
          findMany: jest.fn(async () => [{ id: OWNER_ORG, name: 'Mumbai Exports Ltd' }]),
        },
        user: {
          findMany: jest.fn(async () => [
            { id: USER_ID, organizationId: OWNER_ORG, email: 'exporter@oneship.demo', firstName: 'Priya', lastName: 'Sharma' },
          ]),
        },
        documentVersion: {
          findMany: jest.fn(async () => [
            {
              id: 'doc-ci-v1',
              documentGroupId: 'grp-ci',
              documentType: 'COMMERCIAL_INVOICE',
              version: 1,
              isLatest: true,
              uploadedByOrgId: OWNER_ORG,
              uploadedBy: USER_ID,
              approvalStatus: 'UNVERIFIED',
              approvedBy: null,
              approvedAt: null,
              createdAt: new Date('2026-11-29T09:00:00Z'),
              updatedAt: new Date('2026-11-29T09:05:00Z'),
              attachment: { fileName: 'ci.pdf', description: `OneShip COMMERCIAL_INVOICE | sha256:${'a'.repeat(64)}` },
              processingJobs: [{ status: 'COMPLETED' }],
              extractionResults: [
                {
                  id: 'ex-1',
                  schemaVersion: 'logistics-v1',
                  fields: { currency: 'USD', declaredValue: 48500.5, grossWeight: 1200, hsCode: '8471.30' },
                  warnings: [],
                  model: 'qwen2.5:7b',
                  isCachedFallback: false,
                  verificationStatus: 'UNVERIFIED',
                  verifiedBy: null,
                  verifiedAt: null,
                  updatedAt: new Date('2026-11-29T09:05:00Z'),
                },
              ],
            },
          ]),
          findFirst: jest.fn(async () => ({ updatedAt: new Date('2026-11-29T09:05:00Z') })),
        },
        documentDiscrepancy: {
          findMany: jest.fn(async () => []),
          findFirst: jest.fn(async () => null),
        },
        issue: {
          findMany: jest.fn(async () => []),
          findFirst: jest.fn(async () => null),
        },
        shipmentComplianceSnapshot: {
          findMany: jest.fn(async () => []),
          findFirst: jest.fn(async () => null),
        },
        complianceFindingOverride: {
          findMany: jest.fn(async () => []),
          findFirst: jest.fn(async () => null),
        },
        shipmentEvent: {
          findMany: jest.fn(async () => []),
          findFirst: jest.fn(async () => null),
        },
        integrationEvent: {
          findMany: jest.fn(async () => []),
        },
        auditLog: {
          findMany: jest.fn(async () => []),
          create: jest.fn(async ({ data }: any) => {
            db.auditLogs.push(data);
            return { id: `aud-${db.auditLogs.length}`, ...data };
          }),
        },
        shipmentDigitalTwinState: {
          findFirst: jest.fn(async ({ where }: any) => {
            if (!db.twinState) return null;
            if (db.twinState.shipmentId !== where.shipmentId || db.twinState.orgId !== where.orgId) return null;
            return { ...db.twinState };
          }),
          create: jest.fn(async ({ data }: any) => {
            if (db.failNextTx) {
              db.failNextTx = false;
              throw new Error('Simulated transient DB error');
            }
            if (db.twinState) {
              const err: any = new Error('Unique constraint failed');
              err.code = 'P2002';
              throw err;
            }
            db.twinState = { ...data, createdAt: new Date(), updatedAt: new Date() };
            return { ...db.twinState };
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (!db.twinState) return { count: 0 };
            if (db.twinState.shipmentId !== where.shipmentId || db.twinState.orgId !== where.orgId) return { count: 0 };
            if (where.twinVersion !== undefined && db.twinState.twinVersion !== where.twinVersion) return { count: 0 };
            db.twinState = { ...db.twinState, ...data, updatedAt: new Date() };
            return { count: 1 };
          }),
        },
        shipmentTwinCheckpoint: {
          create: jest.fn(async ({ data }: any) => {
            if (db.checkpoints.some((c) => c.shipmentId === data.shipmentId && c.twinVersion === data.twinVersion)) {
              const err: any = new Error('Duplicate checkpoint (shipmentId, twinVersion)');
              err.code = 'P2002';
              throw err;
            }
            const row = { id: `cp-${db.checkpoints.length + 1}`, createdAt: new Date(), ...data };
            db.checkpoints.push(row);
            return row;
          }),
          findMany: jest.fn(async ({ where, take }: any) => {
            const filtered = db.checkpoints
              .filter(
                (c) =>
                  c.orgId === where.orgId &&
                  c.shipmentId === where.shipmentId &&
                  (where.twinVersion?.lt === undefined || c.twinVersion < where.twinVersion.lt),
              )
              .sort((a, b) => b.twinVersion - a.twinVersion);
            return take ? filtered.slice(0, take) : filtered;
          }),
          findFirst: jest.fn(async ({ where }: any) => {
            return (
              db.checkpoints.find(
                (c) =>
                  c.orgId === where.orgId &&
                  c.shipmentId === where.shipmentId &&
                  c.twinVersion === where.twinVersion,
              ) ?? null
            );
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
          email: 'user@oneship.test',
          roles: ['user'],
          permissions: ['*'],
          organizationId: callerOrgId,
        };
      });
      app.register(oneshipDigitalTwinRoutes);

      return { app, db, mockPrisma, prismaOps };
    }

    beforeEach(() => {
      resetOneShipApiRateLimitStore();
    });

    it('lazy-builds v1, detects staleness on missed events, reconciles idempotently, supports pagination & diff, and recovers from partial failure', async () => {
      const { app, db } = buildTwinApp(OWNER_ORG);
      await app.ready();

      // Partial failure on first lazy build -> retry succeeds cleanly without leaving corrupt state
      db.failNextTx = true;
      const failedFirst = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` });
      expect(failedFirst.statusCode).toBe(500);
      expect(db.twinState).toBeNull();
      expect(db.checkpoints).toHaveLength(0);

      // Lazy build succeeds -> v1 + checkpoint v1
      const get1 = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` });
      expect(get1.statusCode).toBe(200);
      expect(get1.json().data.twinVersion).toBe(1);
      expect(get1.json().data.isStale).toBe(false);
      expect(get1.json().data.projectedAt).toBeTruthy();
      expect(get1.json().data.lastSourceUpdatedAt).toBeTruthy();
      expect(db.checkpoints).toHaveLength(1);

      // Repeated reconciliation with unchanged state -> idempotent no-op (no duplicate checkpoint!)
      const idempRes = await app.inject({ method: 'POST', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` });
      expect(idempRes.statusCode).toBe(200);
      expect(idempRes.json().data.idempotentNoOp).toBe(true);
      expect(idempRes.json().data.createdCheckpoint).toBe(false);
      expect(idempRes.json().data.twinVersion).toBe(1);
      expect(db.checkpoints).toHaveLength(1);

      // Simulate missed event: authoritative Shipment updates directly -> GET /twin detects isStale: true
      db.shipmentStatus = 'delivered';
      db.shipmentUpdatedAt = new Date('2026-11-30T10:00:00.000Z');
      const staleGet = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` });
      expect(staleGet.statusCode).toBe(200);
      expect(staleGet.json().data.isStale).toBe(true);

      // Reconcile recovers missed event -> v2 + checkpoint v2 (v1 checkpoint preserved immutably!)
      const rec2 = await app.inject({ method: 'POST', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` });
      expect(rec2.statusCode).toBe(200);
      expect(rec2.json().data.twinVersion).toBe(2);
      expect(rec2.json().data.createdCheckpoint).toBe(true);
      expect(db.checkpoints).toHaveLength(2);
      expect(db.checkpoints[0].stateJson.identity.status).toBe('in_transit'); // v1 untouched!
      expect(db.checkpoints[1].stateJson.identity.status).toBe('delivered');

      // Cursor pagination (limit=1 -> v2, then cursor=2 -> v1)
      const page1 = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints?limit=1` });
      expect(page1.statusCode).toBe(200);
      expect(page1.json().data.items).toHaveLength(1);
      expect(page1.json().data.items[0].twinVersion).toBe(2);
      expect(page1.json().data.pagination.hasMore).toBe(true);
      expect(page1.json().data.pagination.nextCursor).toBe(2);

      const page2 = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints?limit=1&cursor=2` });
      expect(page2.statusCode).toBe(200);
      expect(page2.json().data.items[0].twinVersion).toBe(1);
      expect(page2.json().data.pagination.hasMore).toBe(false);

      // Historical checkpoint retrieval + Diff v1 -> v2
      const cp1Res = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints/1` });
      expect(cp1Res.statusCode).toBe(200);
      expect(cp1Res.json().data.twin.identity.status).toBe('in_transit');

      const diffRes = await app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/diff?from=1&to=2` });
      expect(diffRes.statusCode).toBe(200);
      expect(diffRes.json().data.identical).toBe(false);
      expect(diffRes.json().data.changedDomains).toContain('identity');

      // Zero PUT/PATCH/DELETE endpoints exist
      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
        const mutState = await app.inject({ method, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` });
        expect(mutState.statusCode).toBe(404);
        const mutCp = await app.inject({ method, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints/1` });
        expect(mutCp.statusCode).toBe(404);
      }

      await app.close();
    });

    it('handles concurrent rebuilds atomically without duplicate checkpoints and rejects stale worker overwrites', async () => {
      const { db, mockPrisma } = buildTwinApp(OWNER_ORG);

      // Fire 2 concurrent initial builds -> unique constraint retry ensures exactly 1 v1 checkpoint
      const [r1, r2] = await Promise.all([
        reconcileShipmentDigitalTwin(mockPrisma, OWNER_ORG, SHIPMENT_ID, { triggerEventType: 'concurrent_a' }),
        reconcileShipmentDigitalTwin(mockPrisma, OWNER_ORG, SHIPMENT_ID, { triggerEventType: 'concurrent_b' }),
      ]);
      expect(r1.record.twinVersion).toBe(1);
      expect(r2.record.twinVersion).toBe(1);
      expect(db.checkpoints).toHaveLength(1);

      // Simulate stale worker trying to project older authoritative timestamp than existing state
      db.twinState.lastSourceUpdatedAt = new Date('2026-12-15T00:00:00.000Z');
      const staleAttempt = await reconcileShipmentDigitalTwin(mockPrisma, OWNER_ORG, SHIPMENT_ID, {
        triggerEventType: 'stale_worker',
      });
      expect(staleAttempt.staleRejected).toBe(true);
      expect(staleAttempt.createdCheckpoint).toBe(false);
      expect(db.checkpoints).toHaveLength(1);
    });

    it('enforces cross-tenant 404, revoked partner 403/404, role-based commercial redaction, and OWNER-only rate-limited reconciliation', async () => {
      // 1. Outsider gets 404 across all endpoints
      const outsider = buildTwinApp(OUTSIDER_ORG);
      await outsider.app.ready();
      for (const ep of [
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` },
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints` },
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints/1` },
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/diff?from=1&to=1` },
        { method: 'POST' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` },
      ]) {
        const res = await outsider.app.inject(ep);
        expect(res.statusCode).toBe(404);
      }
      await outsider.app.close();

      // 2. Revoked partner is denied across ALL 5 endpoints
      const revoked = buildTwinApp(REVOKED_ORG);
      await revoked.app.ready();
      for (const ep of [
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` },
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints` },
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints/1` },
        { method: 'GET' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/diff?from=1&to=1` },
        { method: 'POST' as const, url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` },
      ]) {
        const revRes = await revoked.app.inject(ep);
        expect([403, 404]).toContain(revRes.statusCode);
      }
      await revoked.app.close();

      // 3. TRANSPORTER sees redacted commercial fields, redacted checkpoint metadata (no commercial hash/diffSummary leak), and cannot reconcile (403)
      const transporter = buildTwinApp(TRANSPORTER_ORG);
      await transporter.app.ready();
      const trnGet = await transporter.app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` });
      expect(trnGet.statusCode).toBe(200);
      expect(trnGet.json().data.redactionApplied).toBe(true);
      expect(trnGet.json().data.twin.extractions.records[0].fields.declaredValue).toBe('[REDACTED_BY_ROLE]');
      // Canonical state in DB MUST remain unredacted!
      expect(transporter.db.twinState.stateJson.extractions.records[0].fields.declaredValue).toBe(48500.5);

      const trnCps = await transporter.app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/checkpoints` });
      expect(trnCps.statusCode).toBe(200);
      expect(trnCps.json().data.redactionApplied).toBe(true);
      expect(trnCps.json().data.items[0].stateHashSha256).toBeNull();
      expect(trnCps.json().data.items[0].diffSummary).toBeNull();

      const trnReconcile = await transporter.app.inject({ method: 'POST', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` });
      expect(trnReconcile.statusCode).toBe(403);
      await transporter.app.close();

      // 4. EXPORTER, FREIGHT_FORWARDER, CUSTOMS_BROKER see full commercial fields
      for (const org of [EXPORTER_ORG, FORWARDER_ORG, BROKER_ORG]) {
        const partner = buildTwinApp(org);
        await partner.app.ready();
        const res = await partner.app.inject({ method: 'GET', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin` });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.redactionApplied).toBe(false);
        expect(res.json().data.twin.extractions.records[0].fields.declaredValue).toBe(48500.5);
        await partner.app.close();
      }

      // 5. OWNER reconcile rate limit (10 allowed, 11th -> 429)
      const owner = buildTwinApp(OWNER_ORG);
      await owner.app.ready();
      for (let i = 0; i < 10; i++) {
        const r = await owner.app.inject({ method: 'POST', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` });
        expect(r.statusCode).toBe(200);
      }
      const throttled = await owner.app.inject({ method: 'POST', url: `/api/v1/oneship/shipments/${SHIPMENT_ID}/twin/reconcile` });
      expect(throttled.statusCode).toBe(429);
      expect(throttled.headers['retry-after']).toBeDefined();
      await owner.app.close();
    });

    it('F-1: detects staleness for every omitted authoritative source (Partner, Extraction, ExtRef, IntegrationEvent, AuditLog, and backdated ShipmentEvent)', async () => {
      const baseTime = new Date('2026-11-29T10:00:00.000Z');
      const newerTime = new Date('2026-11-29T11:00:00.000Z');
      const backdatedEventTime = new Date('2026-11-28T05:00:00.000Z');

      function makeProbePrisma(override: Record<string, any>): PrismaClient {
        const empty = { findFirst: jest.fn(async () => null) };
        return {
          shipment: { findFirst: jest.fn(async () => ({ updatedAt: baseTime })) },
          shipmentPartner: empty,
          documentVersion: empty,
          documentExtractionResult: empty,
          shipmentExternalReference: empty,
          documentDiscrepancy: empty,
          shipmentComplianceSnapshot: empty,
          complianceFindingOverride: empty,
          issue: empty,
          shipmentEvent: empty,
          integrationEvent: empty,
          auditLog: empty,
          ...override,
        } as unknown as PrismaClient;
      }

      // Baseline -> not stale
      const baseline = await detectStaleProjection(makeProbePrisma({}), OWNER_ORG, SHIPMENT_ID, baseTime);
      expect(baseline.isStale).toBe(false);

      // Each of the 5 previously omitted sources triggers isStale: true
      const cases: Array<[string, Record<string, any>]> = [
        ['ShipmentPartner', { shipmentPartner: { findFirst: jest.fn(async () => ({ updatedAt: newerTime })) } }],
        ['DocumentExtractionResult', { documentExtractionResult: { findFirst: jest.fn(async () => ({ updatedAt: newerTime })) } }],
        ['ShipmentExternalReference', { shipmentExternalReference: { findFirst: jest.fn(async () => ({ createdAt: newerTime })) } }],
        ['IntegrationEvent', { integrationEvent: { findFirst: jest.fn(async () => ({ receivedAt: newerTime })) } }],
        ['AuditLog', { auditLog: { findFirst: jest.fn(async () => ({ createdAt: newerTime })) } }],
        [
          'Backdated ShipmentEvent (old eventTime, newer createdAt)',
          {
            shipmentEvent: {
              findFirst: jest.fn(async ({ orderBy }: any) =>
                orderBy?.createdAt ? { createdAt: newerTime } : { eventTime: backdatedEventTime },
              ),
            },
          },
        ],
      ];

      for (const [_name, override] of cases) {
        const probe = await detectStaleProjection(makeProbePrisma(override), OWNER_ORG, SHIPMENT_ID, baseTime);
        expect(probe.isStale).toBe(true);
        expect(probe.latestAuthoritativeUpdatedAt?.toISOString()).toBe(newerTime.toISOString());
      }
    });

    it('returns 409 DigitalTwinConcurrencyError when optimistic CAS retries are exhausted', async () => {
      const { db, mockPrisma, prismaOps } = buildTwinApp(OWNER_ORG);
      // Seed v1
      await reconcileShipmentDigitalTwin(mockPrisma, OWNER_ORG, SHIPMENT_ID, { triggerEventType: 'seed' });
      // Mutate authoritative status so v2 update is attempted, then force CAS updateMany to always return count=0
      db.shipmentStatus = 'delivered';
      db.shipmentUpdatedAt = new Date('2026-11-30T10:00:00.000Z');
      prismaOps.shipmentDigitalTwinState.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        reconcileShipmentDigitalTwin(mockPrisma, OWNER_ORG, SHIPMENT_ID, {
          triggerEventType: 'cas_exhaustion_test',
          maxRetries: 3,
        }),
      ).rejects.toThrow(DigitalTwinConcurrencyError);
    });
  });
});
