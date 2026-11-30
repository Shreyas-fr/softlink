import { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import {
  assertShipmentAccess,
  isValidPartnerRole,
  ONESHIP_PARTNER_ROLES,
  ShipmentAccessError,
  type ShipmentAccessResult,
} from '../services/docIntelligence/shipmentAccess.js';
import { runShipmentComparison } from '../services/docIntelligence/DiscrepancyOrchestrator.js';
import { assessShipmentReadiness } from '../services/docIntelligence/ReadinessEngine.js';
import { checkAndRecordActorRateLimit } from '../services/docIntelligence/rateLimiter.js';
import { assessShipmentSla } from '../services/docIntelligence/SlaEscalationEngine.js';
import { answerShipmentQuestion } from '../services/docIntelligence/ShipmentAssistantService.js';
import {
  evaluatePhase4Compliance,
  type ComplianceOverrideReference,
} from '../services/docIntelligence/compliance/ComplianceEvaluator.js';
import { ONESHIP_TWIN_EVENT_TYPES } from '../services/docIntelligence/digitalTwin/eventContracts.js';
import {
  buildOneShipDomainEvent,
  fanOutOneShipOutboxEvent,
  persistOneShipOutboxEvent,
} from '../services/docIntelligence/digitalTwin/OneShipEventEmitter.js';
import { extractDocumentSha256 } from './oneshipDocuments.js';

const LOGISTICS_V1_DIFF_FIELDS = [
  'documentNumber',
  'shipmentReference',
  'exporter',
  'consignee',
  'notifyParty',
  'cargoDescription',
  'quantity',
  'unit',
  'grossWeight',
  'netWeight',
  'currency',
  'declaredValue',
  'countryOfOrigin',
  'destination',
  'dates',
] as const;

function readExtractedField(
  fields: Record<string, unknown>,
  fieldName: string,
): { value: unknown; snippet: string | null } {
  const raw = fields[fieldName];
  if (raw && typeof raw === 'object' && 'value' in raw) {
    const obj = raw as { value?: unknown; sourceSnippet?: unknown };
    return {
      value: obj.value ?? null,
      snippet: typeof obj.sourceSnippet === 'string' ? obj.sourceSnippet : null,
    };
  }
  return {
    value: raw ?? null,
    snippet: null,
  };
}

function isEmptyDiffValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  return false;
}

export async function oneshipCollaborationRoutes(server: FastifyInstance) {
  // 1. GET /api/v1/oneship/shipments
  server.get('/api/v1/oneship/shipments', {
    schema: {
      description: 'List all shipments owned by or shared (ACCEPTED) with the caller organization.',
      tags: ['OneShip Collaboration'],
    },
  }, async (req) => {
    const callerOrgId = req.orgId!;

    const shipments = await server.prisma.shipment.findMany({
      where: {
        archived: false,
        deletedAt: null,
        OR: [
          { orgId: callerOrgId },
          { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } },
        ],
      },
      include: {
        origin: { select: { id: true, name: true, city: true, country: true } },
        destination: { select: { id: true, name: true, city: true, country: true } },
        customer: { select: { id: true, name: true } },
        partners: true,
        externalReferences: true,
        _count: {
          select: {
            documentVersions: true,
            documentDiscrepancies: { where: { reviewStatus: 'OPEN' } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const data = shipments.map((shipment) => {
      const isOwner = shipment.orgId === callerOrgId;
      const partnerEntry = shipment.partners.find(
        (p) => p.partnerOrgId === callerOrgId && p.status === 'ACCEPTED',
      );
      return {
        ...shipment,
        isOwner,
        accessRole: isOwner ? 'OWNER' : (partnerEntry?.partnerRole ?? null),
      };
    });

    return { data, error: null };
  });

  // 2. GET /api/v1/oneship/shipments/:shipmentId
  server.get('/api/v1/oneship/shipments/:shipmentId', {
    schema: {
      description: 'Get OneShip shipment details including origin, destination, customer, partners, and external references.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const shipment = await server.prisma.shipment.findFirst({
      where: { id: shipmentId, orgId: access.ownerOrgId },
      include: {
        origin: true,
        destination: true,
        customer: true,
        partners: { orderBy: { createdAt: 'asc' } },
        externalReferences: { orderBy: { createdAt: 'asc' } },
        _count: {
          select: {
            documentVersions: true,
            documentDiscrepancies: { where: { reviewStatus: 'OPEN' } },
          },
        },
      },
    });

    if (!shipment) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

    // Enrich partner entries with organization names for display
    const orgIds = Array.from(new Set([shipment.orgId, ...shipment.partners.map((p) => p.partnerOrgId)]));
    const orgs = await server.prisma.organization.findMany({
      where: { id: { in: orgIds } },
      select: { id: true, name: true },
    });
    const orgNameById = new Map(orgs.map((o) => [o.id, o.name]));

    const enrichedPartners = shipment.partners.map((p) => ({
      ...p,
      partnerOrgName: orgNameById.get(p.partnerOrgId) ?? null,
    }));

    return {
      data: {
        ...shipment,
        ownerOrgName: orgNameById.get(shipment.orgId) ?? null,
        partners: enrichedPartners,
        isOwner: access.isOwner,
        accessRole: access.accessRole,
      },
      error: null,
    };
  });

  // 3. POST /api/v1/oneship/shipments/:shipmentId/external-references
  server.post('/api/v1/oneship/shipments/:shipmentId/external-references', {
    schema: {
      description: 'Attach an external reference (e.g., forwarder ref, booking number, B/L number) to a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['refType', 'refValue'],
        properties: {
          refType: { type: 'string', minLength: 1, maxLength: 64 },
          refValue: { type: 'string', minLength: 1, maxLength: 256 },
          source: { type: 'string', maxLength: 128 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };
    const { refType, refValue, source } = req.body as {
      refType: string;
      refValue: string;
      source?: string;
    };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'upload_document',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const normalizedType = refType.trim().toUpperCase();
    const normalizedValue = refValue.trim();

    const { ref, refEvt, refEvtPersisted } = await server.prisma.$transaction(async (tx) => {
      const upserted = await tx.shipmentExternalReference.upsert({
        where: {
          orgId_refType_refValue: {
            orgId: access.ownerOrgId,
            refType: normalizedType,
            refValue: normalizedValue,
          },
        },
        create: {
          orgId: access.ownerOrgId,
          shipmentId,
          refType: normalizedType,
          refValue: normalizedValue,
          source: source?.trim() || null,
        },
        update: {
          shipmentId,
          source: source?.trim() || null,
        },
      });

      const evt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.EXTERNAL_REFERENCE_ADDED,
        orgId: access.ownerOrgId,
        shipmentId,
        sourceRevision: `externalRef:${upserted.id}`,
        actorId: req.user?.sub ?? null,
        payload: { refId: upserted.id, refType: normalizedType, refValue: normalizedValue },
      });
      const persisted = await persistOneShipOutboxEvent(tx, evt);
      return { ref: upserted, refEvt: evt, refEvtPersisted: persisted };
    });
    await fanOutOneShipOutboxEvent(refEvt, refEvtPersisted, server.prisma);

    reply.code(201);
    return { data: ref, error: null };
  });

  // 4. POST /api/v1/oneship/shipments/:shipmentId/partners
  server.post('/api/v1/oneship/shipments/:shipmentId/partners', {
    schema: {
      description: 'Invite (or re-invite) a partner organization to collaborate on a shipment. Owner only.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['partnerOrgId', 'partnerRole'],
        properties: {
          partnerOrgId: { type: 'string', format: 'uuid' },
          partnerRole: { type: 'string', enum: [...ONESHIP_PARTNER_ROLES] },
          invitedEmail: { type: 'string', maxLength: 320 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { shipmentId } = req.params as { shipmentId: string };
    const { partnerOrgId, partnerRole, invitedEmail } = req.body as {
      partnerOrgId: string;
      partnerRole: string;
      invitedEmail?: string;
    };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'invite_partner',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const normalizedRole = partnerRole.trim().toUpperCase();
    if (!isValidPartnerRole(normalizedRole)) {
      reply.code(400);
      return {
        data: null,
        error: `partnerRole must be one of: ${ONESHIP_PARTNER_ROLES.join(', ')}`,
      };
    }

    if (partnerOrgId === access.ownerOrgId) {
      reply.code(400);
      return { data: null, error: 'Cannot invite the owning organization as a partner' };
    }

    const targetOrg = await server.prisma.organization.findUnique({
      where: { id: partnerOrgId },
      select: { id: true, name: true },
    });
    if (!targetOrg) {
      reply.code(404);
      return { data: null, error: 'Partner organization not found' };
    }

    const now = new Date();
    const partner = await server.prisma.$transaction(async (tx) => {
      const existing = await tx.shipmentPartner.findFirst({
        where: { orgId: access.ownerOrgId, shipmentId, partnerOrgId },
      });

      const saved = existing
        ? await tx.shipmentPartner.update({
            where: { id: existing.id, orgId: access.ownerOrgId },
            data: {
              partnerRole: normalizedRole,
              status: 'INVITED',
              invitedBy: actorId,
              invitedEmail: invitedEmail?.trim() || null,
              acceptedAt: null,
            },
          })
        : await tx.shipmentPartner.create({
            data: {
              orgId: access.ownerOrgId,
              shipmentId,
              partnerOrgId,
              partnerRole: normalizedRole,
              status: 'INVITED',
              invitedBy: actorId,
              invitedEmail: invitedEmail?.trim() || null,
            },
          });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'shipment_partner',
          entityId: saved.id,
          action: 'oneship.partner_invited',
          description: `Invited ${targetOrg.name} as ${normalizedRole}`,
          userId: actorId,
          changes: {
            shipmentId,
            partnerOrgId,
            partnerOrgName: targetOrg.name,
            partnerRole: normalizedRole,
            invitedEmail: invitedEmail?.trim() || null,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'oneship.partner_invited',
          description: `Invited ${targetOrg.name} (${normalizedRole}) to collaborate`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            partnerId: saved.id,
            partnerOrgId,
            partnerOrgName: targetOrg.name,
            partnerRole: normalizedRole,
            invitedBy: actorId,
            invitedEmail: invitedEmail?.trim() || null,
          } as Prisma.InputJsonValue,
        },
      });

      const inviteEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_INVITED,
        orgId: access.ownerOrgId,
        shipmentId,
        sourceRevision: `partner:${saved.id}:INVITED`,
        actorId,
        payload: { partnerId: saved.id, partnerOrgId: targetOrg.id, partnerRole },
      });
      const inviteEvtPersisted = await persistOneShipOutboxEvent(tx, inviteEvt);

      return { saved, inviteEvt, inviteEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(partner.inviteEvt, partner.inviteEvtPersisted);

    reply.code(201);
    return {
      data: {
        ...partner.saved,
        partnerOrgName: targetOrg.name,
      },
      error: null,
    };
  });

  // 5. GET /api/v1/oneship/invitations
  server.get('/api/v1/oneship/invitations', {
    schema: {
      description: 'List pending shipment partner invitations for the caller organization.',
      tags: ['OneShip Collaboration'],
    },
  }, async (req) => {
    const callerOrgId = req.orgId!;

    // tenancy-exempt: scoped by partnerOrgId from caller's verified org scope
    const invitations = await server.prisma.shipmentPartner.findMany({
      where: {
        partnerOrgId: callerOrgId,
        status: 'INVITED',
      },
      include: {
        shipment: {
          select: {
            id: true,
            reference: true,
            status: true,
            orgId: true,
            origin: { select: { id: true, name: true, city: true, country: true } },
            destination: { select: { id: true, name: true, city: true, country: true } },
            customer: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const ownerOrgIds = Array.from(new Set(invitations.map((inv) => inv.orgId)));
    const ownerOrgs = ownerOrgIds.length
      ? await server.prisma.organization.findMany({
          where: { id: { in: ownerOrgIds } },
          select: { id: true, name: true },
        })
      : [];
    const ownerNameById = new Map(ownerOrgs.map((o) => [o.id, o.name]));

    const data = invitations.map((inv) => ({
      ...inv,
      ownerOrgName: ownerNameById.get(inv.orgId) ?? null,
    }));

    return { data, error: null };
  });

  // 6. POST /api/v1/oneship/partners/:partnerId/accept
  server.post('/api/v1/oneship/partners/:partnerId/accept', {
    schema: {
      description: 'Accept a pending shipment partner invitation addressed to the caller organization.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['partnerId'],
        properties: {
          partnerId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { partnerId } = req.params as { partnerId: string };

    // tenancy-exempt: verifies partner.partnerOrgId === callerOrgId below and rejects mismatches with 403
    const partner = await server.prisma.shipmentPartner.findUnique({
      where: { id: partnerId },
    });

    if (!partner) {
      reply.code(404);
      return { data: null, error: 'Partner invitation not found' };
    }

    if (partner.partnerOrgId !== callerOrgId) {
      reply.code(403);
      return { data: null, error: 'Forbidden: you are not authorized to accept this invitation' };
    }

    if (partner.status !== 'INVITED') {
      reply.code(400);
      return { data: null, error: `Invitation cannot be accepted in status "${partner.status}"` };
    }

    const partnerOrg = await server.prisma.organization.findUnique({
      where: { id: callerOrgId },
      select: { name: true },
    });

    const now = new Date();
    const updated = await server.prisma.$transaction(async (tx) => {
      const accepted = await tx.shipmentPartner.update({
        where: { id: partner.id, orgId: partner.orgId },
        data: {
          status: 'ACCEPTED',
          acceptedAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: partner.orgId,
          entityType: 'shipment_partner',
          entityId: partner.id,
          action: 'oneship.partner_accepted',
          description: `${partnerOrg?.name ?? callerOrgId} accepted invitation as ${partner.partnerRole}`,
          userId: actorId,
          changes: {
            shipmentId: partner.shipmentId,
            partnerOrgId: callerOrgId,
            partnerRole: partner.partnerRole,
            status: 'ACCEPTED',
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId: partner.shipmentId,
          eventType: 'oneship.partner_accepted',
          description: `${partnerOrg?.name ?? 'Partner'} accepted invitation (${partner.partnerRole})`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            partnerId: partner.id,
            partnerOrgId: callerOrgId,
            partnerOrgName: partnerOrg?.name ?? null,
            partnerRole: partner.partnerRole,
            acceptedBy: actorId,
          } as Prisma.InputJsonValue,
        },
      });

      const acceptEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_ACCEPTED,
        orgId: partner.orgId,
        shipmentId: partner.shipmentId,
        sourceRevision: `partner:${partner.id}:ACCEPTED`,
        actorId,
        payload: { partnerId: partner.id, partnerOrgId: callerOrgId, partnerRole: partner.partnerRole },
      });
      const acceptEvtPersisted = await persistOneShipOutboxEvent(tx, acceptEvt);

      return { accepted, acceptEvt, acceptEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(updated.acceptEvt, updated.acceptEvtPersisted);

    return { data: updated.accepted, error: null };
  });

  // 7. GET /api/v1/oneship/shipments/:shipmentId/discrepancies
  server.get('/api/v1/oneship/shipments/:shipmentId/discrepancies', {
    schema: {
      description: 'List cross-document discrepancies for a shipment, including linked correction tasks.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const discrepancies = await server.prisma.documentDiscrepancy.findMany({
      where: { orgId: access.ownerOrgId, shipmentId },
      orderBy: [{ createdAt: 'desc' }],
    });

    const taskIds = discrepancies
      .map((d) => d.correctionTaskId)
      .filter((id): id is string => Boolean(id));

    const issues = taskIds.length
      ? await server.prisma.issue.findMany({
          where: { orgId: access.ownerOrgId, id: { in: taskIds } },
        })
      : [];
    const issueById = new Map(issues.map((issue) => [issue.id, issue]));

    const data = discrepancies.map((d) => ({
      ...d,
      correctionTask: d.correctionTaskId ? (issueById.get(d.correctionTaskId) ?? null) : null,
    }));

    return { data, error: null };
  });

  // 8. POST /api/v1/oneship/shipments/:shipmentId/compare
  server.post('/api/v1/oneship/shipments/:shipmentId/compare', {
    schema: {
      description: 'Trigger cross-document comparison and discrepancy detection for a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'compare',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const result = await runShipmentComparison(server.prisma, {
      orgId: access.ownerOrgId,
      shipmentId,
      triggeredBy: actorId,
      triggeredByOrgId: callerOrgId,
    });

    return { data: result, error: null };
  });

  // 9. PATCH /api/v1/oneship/discrepancies/:discrepancyId
  server.patch('/api/v1/oneship/discrepancies/:discrepancyId', {
    schema: {
      description: 'Update the review status of a discrepancy and resolve its linked correction task when corrected or dismissed.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['discrepancyId'],
        properties: {
          discrepancyId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['reviewStatus'],
        properties: {
          reviewStatus: { type: 'string', enum: ['ACKNOWLEDGED', 'CORRECTED', 'DISMISSED'] },
          resolutionNotes: { type: 'string', maxLength: 2000 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { discrepancyId } = req.params as { discrepancyId: string };
    const { reviewStatus, resolutionNotes } = req.body as {
      reviewStatus: 'ACKNOWLEDGED' | 'CORRECTED' | 'DISMISSED';
      resolutionNotes?: string;
    };

    const discrepancy = await server.prisma.documentDiscrepancy.findFirst({
      where: {
        id: discrepancyId,
        OR: [
          { orgId: callerOrgId },
          { shipment: { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } } },
        ],
      },
    });

    if (!discrepancy) {
      reply.code(404);
      return { data: null, error: 'Discrepancy not found' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId: discrepancy.shipmentId,
        callerOrgId,
        action: 'resolve_discrepancy',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const trimmedNotes = resolutionNotes?.trim() ?? '';
    if ((reviewStatus === 'ACKNOWLEDGED' || reviewStatus === 'DISMISSED') && trimmedNotes.length < 3) {
      reply.code(400);
      return {
        data: null,
        error: `resolutionNotes (at least 3 characters) is required when marking a discrepancy as ${reviewStatus}`,
      };
    }

    const now = new Date();
    const isResolved = reviewStatus === 'CORRECTED' || reviewStatus === 'DISMISSED';

    const updated = await server.prisma.$transaction(async (tx) => {
      const saved = await tx.documentDiscrepancy.update({
        where: { id: discrepancy.id, orgId: access.ownerOrgId },
        data: {
          reviewStatus,
          resolvedBy: isResolved ? actorId : discrepancy.resolvedBy,
          resolvedAt: isResolved ? now : discrepancy.resolvedAt,
        },
      });

      if (discrepancy.correctionTaskId) {
        if (isResolved) {
          await tx.issue.updateMany({
            where: { id: discrepancy.correctionTaskId, orgId: access.ownerOrgId },
            data: {
              status: 'resolved',
              resolvedAt: now,
              resolvedBy: actorId,
              resolution: trimmedNotes || `Discrepancy marked ${reviewStatus}`,
            },
          });
        } else if (trimmedNotes) {
          await tx.issue.updateMany({
            where: { id: discrepancy.correctionTaskId, orgId: access.ownerOrgId },
            data: {
              resolution: trimmedNotes,
            },
          });
        }
      }

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'document_discrepancy',
          entityId: discrepancy.id,
          action: 'oneship.discrepancy_resolved',
          description: `Discrepancy on ${discrepancy.fieldName} updated to ${reviewStatus}${trimmedNotes ? `: ${trimmedNotes}` : ''}`,
          userId: actorId,
          changes: {
            shipmentId: discrepancy.shipmentId,
            fieldName: discrepancy.fieldName,
            previousStatus: discrepancy.reviewStatus,
            reviewStatus,
            resolutionNotes: trimmedNotes || null,
            resolvedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId: discrepancy.shipmentId,
          eventType: 'oneship.discrepancy_resolved',
          description: `Discrepancy on ${discrepancy.fieldName} marked ${reviewStatus}${trimmedNotes ? ` (${trimmedNotes})` : ''}`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            discrepancyId: discrepancy.id,
            fieldName: discrepancy.fieldName,
            reviewStatus,
            resolutionNotes: trimmedNotes || null,
            resolvedBy: actorId,
            resolvedByOrgId: callerOrgId,
            correctionTaskId: discrepancy.correctionTaskId,
          } as Prisma.InputJsonValue,
        },
      });

      const discEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_UPDATED,
        orgId: access.ownerOrgId,
        shipmentId: discrepancy.shipmentId,
        sourceRevision: `discrepancy:${discrepancy.id}:${reviewStatus}`,
        actorId,
        payload: { discrepancyId: discrepancy.id, reviewStatus },
      });
      const discEvtPersisted = await persistOneShipOutboxEvent(tx, discEvt);

      return { saved, discEvt, discEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(updated.discEvt, updated.discEvtPersisted);

    return { data: updated.saved, error: null };
  });

  // 10. GET /api/v1/oneship/shipments/:shipmentId/tasks
  server.get('/api/v1/oneship/shipments/:shipmentId/tasks', {
    schema: {
      description: 'List correction tasks (Issues) associated with a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const tasks = await server.prisma.issue.findMany({
      where: {
        orgId: access.ownerOrgId,
        sourceEntityType: 'shipment',
        sourceEntityId: shipmentId,
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    return { data: tasks, error: null };
  });

  // 11. GET /api/v1/oneship/shipments/:shipmentId/timeline
  server.get('/api/v1/oneship/shipments/:shipmentId/timeline', {
    schema: {
      description: 'Get the shared chronological timeline (ShipmentEvent[]) for a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const events = await server.prisma.shipmentEvent.findMany({
      where: {
        shipmentId,
        shipment: { orgId: access.ownerOrgId },
      },
      orderBy: [{ eventTime: 'desc' }],
    });

    return { data: events, error: null };
  });

  // 12. GET /api/v1/oneship/shipments/:shipmentId/export
  server.get('/api/v1/oneship/shipments/:shipmentId/export', {
    schema: {
      description:
        'Export a structured Verified-Packet JSON bundle for a shipment containing shipment metadata, partners, all document versions with verification state and extracted fields, discrepancies with linked correction tasks, and chronological correction history.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { shipmentId } = req.params as { shipmentId: string };

    // Per-actor sliding-window rate limit
    const rateKey = `shipment_export:${callerOrgId}:${actorId ?? 'anon'}`;
    const rateLimit = checkAndRecordActorRateLimit(rateKey);
    if (!rateLimit.allowed) {
      await server.prisma.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'security',
          entityId: actorId ?? callerOrgId,
          action: 'security.rate_limit_exceeded',
          description: `Rate limit exceeded on shipment packet export for ${shipmentId}`,
          userId: actorId,
          changes: {
            route: 'GET /api/v1/oneship/shipments/:shipmentId/export',
            shipmentId,
            limit: rateLimit.limit,
            actorKey: rateKey,
          } as Prisma.InputJsonValue,
        },
      });
      reply.header('Retry-After', String(rateLimit.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Rate limit exceeded. Please retry later.' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const shipment = await server.prisma.shipment.findFirst({
      where: { id: shipmentId, orgId: access.ownerOrgId },
      select: {
        id: true,
        orgId: true,
        reference: true,
        status: true,
        origin: { select: { id: true, name: true, city: true, country: true } },
        destination: { select: { id: true, name: true, city: true, country: true } },
        customer: { select: { id: true, name: true } },
        externalReferences: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, refType: true, refValue: true, source: true, createdAt: true },
        },
        partners: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            partnerOrgId: true,
            partnerRole: true,
            status: true,
            acceptedAt: true,
          },
        },
      },
    });

    if (!shipment) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

    const [orgRows, documentVersions, discrepancyRows, eventRows] = await Promise.all([
      server.prisma.organization.findMany({
        where: {
          id: {
            in: Array.from(new Set([shipment.orgId, ...shipment.partners.map((p) => p.partnerOrgId)])),
          },
        },
        select: { id: true, name: true },
      }),
      server.prisma.documentVersion.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        include: {
          attachment: {
            select: { fileName: true, mimeType: true, fileSize: true, description: true },
          },
          extractionResults: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              documentType: true,
              schemaVersion: true,
              fields: true,
              warnings: true,
              model: true,
              isCachedFallback: true,
              verificationStatus: true,
              verifiedBy: true,
              verifiedAt: true,
            },
          },
        },
        orderBy: [{ documentType: 'asc' }, { version: 'desc' }],
      }),
      server.prisma.documentDiscrepancy.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        orderBy: [{ createdAt: 'asc' }],
      }),
      server.prisma.shipmentEvent.findMany({
        where: {
          shipmentId,
          shipment: { orgId: access.ownerOrgId },
        },
        orderBy: [{ eventTime: 'asc' }],
      }),
    ]);

    const taskIds = discrepancyRows
      .map((d) => d.correctionTaskId)
      .filter((id): id is string => Boolean(id));

    const issues = taskIds.length
      ? await server.prisma.issue.findMany({
          where: { orgId: access.ownerOrgId, id: { in: taskIds } },
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            resolution: true,
            resolvedAt: true,
          },
        })
      : [];
    const issueById = new Map(issues.map((issue) => [issue.id, issue]));
    const orgNameById = new Map(orgRows.map((o) => [o.id, o.name]));

    const partners = shipment.partners.map((p) => ({
      partnerOrgId: p.partnerOrgId,
      partnerOrgName: orgNameById.get(p.partnerOrgId) ?? null,
      partnerRole: p.partnerRole,
      status: p.status,
      acceptedAt: p.acceptedAt,
    }));

    const documents = documentVersions.map((doc) => {
      const extraction = doc.extractionResults[0] ?? null;
      const verificationStatus: 'VERIFIED' | 'UNVERIFIED' =
        extraction?.verificationStatus === 'VERIFIED' ? 'VERIFIED' : 'UNVERIFIED';

      return {
        id: doc.id,
        documentGroupId: doc.documentGroupId,
        documentType: doc.documentType,
        version: doc.version,
        isLatest: doc.isLatest,
        uploadedByOrgId: doc.uploadedByOrgId,
        uploadedBy: doc.uploadedBy,
        createdAt: doc.createdAt,
        sha256: extractDocumentSha256(doc.attachment?.description),
        attachment: doc.attachment
          ? {
              fileName: doc.attachment.fileName,
              mimeType: doc.attachment.mimeType,
              fileSize: doc.attachment.fileSize,
            }
          : null,
        approvalStatus: doc.approvalStatus,
        approvedBy: doc.approvedBy,
        approvedAt: doc.approvedAt,
        verificationStatus,
        verifiedBy: extraction?.verifiedBy ?? null,
        verifiedAt: extraction?.verifiedAt ?? null,
        isCachedFallback: extraction?.isCachedFallback ?? false,
        schemaVersion: extraction?.schemaVersion ?? null,
        model: extraction?.model ?? null,
        warnings: extraction?.warnings ?? [],
        extractedFields: extraction?.fields ?? {},
      };
    });

    const discrepancies = discrepancyRows.map((d) => {
      const task = d.correctionTaskId ? (issueById.get(d.correctionTaskId) ?? null) : null;
      return {
        id: d.id,
        documentIds: d.documentIds,
        fieldName: d.fieldName,
        discrepancyType: d.discrepancyType,
        valueA: d.valueA,
        valueB: d.valueB,
        valueShipment: d.valueShipment,
        severity: d.severity,
        explanation: d.explanation,
        recommendedAction: d.recommendedAction,
        reviewStatus: d.reviewStatus,
        resolvedBy: d.resolvedBy,
        resolvedAt: d.resolvedAt,
        createdAt: d.createdAt,
        correctionTask: task
          ? {
              id: task.id,
              title: task.title,
              status: task.status,
              priority: task.priority,
              resolution: task.resolution,
              resolvedAt: task.resolvedAt,
            }
          : null,
      };
    });

    const correctionHistory = eventRows.map((evt) => ({
      id: evt.id,
      eventType: evt.eventType,
      description: evt.description,
      source: evt.source,
      eventTime: evt.eventTime,
      rawPayload: evt.rawPayload,
    }));

    const latestDocuments = documents.filter((d) => d.isLatest);
    const unverifiedDocumentCount = latestDocuments.filter(
      (d) => d.approvalStatus !== 'APPROVED' || d.verificationStatus !== 'VERIFIED',
    ).length;
    const openDiscrepancyCount = discrepancies.filter((d) => d.reviewStatus === 'OPEN').length;
    const fullyVerified =
      latestDocuments.length > 0 && unverifiedDocumentCount === 0 && openDiscrepancyCount === 0;

    const generatedAt = new Date().toISOString();
    const schemaVersion = 'oneship-verified-packet-v1';

    await server.prisma.auditLog.create({
      data: {
        orgId: access.ownerOrgId,
        entityType: 'shipment',
        entityId: shipmentId,
        action: 'shipment.packet_exported',
        description: `Exported verified packet for shipment ${shipment.reference} (fullyVerified=${fullyVerified}, unverifiedDocuments=${unverifiedDocumentCount}, openDiscrepancies=${openDiscrepancyCount})`,
        userId: actorId,
        changes: {
          schemaVersion,
          exportedByOrgId: callerOrgId,
          fullyVerified,
          unverifiedDocumentCount,
          openDiscrepancyCount,
          documentCount: documents.length,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      data: {
        schemaVersion,
        disclaimer:
          'Export format for downstream systems; not an integration with Logi-Sys or Live IMPEX.',
        generatedAt,
        fullyVerified,
        unverifiedDocumentCount,
        openDiscrepancyCount,
        shipment: {
          id: shipment.id,
          reference: shipment.reference,
          status: shipment.status,
          origin: shipment.origin,
          destination: shipment.destination,
          customer: shipment.customer,
          externalReferences: shipment.externalReferences,
        },
        partners,
        documents,
        discrepancies,
        correctionHistory,
      },
      error: null,
    };
  });

  // 13. GET /api/v1/oneship/shipments/:shipmentId/readiness
  server.get('/api/v1/oneship/shipments/:shipmentId/readiness', {
    schema: {
      description: 'Compute deterministic shipment readiness score, checks, and verification blockers.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const [documentVersions, discrepancies, tasks] = await Promise.all([
      server.prisma.documentVersion.findMany({
        where: { orgId: access.ownerOrgId, shipmentId, isLatest: true },
        include: {
          attachment: { select: { fileName: true } },
          processingJobs: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true },
          },
          extractionResults: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, verificationStatus: true },
          },
        },
      }),
      server.prisma.documentDiscrepancy.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        select: {
          id: true,
          fieldName: true,
          discrepancyType: true,
          severity: true,
          reviewStatus: true,
          explanation: true,
        },
      }),
      server.prisma.issue.findMany({
        where: {
          orgId: access.ownerOrgId,
          sourceEntityType: 'shipment',
          sourceEntityId: shipmentId,
        },
        select: {
          id: true,
          title: true,
          status: true,
          priority: true,
          assigneeName: true,
        },
      }),
    ]);

    const readiness = assessShipmentReadiness({
      documents: documentVersions.map((doc) => {
        const latestJob = doc.processingJobs?.[0] ?? null;
        const latestExtraction = doc.extractionResults?.[0] ?? null;
        const extractionCompleted =
          Boolean(latestExtraction) &&
          (!latestJob || latestJob.status === 'COMPLETED' || latestJob.status === 'NEEDS_REVIEW');

        return {
          id: doc.id,
          documentType: doc.documentType,
          version: doc.version,
          isLatest: doc.isLatest,
          approvalStatus: doc.approvalStatus,
          fileName: doc.attachment?.fileName ?? null,
          extractionCompleted,
          verificationStatus: latestExtraction?.verificationStatus ?? null,
        };
      }),
      discrepancies,
      tasks,
    });

    return { data: readiness, error: null };
  });

  // 14. DELETE /api/v1/oneship/shipments/:shipmentId/partners/:partnerId
  server.delete('/api/v1/oneship/shipments/:shipmentId/partners/:partnerId', {
    schema: {
      description: 'Revoke a partner organization’s access to a shipment. Owner only.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId', 'partnerId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
          partnerId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { shipmentId, partnerId } = req.params as { shipmentId: string; partnerId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'invite_partner',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const existing = await server.prisma.shipmentPartner.findFirst({
      where: { id: partnerId, shipmentId, orgId: access.ownerOrgId },
    });

    if (!existing) {
      reply.code(404);
      return { data: null, error: 'Shipment partner not found' };
    }

    const now = new Date();
    const revoked = await server.prisma.$transaction(async (tx) => {
      const updated = await tx.shipmentPartner.update({
        where: { id: existing.id, orgId: access.ownerOrgId },
        data: { status: 'REVOKED' },
      });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'shipment_partner',
          entityId: existing.id,
          action: 'partner.revoked',
          description: `Revoked partner access for org ${existing.partnerOrgId} (${existing.partnerRole})`,
          userId: actorId,
          changes: {
            shipmentId,
            partnerOrgId: existing.partnerOrgId,
            partnerRole: existing.partnerRole,
            previousStatus: existing.status,
            status: 'REVOKED',
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'oneship.partner_revoked',
          description: `Revoked partner access (${existing.partnerRole})`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            partnerId: existing.id,
            partnerOrgId: existing.partnerOrgId,
            partnerRole: existing.partnerRole,
            revokedBy: actorId,
          } as Prisma.InputJsonValue,
        },
      });

      const revokeEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.PARTNER_REVOKED,
        orgId: access.ownerOrgId,
        shipmentId,
        sourceRevision: `partner:${existing.id}:REVOKED`,
        actorId,
        payload: { partnerId: existing.id, partnerOrgId: existing.partnerOrgId },
      });
      const revokeEvtPersisted = await persistOneShipOutboxEvent(tx, revokeEvt);

      return { updated, revokeEvt, revokeEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(revoked.revokeEvt, revoked.revokeEvtPersisted);

    return { data: revoked.updated, error: null };
  });

  // 15. PATCH /api/v1/oneship/tasks/:taskId
  server.patch('/api/v1/oneship/tasks/:taskId', {
    schema: {
      description: 'Update status, assigneeName, or resolution of a shipment correction task (Issue).',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['taskId'],
        properties: {
          taskId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['open', 'in_progress', 'resolved', 'closed'] },
          assigneeName: { type: 'string', maxLength: 200 },
          resolution: { type: 'string', maxLength: 2000 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { taskId } = req.params as { taskId: string };
    const body = (req.body ?? {}) as {
      status?: 'open' | 'in_progress' | 'resolved' | 'closed';
      assigneeName?: string;
      resolution?: string;
    };

    if (
      body.status === undefined &&
      body.assigneeName === undefined &&
      body.resolution === undefined
    ) {
      reply.code(400);
      return { data: null, error: 'At least one of status, assigneeName, or resolution must be provided' };
    }

    // tenancy-exempt: verifies shipment access and ownerOrgId match via assertShipmentAccess below
    const issue = await server.prisma.issue.findFirst({
      where: {
        id: taskId,
        sourceEntityType: 'shipment',
      },
    });

    if (!issue || !issue.sourceEntityId) {
      reply.code(404);
      return { data: null, error: 'Task not found' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId: issue.sourceEntityId,
        callerOrgId,
        action: 'resolve_discrepancy',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    if (issue.orgId !== access.ownerOrgId) {
      reply.code(404);
      return { data: null, error: 'Task not found' };
    }

    const now = new Date();
    const updateData: Prisma.IssueUpdateInput = {};
    if (body.status !== undefined) {
      updateData.status = body.status;
      if (body.status === 'resolved' || body.status === 'closed') {
        updateData.resolvedAt = now;
        updateData.resolvedBy = actorId;
      } else {
        updateData.resolvedAt = null;
        updateData.resolvedBy = null;
      }
    }
    if (body.assigneeName !== undefined) {
      updateData.assigneeName = body.assigneeName.trim() || null;
    }
    if (body.resolution !== undefined) {
      updateData.resolution = body.resolution.trim() || null;
    }

    const updated = await server.prisma.$transaction(async (tx) => {
      const saved = await tx.issue.update({
        where: { id: issue.id, orgId: access.ownerOrgId },
        data: updateData,
      });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'issue',
          entityId: issue.id,
          action: 'task.updated',
          description: `Updated task "${issue.title}"${body.status ? ` (status: ${body.status})` : ''}`,
          userId: actorId,
          changes: {
            shipmentId: issue.sourceEntityId,
            previousStatus: issue.status,
            status: body.status ?? issue.status,
            assigneeName: body.assigneeName !== undefined ? (body.assigneeName.trim() || null) : issue.assigneeName,
            resolution: body.resolution !== undefined ? (body.resolution.trim() || null) : issue.resolution,
            updatedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId: issue.sourceEntityId!,
          eventType: 'oneship.task_updated',
          description: `Task "${issue.title}" updated${body.status ? ` to ${body.status}` : ''}`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            taskId: issue.id,
            status: body.status ?? issue.status,
            assigneeName: body.assigneeName !== undefined ? (body.assigneeName.trim() || null) : issue.assigneeName,
            resolution: body.resolution !== undefined ? (body.resolution.trim() || null) : issue.resolution,
            updatedBy: actorId,
            updatedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      const taskEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.TASK_UPDATED,
        orgId: access.ownerOrgId,
        shipmentId: issue.sourceEntityId!,
        sourceRevision: `task:${issue.id}:${body.status ?? issue.status}:${now.toISOString()}`,
        actorId,
        payload: { taskId: issue.id, status: body.status ?? issue.status },
      });
      const taskEvtPersisted = await persistOneShipOutboxEvent(tx, taskEvt);

      return { saved, taskEvt, taskEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(updated.taskEvt, updated.taskEvtPersisted);

    return { data: updated.saved, error: null };
  });

  // 16. GET /api/v1/oneship/notifications
  server.get('/api/v1/oneship/notifications', {
    schema: {
      description: 'List latest 30 notifications for the authenticated user in the caller organization.',
      tags: ['OneShip Collaboration'],
    },
  }, async (req) => {
    const callerOrgId = req.orgId!;
    const userId = req.user?.sub;

    if (!userId) {
      return { data: [], error: null };
    }

    const notifications = await server.prisma.notification.findMany({
      where: {
        userId,
        orgId: callerOrgId,
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    return { data: notifications, error: null };
  });

  // 17. GET /api/v1/oneship/shipments/:shipmentId/documents/:documentGroupId/diff
  server.get('/api/v1/oneship/shipments/:shipmentId/documents/:documentGroupId/diff', {
    schema: {
      description: 'Compare extracted logistics-v1 fields between two versions of a document group.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId', 'documentGroupId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
          documentGroupId: { type: 'string', minLength: 1, maxLength: 128 },
        },
      },
      querystring: {
        type: 'object',
        properties: {
          fromVersion: { type: 'integer', minimum: 1 },
          toVersion: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId, documentGroupId } = req.params as {
      shipmentId: string;
      documentGroupId: string;
    };
    const query = (req.query ?? {}) as {
      fromVersion?: number | string;
      toVersion?: number | string;
    };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const versions = await server.prisma.documentVersion.findMany({
      where: {
        orgId: access.ownerOrgId,
        shipmentId,
        documentGroupId,
      },
      include: {
        attachment: {
          select: { fileName: true, description: true },
        },
        extractionResults: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, fields: true, verificationStatus: true },
        },
      },
      orderBy: [{ version: 'asc' }],
    });

    if (versions.length < 2) {
      reply.code(400);
      return {
        data: null,
        error: 'At least 2 document versions are required to compute a version diff',
      };
    }

    const parsedFrom = query.fromVersion !== undefined ? Number(query.fromVersion) : undefined;
    const parsedTo = query.toVersion !== undefined ? Number(query.toVersion) : undefined;

    const fromDoc =
      parsedFrom !== undefined
        ? versions.find((v) => v.version === parsedFrom)
        : versions[versions.length - 2];
    const toDoc =
      parsedTo !== undefined
        ? versions.find((v) => v.version === parsedTo)
        : versions[versions.length - 1];

    if (!fromDoc || !toDoc) {
      reply.code(404);
      return {
        data: null,
        error: 'Requested document version not found in document group',
      };
    }

    const fromFields = ((fromDoc.extractionResults?.[0]?.fields ?? {}) as Record<string, unknown>);
    const toFields = ((toDoc.extractionResults?.[0]?.fields ?? {}) as Record<string, unknown>);

    const changes = LOGISTICS_V1_DIFF_FIELDS.map((fieldName) => {
      const prev = readExtractedField(fromFields, fieldName);
      const curr = readExtractedField(toFields, fieldName);
      const prevEmpty = isEmptyDiffValue(prev.value);
      const currEmpty = isEmptyDiffValue(curr.value);

      let changeType: 'CHANGED' | 'ADDED' | 'REMOVED' | 'UNCHANGED';
      if (prevEmpty && currEmpty) {
        changeType = 'UNCHANGED';
      } else if (prevEmpty && !currEmpty) {
        changeType = 'ADDED';
      } else if (!prevEmpty && currEmpty) {
        changeType = 'REMOVED';
      } else if (JSON.stringify(prev.value) === JSON.stringify(curr.value)) {
        changeType = 'UNCHANGED';
      } else {
        changeType = 'CHANGED';
      }

      return {
        fieldName,
        previousValue: prev.value,
        currentValue: curr.value,
        changeType,
        previousSnippet: prev.snippet,
        currentSnippet: curr.snippet,
      };
    });

    const changedCount = changes.filter((c) => c.changeType !== 'UNCHANGED').length;

    const shipmentDiscrepancies = await server.prisma.documentDiscrepancy.findMany({
      where: { orgId: access.ownerOrgId, shipmentId },
      orderBy: [{ createdAt: 'desc' }],
    });

    const relevantDiscrepancies = shipmentDiscrepancies.filter((d) => {
      const docIds = Array.isArray(d.documentIds) ? d.documentIds : [];
      return docIds.includes(fromDoc.id) || docIds.includes(toDoc.id);
    });

    const resolvedDiscrepancies = relevantDiscrepancies.filter(
      (d) => d.reviewStatus === 'CORRECTED' || d.reviewStatus === 'DISMISSED',
    );
    const openDiscrepancies = relevantDiscrepancies.filter(
      (d) => d.reviewStatus === 'OPEN' || d.reviewStatus === 'ACKNOWLEDGED',
    );

    return {
      data: {
        documentGroupId,
        documentType: toDoc.documentType,
        fromVersion: {
          id: fromDoc.id,
          version: fromDoc.version,
          fileName: fromDoc.attachment?.fileName ?? null,
          sha256: extractDocumentSha256(fromDoc.attachment?.description),
        },
        toVersion: {
          id: toDoc.id,
          version: toDoc.version,
          fileName: toDoc.attachment?.fileName ?? null,
          sha256: extractDocumentSha256(toDoc.attachment?.description),
        },
        changedCount,
        changes,
        resolvedDiscrepancies,
        openDiscrepancies,
      },
      error: null,
    };
  });

  // 18. GET /api/v1/oneship/discrepancies/:discrepancyId/comments
  server.get('/api/v1/oneship/discrepancies/:discrepancyId/comments', {
    schema: {
      description: 'List discussion comments on a cross-document discrepancy.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['discrepancyId'],
        properties: {
          discrepancyId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { discrepancyId } = req.params as { discrepancyId: string };

    const discrepancy = await server.prisma.documentDiscrepancy.findFirst({
      where: {
        id: discrepancyId,
        OR: [
          { orgId: callerOrgId },
          { shipment: { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } } },
        ],
      },
    });

    if (!discrepancy) {
      reply.code(404);
      return { data: null, error: 'Discrepancy not found' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId: discrepancy.shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const comments = await server.prisma.comment.findMany({
      where: {
        orgId: access.ownerOrgId,
        entityType: 'document_discrepancy',
        entityId: discrepancyId,
        deletedAt: null,
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    return { data: comments, error: null };
  });

  // 19. POST /api/v1/oneship/discrepancies/:discrepancyId/comments
  server.post('/api/v1/oneship/discrepancies/:discrepancyId/comments', {
    schema: {
      description: 'Add a discussion comment to a cross-document discrepancy.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['discrepancyId'],
        properties: {
          discrepancyId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['body'],
        additionalProperties: false,
        properties: {
          body: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const actorEmail = req.user?.email ?? 'Unknown User';
    const { discrepancyId } = req.params as { discrepancyId: string };
    const { body } = (req.body ?? {}) as { body?: string };

    const trimmedBody = typeof body === 'string' ? body.trim() : '';
    if (trimmedBody.length < 1 || trimmedBody.length > 2000) {
      reply.code(400);
      return {
        data: null,
        error: 'Comment body is required and must be between 1 and 2000 characters',
      };
    }

    const discrepancy = await server.prisma.documentDiscrepancy.findFirst({
      where: {
        id: discrepancyId,
        OR: [
          { orgId: callerOrgId },
          { shipment: { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } } },
        ],
      },
    });

    if (!discrepancy) {
      reply.code(404);
      return { data: null, error: 'Discrepancy not found' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId: discrepancy.shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const now = new Date();
    const { comment, commentEvt, commentEvtPersisted } = await server.prisma.$transaction(async (tx) => {
      const created = await tx.comment.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'document_discrepancy',
          entityId: discrepancyId,
          authorId: actorId,
          authorName: actorEmail,
          authorType: 'user',
          body: trimmedBody,
          visibleToCustomer: true,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'document_discrepancy',
          entityId: discrepancyId,
          action: 'discrepancy.comment_added',
          description: `Comment added on discrepancy for ${discrepancy.fieldName}`,
          userId: actorId,
          userName: actorEmail,
          changes: {
            shipmentId: discrepancy.shipmentId,
            commentId: created.id,
            fieldName: discrepancy.fieldName,
            authorOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId: discrepancy.shipmentId,
          eventType: 'oneship.discrepancy_comment_added',
          description: `${actorEmail} commented on ${discrepancy.fieldName} discrepancy`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            discrepancyId,
            commentId: created.id,
            fieldName: discrepancy.fieldName,
            authorId: actorId,
            authorName: actorEmail,
            authorOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      const evt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.DISCREPANCY_COMMENTED,
        orgId: access.ownerOrgId,
        shipmentId: discrepancy.shipmentId,
        sourceRevision: `comment:${created.id}`,
        actorId,
        payload: {
          discrepancyId,
          commentId: created.id,
          fieldName: discrepancy.fieldName,
        },
      });
      const persisted = await persistOneShipOutboxEvent(tx, evt);
      return { comment: created, commentEvt: evt, commentEvtPersisted: persisted };
    });
    await fanOutOneShipOutboxEvent(commentEvt, commentEvtPersisted, server.prisma);

    reply.code(201);
    return { data: comment, error: null };
  });

  // 20. GET /api/v1/oneship/security/overview
  server.get('/api/v1/oneship/security/overview', {
    schema: {
      description: 'Security & Audit Centre overview scoped strictly to the caller organization.',
      tags: ['OneShip Collaboration'],
      querystring: {
        type: 'object',
        properties: {
          action: { type: 'string', maxLength: 120 },
          entityType: { type: 'string', maxLength: 120 },
        },
      },
    },
  }, async (req) => {
    const callerOrgId = req.orgId!;
    const query = (req.query ?? {}) as {
      action?: string;
      entityType?: string;
    };

    const actionFilter = query.action?.trim() || undefined;
    const entityTypeFilter = query.entityType?.trim() || undefined;

    const auditWhere: Prisma.AuditLogWhereInput = {
      orgId: callerOrgId,
      ...(actionFilter ? { action: actionFilter } : {}),
      ...(entityTypeFilter ? { entityType: entityTypeFilter } : {}),
    };

    const [
      allOrgAuditLogs,
      recentAuditLogs,
      integrationEvents,
      apiKeys,
      partnerRows,
      documentVersions,
    ] = await Promise.all([
      server.prisma.auditLog.findMany({
        where: { orgId: callerOrgId },
        select: { id: true, action: true, entityType: true },
        orderBy: { createdAt: 'desc' },
      }),
      server.prisma.auditLog.findMany({
        where: auditWhere,
        select: {
          id: true,
          orgId: true,
          entityType: true,
          entityId: true,
          action: true,
          description: true,
          changes: true,
          userId: true,
          userName: true,
          ipAddress: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      server.prisma.integrationEvent.findMany({
        where: { orgId: callerOrgId },
        select: {
          id: true,
          source: true,
          externalShipmentId: true,
          shipmentId: true,
          eventType: true,
          status: true,
          errorMessage: true,
          receivedAt: true,
        },
        orderBy: { receivedAt: 'desc' },
        take: 200,
      }),
      server.prisma.apiKey.findMany({
        where: { orgId: callerOrgId },
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          active: true,
          lastUsedAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      server.prisma.shipmentPartner.findMany({
        where: { orgId: callerOrgId },
        include: {
          shipment: {
            select: { id: true, reference: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      server.prisma.documentVersion.findMany({
        where: { orgId: callerOrgId },
        select: {
          id: true,
          approvalStatus: true,
          isLatest: true,
        },
      }),
    ]);

    const partnerOrgIds = Array.from(new Set(partnerRows.map((p) => p.partnerOrgId)));
    const partnerOrgs = partnerOrgIds.length
      ? await server.prisma.organization.findMany({
          where: { id: { in: partnerOrgIds } },
          select: { id: true, name: true },
        })
      : [];
    const orgNameById = new Map(partnerOrgs.map((o) => [o.id, o.name]));

    const totalAuditEvents = allOrgAuditLogs.length;
    const documentDownloads = allOrgAuditLogs.filter((a) => a.action === 'document.downloaded').length;
    const partnerChanges = allOrgAuditLogs.filter(
      (a) => a.entityType === 'shipment_partner' || a.action.includes('partner'),
    ).length;
    const integrityFailures = allOrgAuditLogs.filter(
      (a) => a.action === 'document.integrity_failed',
    ).length;

    const rejectedEvents = integrationEvents.filter((e) => e.status.startsWith('REJECTED'));
    const rejectedWebhooks = rejectedEvents.length;
    const processedWebhooks = integrationEvents.filter((e) => e.status === 'PROCESSED').length;
    const recentRejectedWebhooks = rejectedEvents.slice(0, 20);

    const activeApiKeys = apiKeys.filter((k) => k.active).length;
    const revokedApiKeys = apiKeys.filter((k) => !k.active).length;

    const verifiedDocuments = documentVersions.filter((d) => d.approvalStatus === 'APPROVED').length;
    const unverifiedDocuments = documentVersions.filter((d) => d.approvalStatus !== 'APPROVED').length;

    const partnerGrants = partnerRows.map((p) => ({
      id: p.id,
      shipmentId: p.shipmentId,
      shipmentReference: p.shipment?.reference ?? null,
      partnerOrgId: p.partnerOrgId,
      partnerOrgName: orgNameById.get(p.partnerOrgId) ?? null,
      partnerRole: p.partnerRole,
      status: p.status,
      invitedEmail: p.invitedEmail,
      acceptedAt: p.acceptedAt,
      createdAt: p.createdAt,
    }));

    const status: 'HEALTHY' | 'ATTENTION' =
      rejectedWebhooks > 0 || integrityFailures > 0 ? 'ATTENTION' : 'HEALTHY';

    return {
      data: {
        status,
        summary: {
          totalAuditEvents,
          documentDownloads,
          partnerChanges,
          rejectedWebhooks,
          processedWebhooks,
          activeApiKeys,
          revokedApiKeys,
          verifiedDocuments,
          unverifiedDocuments,
        },
        recentAuditLogs,
        recentRejectedWebhooks,
        partnerGrants,
      },
      error: null,
    };
  });

  // 21. POST /api/v1/oneship/security/revoke-sessions
  server.post('/api/v1/oneship/security/revoke-sessions', {
    schema: {
      description: 'Revoke all active sessions for the authenticated user and record an audit event.',
      tags: ['OneShip Collaboration'],
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const actorEmail = req.user?.email ?? null;

    if (!actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    // tenancy-exempt: Session is scoped to the authenticated user (req.user.sub)
    const deleted = await server.prisma.session.deleteMany({
      where: { userId: actorId },
    });

    await server.prisma.auditLog.create({
      data: {
        orgId: callerOrgId,
        entityType: 'user',
        entityId: actorId,
        action: 'security.sessions_revoked',
        description: `Revoked ${deleted.count} active session(s) for ${actorEmail ?? actorId}`,
        userId: actorId,
        userName: actorEmail,
        changes: {
          revokedCount: deleted.count,
          callerOrgId,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      data: { revokedCount: deleted.count },
      error: null,
    };
  });

  // 22. GET /api/v1/oneship/shipments/:shipmentId/sla
  server.get('/api/v1/oneship/shipments/:shipmentId/sla', {
    schema: {
      description: 'Compute deterministic SLA deadlines, overdue items, compliance rate, and escalation status for a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const [discrepancies, tasks] = await Promise.all([
      server.prisma.documentDiscrepancy.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        select: {
          id: true,
          fieldName: true,
          severity: true,
          reviewStatus: true,
          createdAt: true,
          resolvedAt: true,
        },
      }),
      server.prisma.issue.findMany({
        where: {
          orgId: access.ownerOrgId,
          sourceEntityType: 'shipment',
          sourceEntityId: shipmentId,
        },
        select: {
          id: true,
          title: true,
          priority: true,
          status: true,
          assigneeName: true,
          createdAt: true,
          resolvedAt: true,
        },
      }),
    ]);

    const sla = assessShipmentSla({ discrepancies, tasks });
    return { data: sla, error: null };
  });

  // 23. POST /api/v1/oneship/shipments/:shipmentId/sla/escalate
  server.post('/api/v1/oneship/shipments/:shipmentId/sla/escalate', {
    schema: {
      description: 'Escalate overdue SLA items on a shipment by notifying owning organization users and logging audit/timeline events.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        properties: {
          reason: { type: 'string', maxLength: 1000 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { shipmentId } = req.params as { shipmentId: string };
    const body = (req.body ?? {}) as { reason?: string };
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'resolve_discrepancy',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const [discrepancies, tasks] = await Promise.all([
      server.prisma.documentDiscrepancy.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        select: {
          id: true,
          fieldName: true,
          severity: true,
          reviewStatus: true,
          createdAt: true,
          resolvedAt: true,
        },
      }),
      server.prisma.issue.findMany({
        where: {
          orgId: access.ownerOrgId,
          sourceEntityType: 'shipment',
          sourceEntityId: shipmentId,
        },
        select: {
          id: true,
          title: true,
          priority: true,
          status: true,
          assigneeName: true,
          createdAt: true,
          resolvedAt: true,
        },
      }),
    ]);

    const sla = assessShipmentSla({ discrepancies, tasks });
    const now = new Date();

    const { notifiedUserIds, slaEvt, slaEvtPersisted } = await server.prisma.$transaction(async (tx) => {
      const ownerUsers = tx.user?.findMany
        ? await tx.user.findMany({
            where: { organizationId: access.ownerOrgId, active: true },
            select: { id: true },
          })
        : [];

      const notifTitle = `SLA Escalation: Shipment ${access.shipment.reference}`;
      const notifBody =
        `${sla.overdueCount} overdue item(s) detected (SLA compliance ${sla.slaCompliancePercent}%).` +
        (reason ? ` Note: ${reason}` : '');

      if (tx.notification?.create) {
        for (const u of ownerUsers) {
          await tx.notification.create({
            data: {
              userId: u.id,
              orgId: access.ownerOrgId,
              title: notifTitle,
              body: notifBody,
              category: 'exception',
              severity: 'error',
              entityType: 'shipment',
              entityId: shipmentId,
              actionUrl: `/oneship/shipments/${shipmentId}`,
              eventType: 'oneship.sla_escalated',
            },
          });
        }
      }

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'shipment',
          entityId: shipmentId,
          action: 'sla.escalated',
          description: `Escalated SLA for shipment ${access.shipment.reference} (${sla.overdueCount} overdue item(s))`,
          userId: actorId,
          changes: {
            shipmentId,
            overdueCount: sla.overdueCount,
            slaCompliancePercent: sla.slaCompliancePercent,
            notifiedUserCount: ownerUsers.length,
            reason: reason || null,
            escalatedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'oneship.sla_escalated',
          description: `SLA escalation triggered (${sla.overdueCount} overdue item(s))${reason ? `: ${reason}` : ''}`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            overdueCount: sla.overdueCount,
            slaCompliancePercent: sla.slaCompliancePercent,
            notifiedUserCount: ownerUsers.length,
            reason: reason || null,
            escalatedBy: actorId,
            escalatedByOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      const evt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.SLA_ESCALATED,
        orgId: access.ownerOrgId,
        shipmentId,
        sourceRevision: `sla:${shipmentId}:${now.toISOString()}`,
        actorId,
        payload: {
          overdueCount: sla.overdueCount,
          slaCompliancePercent: sla.slaCompliancePercent,
          notifiedUserCount: ownerUsers.length,
        },
      });
      const persisted = await persistOneShipOutboxEvent(tx, evt);

      return {
        notifiedUserIds: ownerUsers.map((u) => u.id),
        slaEvt: evt,
        slaEvtPersisted: persisted,
      };
    });
    await fanOutOneShipOutboxEvent(slaEvt, slaEvtPersisted, server.prisma);

    return {
      data: {
        escalated: true,
        overdueCount: sla.overdueCount,
        notifiedCount: notifiedUserIds.length,
        sla,
      },
      error: null,
    };
  });

  // 24. POST /api/v1/oneship/shipments/:shipmentId/assistant/query
  server.post('/api/v1/oneship/shipments/:shipmentId/assistant/query', {
    schema: {
      description: 'Permission-scoped, read-only Shipment Intelligence Assistant grounded strictly in authorized shipment records.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['question'],
        additionalProperties: false,
        properties: {
          question: { type: 'string', minLength: 1, maxLength: 1000 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };
    const { question } = (req.body ?? {}) as { question?: string };

    // Authorization check FIRST — outsiders & revoked partners fail closed (404) before any data is read
    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const trimmedQuestion = typeof question === 'string' ? question.trim() : '';
    if (!trimmedQuestion) {
      reply.code(400);
      return { data: null, error: 'question is required' };
    }

    const [documentVersions, discrepancies, tasks, events] = await Promise.all([
      server.prisma.documentVersion.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        include: {
          attachment: { select: { fileName: true } },
          processingJobs: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true },
          },
          extractionResults: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, fields: true, verificationStatus: true },
          },
        },
        orderBy: [{ version: 'asc' }],
      }),
      server.prisma.documentDiscrepancy.findMany({
        where: { orgId: access.ownerOrgId, shipmentId },
        orderBy: [{ createdAt: 'desc' }],
      }),
      server.prisma.issue.findMany({
        where: {
          orgId: access.ownerOrgId,
          sourceEntityType: 'shipment',
          sourceEntityId: shipmentId,
        },
        orderBy: [{ createdAt: 'desc' }],
      }),
      server.prisma.shipmentEvent.findMany({
        where: {
          shipmentId,
          shipment: { orgId: access.ownerOrgId },
        },
        orderBy: [{ eventTime: 'desc' }],
        take: 30,
      }),
    ]);

    const readiness = assessShipmentReadiness({
      documents: documentVersions
        .filter((d) => d.isLatest)
        .map((doc) => {
          const latestJob = doc.processingJobs?.[0] ?? null;
          const latestExtraction = doc.extractionResults?.[0] ?? null;
          const extractionCompleted =
            Boolean(latestExtraction) &&
            (!latestJob || latestJob.status === 'COMPLETED' || latestJob.status === 'NEEDS_REVIEW');
          return {
            id: doc.id,
            documentType: doc.documentType,
            version: doc.version,
            isLatest: doc.isLatest,
            approvalStatus: doc.approvalStatus,
            fileName: doc.attachment?.fileName ?? null,
            extractionCompleted,
            verificationStatus: latestExtraction?.verificationStatus ?? null,
          };
        }),
      discrepancies,
      tasks,
    });

    const sla = assessShipmentSla({ discrepancies, tasks });

    const response = answerShipmentQuestion(trimmedQuestion, {
      shipment: {
        id: access.shipment.id,
        reference: access.shipment.reference,
        status: access.shipment.status,
      },
      documents: documentVersions.map((doc) => ({
        id: doc.id,
        documentGroupId: doc.documentGroupId,
        documentType: doc.documentType,
        version: doc.version,
        isLatest: doc.isLatest,
        approvalStatus: doc.approvalStatus,
        fileName: doc.attachment?.fileName ?? null,
        extractedFields: ((doc.extractionResults?.[0]?.fields ?? {}) as Record<string, unknown>),
      })),
      discrepancies: discrepancies.map((d) => ({
        id: d.id,
        fieldName: d.fieldName,
        discrepancyType: d.discrepancyType,
        severity: d.severity,
        reviewStatus: d.reviewStatus,
        valueA: d.valueA,
        valueB: d.valueB,
        explanation: d.explanation,
        recommendedAction: d.recommendedAction,
      })),
      readiness,
      sla,
      tasks: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        assigneeName: t.assigneeName,
      })),
      timeline: events.map((e) => ({
        eventType: e.eventType,
        description: e.description ?? '',
        eventTime: e.eventTime,
      })),
    });

    return { data: response, error: null };
  });

  const COMPLIANCE_OVERRIDE_ALLOWED_ROLES = new Set<string>(['OWNER', 'CUSTOMS_BROKER']);

  async function buildPhase4ComplianceContext(
    ownerOrgId: string,
    shipmentId: string,
    asOfDate?: Date,
  ) {
    const [shipment, documentVersions, overrides] = await Promise.all([
      server.prisma.shipment.findFirst({
        where: { id: shipmentId, orgId: ownerOrgId },
        include: {
          origin: { select: { country: true } },
          destination: { select: { country: true } },
        },
      }),
      server.prisma.documentVersion.findMany({
        where: { orgId: ownerOrgId, shipmentId },
        include: {
          attachment: { select: { fileName: true, description: true } },
          extractionResults: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { fields: true, verificationStatus: true },
          },
        },
        orderBy: [{ createdAt: 'asc' }],
      }),
      server.prisma.complianceFindingOverride?.findMany
        ? server.prisma.complianceFindingOverride.findMany({
            where: { orgId: ownerOrgId, shipmentId },
            orderBy: [{ createdAt: 'desc' }],
          })
        : Promise.resolve([]),
    ]);

    if (!shipment) return null;

    const overrideRefs: ComplianceOverrideReference[] = (overrides as any[]).map((ov) => ({
      id: ov.id,
      ruleId: ov.ruleId,
      ruleVersion: ov.ruleVersion,
      overrideDecision: ov.overrideDecision,
      justification: ov.justification,
      reviewerId: ov.reviewerId,
      reviewerRole: ov.reviewerRole,
      createdAt: ov.createdAt instanceof Date ? ov.createdAt.toISOString() : String(ov.createdAt),
      expiresAt: ov.expiresAt instanceof Date ? ov.expiresAt.toISOString() : (ov.expiresAt ?? null),
    }));

    const evaluation = evaluatePhase4Compliance({
      shipmentId,
      originCountry: shipment.origin?.country ?? null,
      destinationCountry: shipment.destination?.country ?? null,
      documents: documentVersions.map((doc) => ({
        id: doc.id,
        documentType: doc.documentType,
        version: doc.version,
        isLatest: doc.isLatest,
        approvalStatus: doc.approvalStatus,
        verificationStatus: doc.extractionResults?.[0]?.verificationStatus ?? null,
        fileName: doc.attachment?.fileName ?? null,
        sha256: extractDocumentSha256(doc.attachment?.description),
        sourcePage: 1,
        extractedFields: (doc.extractionResults?.[0]?.fields ?? null) as Record<string, unknown> | null,
      })),
      overrides: overrideRefs,
      asOfDate,
    });

    // Preserve backward-compatible `status` & `checks` alongside Phase 4 `overallStatus` & `findings`
    const legacyStatus =
      evaluation.overallStatus === 'FAIL'
        ? 'NON_COMPLIANT'
        : evaluation.overallStatus === 'REVIEW_REQUIRED'
          ? 'WARNINGS'
          : 'COMPLIANT';

    const legacyChecks = evaluation.findings.map((f) => ({
      code: f.ruleId,
      label: f.label,
      severity:
        f.severity === 'BLOCKING'
          ? 'REQUIRED'
          : f.severity === 'ADVISORY'
            ? 'RECOMMENDED'
            : 'WARNING',
      passed: f.effectiveStatus === 'PASS',
      detail: f.detail,
      sourceRef: f.documentVersionIds[0],
      status: f.status,
      effectiveStatus: f.effectiveStatus,
    }));

    return {
      evaluation,
      overrides: overrideRefs,
      legacyStatus,
      legacyChecks,
    };
  }

  // 25. GET /api/v1/oneship/shipments/:shipmentId/compliance
  server.get('/api/v1/oneship/shipments/:shipmentId/compliance', {
    schema: {
      description: 'Run Phase 4 deterministic pre-shipment trade compliance evaluation for the shipment corridor.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      querystring: {
        type: 'object',
        properties: {
          asOf: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };
    const { asOf } = (req.query ?? {}) as { asOf?: string };

    let asOfDate: Date | undefined;
    if (asOf) {
      const parsed = new Date(asOf);
      if (Number.isNaN(parsed.getTime())) {
        reply.code(400);
        return { data: null, error: 'Invalid asOf ISO-8601 timestamp' };
      }
      asOfDate = parsed;
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const ctx = await buildPhase4ComplianceContext(access.ownerOrgId, shipmentId, asOfDate);
    if (!ctx) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

    const snapshotCount = server.prisma.shipmentComplianceSnapshot?.count
      ? await server.prisma.shipmentComplianceSnapshot.count({
          where: { orgId: access.ownerOrgId, shipmentId },
        })
      : 0;

    return {
      data: {
        ...ctx.evaluation,
        status: ctx.legacyStatus,
        checks: ctx.legacyChecks,
        overrides: ctx.overrides,
        snapshotCount,
      },
      error: null,
    };
  });

  // 26. POST /api/v1/oneship/shipments/:shipmentId/compliance/evaluate
  server.post('/api/v1/oneship/shipments/:shipmentId/compliance/evaluate', {
    schema: {
      description: 'Evaluate Phase 4 trade compliance and persist an immutable ShipmentComplianceSnapshot (never overwrites prior snapshots).',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        properties: {
          asOf: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub ?? null;
    const { shipmentId } = req.params as { shipmentId: string };
    const { asOf } = (req.body ?? {}) as { asOf?: string };

    let asOfDate: Date | undefined;
    if (asOf) {
      const parsed = new Date(asOf);
      if (Number.isNaN(parsed.getTime())) {
        reply.code(400);
        return { data: null, error: 'Invalid asOf ISO-8601 timestamp' };
      }
      asOfDate = parsed;
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const ctx = await buildPhase4ComplianceContext(access.ownerOrgId, shipmentId, asOfDate);
    if (!ctx) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

    const evaluatedAt = new Date(ctx.evaluation.evaluatedAt);
    const snapshot = await server.prisma.$transaction(async (tx) => {
      const created = await tx.shipmentComplianceSnapshot.create({
        data: {
          orgId: access.ownerOrgId,
          shipmentId,
          corridor: ctx.evaluation.corridor,
          rulePackId: ctx.evaluation.rulePackId,
          rulePackVersion: ctx.evaluation.rulePackVersion,
          evaluatorVersion: ctx.evaluation.evaluatorVersion,
          evaluatedAt,
          evaluatedBy: actorId,
          overallStatus: ctx.evaluation.overallStatus,
          complianceScore: ctx.evaluation.complianceScore,
          findingsJson: ctx.evaluation.findings as unknown as Prisma.InputJsonValue,
          documentManifestJson: ctx.evaluation.documentManifest as unknown as Prisma.InputJsonValue,
          referenceDataVersionsJson: ctx.evaluation.referenceDataVersions as unknown as Prisma.InputJsonValue,
          disclaimer: ctx.evaluation.disclaimer,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'compliance_snapshot',
          entityId: created.id,
          action: 'compliance.snapshot_created',
          description: `Immutable compliance snapshot created (${ctx.evaluation.corridor} / ${ctx.evaluation.rulePackId}@${ctx.evaluation.rulePackVersion} -> ${ctx.evaluation.overallStatus})`,
          userId: actorId,
          changes: {
            shipmentId,
            snapshotId: created.id,
            corridor: ctx.evaluation.corridor,
            rulePackId: ctx.evaluation.rulePackId,
            rulePackVersion: ctx.evaluation.rulePackVersion,
            overallStatus: ctx.evaluation.overallStatus,
            complianceScore: ctx.evaluation.complianceScore,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'compliance.snapshot_created',
          description: `Trade compliance snapshot recorded: ${ctx.evaluation.overallStatus} (${ctx.evaluation.complianceScore}%) via ${ctx.evaluation.rulePackId} v${ctx.evaluation.rulePackVersion}`,
          source: 'system',
          eventTime: evaluatedAt,
          rawPayload: {
            snapshotId: created.id,
            corridor: ctx.evaluation.corridor,
            rulePackId: ctx.evaluation.rulePackId,
            rulePackVersion: ctx.evaluation.rulePackVersion,
            overallStatus: ctx.evaluation.overallStatus,
            complianceScore: ctx.evaluation.complianceScore,
          } as Prisma.InputJsonValue,
        },
      });

      const compEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.COMPLIANCE_EVALUATED,
        orgId: access.ownerOrgId,
        shipmentId,
        sourceRevision: `complianceSnapshot:${created.id}`,
        actorId,
        payload: {
          snapshotId: created.id,
          rulePackId: ctx.evaluation.rulePackId,
          rulePackVersion: ctx.evaluation.rulePackVersion,
          overallStatus: ctx.evaluation.overallStatus,
        },
      });
      const compEvtPersisted = await persistOneShipOutboxEvent(tx, compEvt);

      return { created, compEvt, compEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(snapshot.compEvt, snapshot.compEvtPersisted);

    reply.code(201);
    return {
      data: {
        snapshot: snapshot.created,
        evaluation: ctx.evaluation,
      },
      error: null,
    };
  });

  // 27. GET /api/v1/oneship/shipments/:shipmentId/compliance/snapshots
  server.get('/api/v1/oneship/shipments/:shipmentId/compliance/snapshots', {
    schema: {
      description: 'List immutable historical compliance snapshots for a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const snapshots = await server.prisma.shipmentComplianceSnapshot.findMany({
      where: { orgId: access.ownerOrgId, shipmentId },
      include: {
        overrides: {
          orderBy: [{ createdAt: 'desc' }],
        },
      },
      orderBy: [{ evaluatedAt: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    });

    return { data: snapshots, error: null };
  });

  // 28. POST /api/v1/oneship/shipments/:shipmentId/compliance/overrides
  server.post('/api/v1/oneship/shipments/:shipmentId/compliance/overrides', {
    schema: {
      description: 'Record an audited human compliance override/waiver (OWNER or CUSTOMS_BROKER only). Preserves original finding verbatim.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      body: {
        type: 'object',
        required: ['ruleId', 'overrideDecision', 'justification'],
        properties: {
          ruleId: { type: 'string', minLength: 2, maxLength: 100 },
          snapshotId: { type: 'string', format: 'uuid' },
          overrideDecision: { type: 'string', enum: ['WAIVED', 'ACKNOWLEDGED', 'ACCEPTED_RISK'] },
          justification: { type: 'string', minLength: 15, maxLength: 2000 },
          expiresAt: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const actorId = req.user?.sub;
    const { shipmentId } = req.params as { shipmentId: string };

    if (!actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    if (!COMPLIANCE_OVERRIDE_ALLOWED_ROLES.has(access.accessRole)) {
      reply.code(403);
      return {
        data: null,
        error: `Role "${access.accessRole}" is not authorized to record compliance overrides (requires OWNER or CUSTOMS_BROKER).`,
      };
    }

    const { ruleId, snapshotId, overrideDecision, justification, expiresAt } = req.body as {
      ruleId: string;
      snapshotId?: string;
      overrideDecision: 'WAIVED' | 'ACKNOWLEDGED' | 'ACCEPTED_RISK';
      justification: string;
      expiresAt?: string;
    };

    const trimmedJustification = justification.trim();
    if (trimmedJustification.length < 15) {
      reply.code(400);
      return { data: null, error: 'Justification must be at least 15 characters.' };
    }

    let expiresAtDate: Date | null = null;
    if (expiresAt) {
      const parsed = new Date(expiresAt);
      if (Number.isNaN(parsed.getTime())) {
        reply.code(400);
        return { data: null, error: 'Invalid expiresAt timestamp.' };
      }
      expiresAtDate = parsed;
    }

    const ctx = await buildPhase4ComplianceContext(access.ownerOrgId, shipmentId);
    if (!ctx) {
      reply.code(404);
      return { data: null, error: 'Shipment not found' };
    }

    const originalFinding = ctx.evaluation.findings.find((f) => f.ruleId === ruleId);
    if (!originalFinding) {
      reply.code(404);
      return { data: null, error: `Compliance rule "${ruleId}" not found in active evaluation.` };
    }

    const now = new Date();
    const createdOverride = await server.prisma.$transaction(async (tx) => {
      const ov = await tx.complianceFindingOverride.create({
        data: {
          orgId: access.ownerOrgId,
          shipmentId,
          snapshotId: snapshotId ?? null,
          ruleId: originalFinding.ruleId,
          ruleVersion: originalFinding.ruleVersion,
          originalStatus: originalFinding.status,
          originalFindingJson: originalFinding as unknown as Prisma.InputJsonValue,
          overrideDecision,
          justification: trimmedJustification,
          reviewerId: actorId,
          reviewerRole: access.accessRole,
          reviewerOrgId: callerOrgId,
          expiresAt: expiresAtDate,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: access.ownerOrgId,
          entityType: 'compliance_override',
          entityId: ov.id,
          action: 'compliance.finding_overridden',
          description: `Compliance finding ${originalFinding.ruleId} (original: ${originalFinding.status}) marked ${overrideDecision} by ${access.accessRole}: ${trimmedJustification}`,
          userId: actorId,
          changes: {
            shipmentId,
            overrideId: ov.id,
            ruleId: originalFinding.ruleId,
            ruleVersion: originalFinding.ruleVersion,
            originalStatus: originalFinding.status,
            overrideDecision,
            justification: trimmedJustification,
            reviewerRole: access.accessRole,
            reviewerOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.shipmentEvent.create({
        data: {
          shipmentId,
          eventType: 'compliance.finding_overridden',
          description: `Compliance override (${overrideDecision}) recorded for ${originalFinding.label} [original: ${originalFinding.status}] by ${access.accessRole}: ${trimmedJustification}`,
          source: 'user',
          eventTime: now,
          rawPayload: {
            overrideId: ov.id,
            ruleId: originalFinding.ruleId,
            originalStatus: originalFinding.status,
            overrideDecision,
            justification: trimmedJustification,
            reviewerId: actorId,
            reviewerRole: access.accessRole,
            reviewerOrgId: callerOrgId,
          } as Prisma.InputJsonValue,
        },
      });

      const ovEvt = buildOneShipDomainEvent({
        eventName: ONESHIP_TWIN_EVENT_TYPES.COMPLIANCE_OVERRIDDEN,
        orgId: access.ownerOrgId,
        shipmentId,
        sourceRevision: `complianceOverride:${ov.id}`,
        actorId,
        payload: { overrideId: ov.id, ruleId: originalFinding.ruleId, overrideDecision },
      });
      const ovEvtPersisted = await persistOneShipOutboxEvent(tx, ovEvt);

      return { ov, ovEvt, ovEvtPersisted };
    });

    await fanOutOneShipOutboxEvent(createdOverride.ovEvt, createdOverride.ovEvtPersisted);

    reply.code(201);
    return { data: createdOverride.ov, error: null };
  });

  // 29. GET /api/v1/oneship/shipments/:shipmentId/compliance/overrides
  server.get('/api/v1/oneship/shipments/:shipmentId/compliance/overrides', {
    schema: {
      description: 'List human compliance overrides recorded for a shipment.',
      tags: ['OneShip Collaboration'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId!;
    const { shipmentId } = req.params as { shipmentId: string };

    let access: ShipmentAccessResult;
    try {
      access = await assertShipmentAccess(server.prisma, {
        shipmentId,
        callerOrgId,
        action: 'read',
      });
    } catch (err) {
      if (err instanceof ShipmentAccessError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const overrides = await server.prisma.complianceFindingOverride.findMany({
      where: { orgId: access.ownerOrgId, shipmentId },
      orderBy: [{ createdAt: 'desc' }],
    });

    return { data: overrides, error: null };
  });
}
