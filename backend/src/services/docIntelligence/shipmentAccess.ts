import type { PrismaClient, Shipment, ShipmentPartner } from '@prisma/client';

export type ShipmentAccessAction =
  | 'read'
  | 'upload_document'
  | 'verify_document'
  | 'resolve_discrepancy'
  | 'invite_partner'
  | 'compare';

export const ONESHIP_PARTNER_ROLES = [
  'EXPORTER',
  'FREIGHT_FORWARDER',
  'CUSTOMS_BROKER',
  'TRANSPORTER',
  'VIEWER',
] as const;

export type OneShipPartnerRole = (typeof ONESHIP_PARTNER_ROLES)[number];

export type ShipmentAccessRole = 'OWNER' | OneShipPartnerRole;

const PARTNER_ROLE_PERMISSIONS: Record<OneShipPartnerRole, ReadonlySet<ShipmentAccessAction>> = {
  EXPORTER: new Set<ShipmentAccessAction>([
    'read',
    'upload_document',
    'verify_document',
    'resolve_discrepancy',
    'compare',
  ]),
  FREIGHT_FORWARDER: new Set<ShipmentAccessAction>([
    'read',
    'upload_document',
    'verify_document',
    'resolve_discrepancy',
    'compare',
  ]),
  CUSTOMS_BROKER: new Set<ShipmentAccessAction>([
    'read',
    'upload_document',
    'verify_document',
    'resolve_discrepancy',
    'compare',
  ]),
  TRANSPORTER: new Set<ShipmentAccessAction>([
    'read',
    'upload_document',
  ]),
  VIEWER: new Set<ShipmentAccessAction>([
    'read',
  ]),
};

export class ShipmentAccessError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ShipmentAccessError';
    this.statusCode = statusCode;
  }
}

export interface AssertShipmentAccessParams {
  shipmentId: string;
  callerOrgId: string;
  action: ShipmentAccessAction;
}

export interface ShipmentAccessResult {
  shipment: Shipment & { partners: ShipmentPartner[] };
  ownerOrgId: string;
  accessRole: ShipmentAccessRole;
  isOwner: boolean;
}

export function isValidPartnerRole(role: string): role is OneShipPartnerRole {
  return (ONESHIP_PARTNER_ROLES as readonly string[]).includes(role);
}

/**
 * Enforces OneShip multi-organization shipment access control.
 *
 * - Owning organization (`shipment.orgId === callerOrgId`) is permitted all actions.
 * - Accepted partners (`status === 'ACCEPTED'`) are permitted actions per role matrix.
 * - Pending (`INVITED`), `REVOKED`, unknown role, or non-participant orgs fail closed (403/404).
 */
export async function assertShipmentAccess(
  prisma: PrismaClient,
  params: AssertShipmentAccessParams,
): Promise<ShipmentAccessResult> {
  const { shipmentId, callerOrgId, action } = params;

  if (!shipmentId || !callerOrgId) {
    throw new ShipmentAccessError(403, 'Access denied');
  }

  const shipment = await prisma.shipment.findFirst({
    where: {
      id: shipmentId,
      OR: [
        { orgId: callerOrgId },
        { partners: { some: { partnerOrgId: callerOrgId, status: 'ACCEPTED' } } },
      ],
    },
    include: {
      partners: {
        where: { partnerOrgId: callerOrgId },
      },
    },
  });

  if (!shipment) {
    throw new ShipmentAccessError(404, 'Shipment not found');
  }

  if (shipment.orgId === callerOrgId) {
    return {
      shipment,
      ownerOrgId: shipment.orgId,
      accessRole: 'OWNER',
      isOwner: true,
    };
  }

  const acceptedPartner = shipment.partners.find(
    (p) => p.partnerOrgId === callerOrgId && p.status === 'ACCEPTED',
  );

  if (!acceptedPartner) {
    throw new ShipmentAccessError(403, 'Access denied: partner invitation is not accepted');
  }

  const normalizedRole = acceptedPartner.partnerRole.toUpperCase();
  if (!isValidPartnerRole(normalizedRole)) {
    throw new ShipmentAccessError(403, 'Access denied: unrecognized partner role');
  }

  const allowedActions = PARTNER_ROLE_PERMISSIONS[normalizedRole];
  if (!allowedActions.has(action)) {
    throw new ShipmentAccessError(
      403,
      `Forbidden: role ${normalizedRole} is not permitted to perform "${action}" on this shipment`,
    );
  }

  return {
    shipment,
    ownerOrgId: shipment.orgId,
    accessRole: normalizedRole,
    isOwner: false,
  };
}
