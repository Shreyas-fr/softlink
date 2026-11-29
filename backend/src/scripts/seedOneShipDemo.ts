/**
 * Idempotent OneShip Multi-Org Demo Seed & Reset Script
 *
 * Usage:
 *   DATABASE_URL="postgresql://..." npx tsx src/scripts/seedOneShipDemo.ts
 *   DATABASE_URL="postgresql://..." npx tsx src/scripts/seedOneShipDemo.ts --reset-demo-shipment
 *   DATABASE_URL="postgresql://..." npx tsx src/scripts/seedOneShipDemo.ts --with-partners
 */

import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuthService } from '../services/AuthService.js';
import { seedSystemRoles } from '../auth/seedRoles.js';

const DEMO_PASSWORD = process.env.ONESHIP_DEMO_PASSWORD || 'OneShipDemo123!';
const DEMO_TRANSPORTER_API_KEY =
  process.env.ONESHIP_DEMO_TRANSPORTER_API_KEY || 'os_demo_transporter_key_2026';

interface DemoOrgSpec {
  key: string;
  name: string;
  organizationType: string;
  email: string;
  firstName: string;
  lastName: string;
}

const DEMO_ORGS: readonly DemoOrgSpec[] = [
  {
    key: 'exporter',
    name: 'Demo Exporter',
    organizationType: 'shipper',
    email: 'exporter@oneship.demo',
    firstName: 'Aarav',
    lastName: 'Mehta',
  },
  {
    key: 'forwarder',
    name: 'Demo Freight Forwarder',
    organizationType: '3pl',
    email: 'forwarder@oneship.demo',
    firstName: 'Lukas',
    lastName: 'Weber',
  },
  {
    key: 'broker',
    name: 'Demo Customs Broker',
    organizationType: 'broker',
    email: 'broker@oneship.demo',
    firstName: 'Hannah',
    lastName: 'Schneider',
  },
  {
    key: 'transporter',
    name: 'Demo Transporter',
    organizationType: 'carrier',
    email: 'transporter@oneship.demo',
    firstName: 'Vikram',
    lastName: 'Rao',
  },
  {
    key: 'unauthorized',
    name: 'Unauthorized Logistics Corp',
    organizationType: 'shipper',
    email: 'outsider@unauthorized.demo',
    firstName: 'Mallory',
    lastName: 'Outsider',
  },
];

async function findOrCreateOrganization(
  prisma: PrismaClient,
  name: string,
  organizationType: string,
) {
  const existing = await prisma.organization.findFirst({
    where: { name },
  });
  if (existing) return existing;

  return prisma.organization.create({
    data: {
      name,
      organizationType,
    },
  });
}

async function upsertDemoUser(
  prisma: PrismaClient,
  authService: AuthService,
  adminRoleId: string,
  orgId: string,
  spec: DemoOrgSpec,
) {
  const normalizedEmail = spec.email.toLowerCase();
  const passwordHash = authService.hashPassword(DEMO_PASSWORD);

  const user = await prisma.user.upsert({
    where: { email: normalizedEmail },
    create: {
      email: normalizedEmail,
      passwordHash,
      firstName: spec.firstName,
      lastName: spec.lastName,
      active: true,
      organizationId: orgId,
    },
    update: {
      passwordHash,
      firstName: spec.firstName,
      lastName: spec.lastName,
      active: true,
      organizationId: orgId,
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: user.id,
        roleId: adminRoleId,
      },
    },
    create: {
      userId: user.id,
      roleId: adminRoleId,
    },
    update: {},
  });

  return user;
}

async function resetDemoShipmentData(prisma: PrismaClient, shipmentId: string, ownerOrgId: string) {
  const counts = await prisma.$transaction(async (tx) => {
    const extractionResults = await tx.documentExtractionResult.deleteMany({
      where: { shipmentId },
    });
    const processingJobs = await tx.documentProcessingJob.deleteMany({
      where: { shipmentId },
    });
    const documentVersions = await tx.documentVersion.deleteMany({
      where: { shipmentId },
    });
    const discrepancies = await tx.documentDiscrepancy.deleteMany({
      where: { shipmentId },
    });
    const integrationEvents = await tx.integrationEvent.deleteMany({
      where: { shipmentId },
    });
    const partners = await tx.shipmentPartner.deleteMany({
      where: { shipmentId },
    });
    const shipmentEvents = await tx.shipmentEvent.deleteMany({
      where: { shipmentId },
    });
    const complianceIssues = await tx.issue.deleteMany({
      where: {
        orgId: ownerOrgId,
        sourceEntityType: 'shipment',
        sourceEntityId: shipmentId,
        category: 'compliance',
      },
    });

    await tx.shipmentEvent.create({
      data: {
        shipmentId,
        eventType: 'oneship.shipment_created',
        description: 'Shipment SHP-MUM-HAM-001 created (Mumbai JNPT Port -> Hamburg Port Terminal)',
        source: 'system',
        eventTime: new Date(),
      },
    });

    return {
      documentExtractionResults: extractionResults.count,
      documentProcessingJobs: processingJobs.count,
      documentVersions: documentVersions.count,
      documentDiscrepancies: discrepancies.count,
      integrationEvents: integrationEvents.count,
      shipmentPartners: partners.count,
      shipmentEvents: shipmentEvents.count,
      complianceIssues: complianceIssues.count,
    };
  });

  return counts;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const resetDemoShipment = args.has('--reset-demo-shipment');
  const withPartners = args.has('--with-partners');

  const prisma = new PrismaClient();
  const authService = new AuthService(prisma);

  try {
    await seedSystemRoles(prisma);

    const adminRole = await prisma.role.findUnique({ where: { name: 'admin' } });
    if (!adminRole) {
      throw new Error('System role "admin" was not found after seedSystemRoles');
    }

    const seededOrgs: Record<string, { orgId: string; name: string; userId: string; email: string }> = {};

    for (const spec of DEMO_ORGS) {
      const org = await findOrCreateOrganization(prisma, spec.name, spec.organizationType);
      const user = await upsertDemoUser(prisma, authService, adminRole.id, org.id, spec);
      seededOrgs[spec.key] = {
        orgId: org.id,
        name: org.name,
        userId: user.id,
        email: user.email,
      };
    }

    const exporterOrgId = seededOrgs.exporter.orgId;
    const transporterOrgId = seededOrgs.transporter.orgId;

    // Ensure Demo Transporter has an active deterministic demo API key (hashed with SHA-256)
    const transporterKeyHash = createHash('sha256')
      .update(DEMO_TRANSPORTER_API_KEY)
      .digest('hex');
    const transporterKeyPrefix = DEMO_TRANSPORTER_API_KEY.slice(0, 12);

    const transporterApiKeyRecord = await prisma.apiKey.upsert({
      where: { keyHash: transporterKeyHash },
      create: {
        orgId: transporterOrgId,
        name: 'Demo Transporter Webhook Key',
        keyHash: transporterKeyHash,
        keyPrefix: transporterKeyPrefix,
        active: true,
      },
      update: {
        orgId: transporterOrgId,
        name: 'Demo Transporter Webhook Key',
        keyPrefix: transporterKeyPrefix,
        active: true,
      },
    });

    // Customer: Hamburg Maritime Imports GmbH
    let customer = await prisma.customer.findFirst({
      where: { orgId: exporterOrgId, name: 'Hamburg Maritime Imports GmbH' },
    });
    if (!customer) {
      customer = await prisma.customer.create({
        data: {
          orgId: exporterOrgId,
          name: 'Hamburg Maritime Imports GmbH',
          contactEmail: 'imports@hamburg-maritime.de',
          billingCity: 'Hamburg',
          billingCountry: 'Germany',
          currency: 'EUR',
        },
      });
    }

    // Origin: Mumbai JNPT Port
    let origin = await prisma.location.findFirst({
      where: { orgId: exporterOrgId, name: 'Mumbai JNPT Port' },
    });
    if (!origin) {
      origin = await prisma.location.create({
        data: {
          orgId: exporterOrgId,
          name: 'Mumbai JNPT Port',
          address1: 'Jawaharlal Nehru Port Trust, Sheva, Navi Mumbai',
          city: 'Mumbai',
          state: 'Maharashtra',
          postalCode: '400707',
          country: 'India',
          locationType: 'port',
          lat: 18.9499,
          lng: 72.9513,
        },
      });
    }

    // Destination: Hamburg Port Terminal
    let destination = await prisma.location.findFirst({
      where: { orgId: exporterOrgId, name: 'Hamburg Port Terminal' },
    });
    if (!destination) {
      destination = await prisma.location.create({
        data: {
          orgId: exporterOrgId,
          name: 'Hamburg Port Terminal',
          address1: 'Burchardkai Container Terminal',
          city: 'Hamburg',
          state: 'Hamburg',
          postalCode: '21129',
          country: 'Germany',
          locationType: 'port',
          lat: 53.5245,
          lng: 9.9154,
        },
      });
    }

    // Shipment: SHP-MUM-HAM-001
    let shipment = await prisma.shipment.findFirst({
      where: { orgId: exporterOrgId, reference: 'SHP-MUM-HAM-001' },
    });
    if (!shipment) {
      shipment = await prisma.shipment.create({
        data: {
          orgId: exporterOrgId,
          reference: 'SHP-MUM-HAM-001',
          status: 'in_progress',
          customerId: customer.id,
          originId: origin.id,
          destinationId: destination.id,
          pickupDate: new Date('2026-12-01T08:00:00.000Z'),
          deliveryDate: new Date('2026-12-22T16:00:00.000Z'),
          serviceLevel: 'FTL',
        },
      });

      await prisma.shipmentEvent.create({
        data: {
          shipmentId: shipment.id,
          eventType: 'oneship.shipment_created',
          description: 'Shipment SHP-MUM-HAM-001 created (Mumbai JNPT Port -> Hamburg Port Terminal)',
          source: 'system',
          eventTime: new Date(),
        },
      });
    }

    let resetDeletedCounts: Record<string, number> | null = null;
    if (resetDemoShipment) {
      resetDeletedCounts = await resetDemoShipmentData(prisma, shipment.id, exporterOrgId);
    }

    // External Reference: FORWARDER_REF / FWD-1024 (always preserved)
    const externalRef = await prisma.shipmentExternalReference.upsert({
      where: {
        orgId_refType_refValue: {
          orgId: exporterOrgId,
          refType: 'FORWARDER_REF',
          refValue: 'FWD-1024',
        },
      },
      create: {
        orgId: exporterOrgId,
        shipmentId: shipment.id,
        refType: 'FORWARDER_REF',
        refValue: 'FWD-1024',
        source: 'transporter_system',
      },
      update: {
        shipmentId: shipment.id,
        source: 'transporter_system',
      },
    });

    // Optional --with-partners: invite & accept Demo Transporter on SHP-MUM-HAM-001
    let transporterPartnerStatus: string | null = null;
    if (withPartners) {
      const partner = await prisma.shipmentPartner.upsert({
        where: {
          shipmentId_partnerOrgId: {
            shipmentId: shipment.id,
            partnerOrgId: transporterOrgId,
          },
        },
        create: {
          orgId: exporterOrgId,
          shipmentId: shipment.id,
          partnerOrgId: transporterOrgId,
          partnerRole: 'TRANSPORTER',
          status: 'ACCEPTED',
          invitedBy: seededOrgs.exporter.userId,
          invitedEmail: seededOrgs.transporter.email,
          acceptedAt: new Date(),
        },
        update: {
          partnerRole: 'TRANSPORTER',
          status: 'ACCEPTED',
          acceptedAt: new Date(),
        },
      });
      transporterPartnerStatus = partner.status;
    }

    const summary = {
      status: 'ok',
      resetPerformed: resetDemoShipment,
      resetDeletedCounts,
      withPartners,
      transporterPartnerStatus,
      transporterWebhookApiKey: {
        id: transporterApiKeyRecord.id,
        orgId: transporterOrgId,
        name: transporterApiKeyRecord.name,
        keyPrefix: transporterApiKeyRecord.keyPrefix,
        apiKey: DEMO_TRANSPORTER_API_KEY,
        active: transporterApiKeyRecord.active,
      },
      organizations: seededOrgs,
      shipment: {
        id: shipment.id,
        reference: shipment.reference,
        ownerOrgId: shipment.orgId,
        customerId: customer.id,
        customerName: customer.name,
        origin: origin.name,
        destination: destination.name,
        externalReference: {
          id: externalRef.id,
          refType: externalRef.refType,
          refValue: externalRef.refValue,
          source: externalRef.source,
        },
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Failed to seed OneShip demo data:', err);
  process.exit(1);
});
