import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { ONESHIP_TWIN_EVENT_TYPES } from '../services/docIntelligence/digitalTwin/eventContracts.js';
import {
  buildOneShipDomainEvent,
  fanOutOneShipOutboxEvent,
  persistOneShipOutboxEvent,
} from '../services/docIntelligence/digitalTwin/OneShipEventEmitter.js';

const ISO_8601_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/;

export const ALLOWED_WEBHOOK_EVENTS = [
  'ARRIVED_AT_PORT',
  'DEPARTED_PORT',
  'DELIVERED',
  'CUSTOMS_CLEARED',
] as const;

const ALLOWED_WEBHOOK_EVENT_SET = new Set<string>(ALLOWED_WEBHOOK_EVENTS);

const SOURCE_LABEL = 'Simulated transporter system';
const DEFAULT_WEBHOOK_REPLAY_WINDOW_HOURS = 72;
const DEFAULT_WEBHOOK_RATE_LIMIT_PER_MIN = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;

const webhookRateLimitBuckets = new Map<string, number[]>();

export function getWebhookRateLimitPerMin(): number {
  const raw = process.env.ONESHIP_WEBHOOK_RATE_LIMIT_PER_MIN;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_WEBHOOK_RATE_LIMIT_PER_MIN;
}

export function resetWebhookRateLimitStore(): void {
  webhookRateLimitBuckets.clear();
}

function checkAndRecordWebhookRateLimit(apiKeyId: string, nowMs: number = Date.now()): boolean {
  const limit = getWebhookRateLimitPerMin();
  if (limit <= 0) {
    return true;
  }
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const existing = webhookRateLimitBuckets.get(apiKeyId) ?? [];
  const active = existing.filter((ts) => ts > cutoff);
  if (active.length >= limit) {
    webhookRateLimitBuckets.set(apiKeyId, active);
    return false;
  }
  active.push(nowMs);
  webhookRateLimitBuckets.set(apiKeyId, active);
  return true;
}

export function computeWebhookHmacSignature(rawBody: string, secret: string): string {
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifyWebhookHmacSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) {
    return false;
  }
  const trimmed = signatureHeader.trim();
  if (!trimmed.toLowerCase().startsWith('sha256=')) {
    return false;
  }
  const providedHex = trimmed.slice('sha256='.length).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return false;
  }
  const expectedHex = createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedBuf = Buffer.from(providedHex, 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

export function getWebhookReplayWindowHours(): number {
  const raw = process.env.ONESHIP_WEBHOOK_REPLAY_WINDOW_HOURS;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_WEBHOOK_REPLAY_WINDOW_HOURS;
}

function isValidIso8601Timestamp(value: string): boolean {
  if (!ISO_8601_DATETIME_REGEX.test(value)) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

const webhookEventPayloadSchema = z.object({
  external_shipment_id: z.string().trim().min(1, 'external_shipment_id is required'),
  event: z.string().trim().min(1, 'event is required'),
  timestamp: z
    .string()
    .trim()
    .refine(isValidIso8601Timestamp, 'timestamp must be a valid ISO-8601 datetime string'),
  source: z.string().trim().min(1, 'source is required'),
});

const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'name is required').max(120, 'name must be at most 120 characters'),
});

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex');
}

export function buildWebhookIdempotencyKey(
  source: string,
  externalShipmentId: string,
  normalizedEvent: string,
  timestamp: string,
): string {
  return createHash('sha256')
    .update(`${source}:${externalShipmentId}:${normalizedEvent}:${timestamp}`)
    .digest('hex');
}

function extractHeaderValue(headers: Record<string, unknown>, targetName: string): string | null {
  const lowerTarget = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      }
      if (Array.isArray(value) && typeof value[0] === 'string') {
        const trimmed = value[0].trim();
        return trimmed.length > 0 ? trimmed : null;
      }
    }
  }
  return null;
}

function extractApiKeyHeader(headers: Record<string, unknown>): string | null {
  return extractHeaderValue(headers, 'x-api-key');
}

function extractWebhookSignatureHeader(headers: Record<string, unknown>): string | null {
  return extractHeaderValue(headers, 'x-webhook-signature');
}

function safeJsonPayload(body: unknown): Prisma.InputJsonValue {
  if (body && typeof body === 'object') {
    return body as Prisma.InputJsonValue;
  }
  return { raw: body ?? null } as Prisma.InputJsonValue;
}

/**
 * Public OneShip webhook ingestion routes.
 * Authenticates via X-API-Key header (SHA-256 hash lookup on active ApiKey).
 * Registered outside the JWT scope in registerTmsPublicRoutes.
 */
export async function oneshipWebhookPublicRoutes(server: FastifyInstance): Promise<void> {
  // Capture exact raw JSON body for HMAC-SHA256 verification within this encapsulated plugin
  server.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (req, body, done) => {
      const rawStr = typeof body === 'string' ? body : body.toString('utf8');
      (req as unknown as { rawWebhookBody?: string }).rawWebhookBody = rawStr;
      if (rawStr.trim() === '') {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(rawStr));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  server.post(
    '/api/v1/oneship/webhooks/events',
    {
      schema: {
        description: 'Ingest an authenticated external transporter/partner webhook event for a OneShip shipment.',
        tags: ['OneShip Webhooks'],
      },
    },
    async (req, reply) => {
      // 1. Authenticate X-API-Key (never log raw key)
      const rawKey = extractApiKeyHeader(req.headers as Record<string, unknown>);
      if (!rawKey) {
        reply.code(401);
        return { data: null, error: 'Invalid or missing X-API-Key' };
      }

      const keyHash = hashApiKey(rawKey);
      // tenancy-exempt: the API key hash is the credential; the key row it finds carries the org.
      const apiKey = await server.prisma.apiKey.findFirst({
        where: { keyHash, active: true },
      });

      if (!apiKey) {
        reply.code(401);
        return { data: null, error: 'Invalid or missing X-API-Key' };
      }

      const rawBody = req.body;
      const bodyObj = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
      const fallbackSource =
        typeof bodyObj.source === 'string' && bodyObj.source.trim().length > 0
          ? bodyObj.source.trim()
          : 'unknown';
      const fallbackExternalId =
        typeof bodyObj.external_shipment_id === 'string' && bodyObj.external_shipment_id.trim().length > 0
          ? bodyObj.external_shipment_id.trim()
          : null;
      const fallbackEvent =
        typeof bodyObj.event === 'string' && bodyObj.event.trim().length > 0
          ? bodyObj.event.trim().toUpperCase()
          : 'INVALID_PAYLOAD';

      // 1b. Per-API-key sliding-window rate limiter
      if (!checkAndRecordWebhookRateLimit(apiKey.id)) {
        const errorMessage = 'Rate limit exceeded';
        await server.prisma.integrationEvent.create({
          data: {
            orgId: apiKey.orgId,
            apiKeyId: apiKey.id,
            source: fallbackSource,
            externalShipmentId: fallbackExternalId,
            eventType: fallbackEvent === 'INVALID_PAYLOAD' ? 'RATE_LIMITED' : fallbackEvent,
            idempotencyKey: `err-${randomUUID()}`,
            rawPayload: safeJsonPayload(rawBody),
            normalizedPayload: {},
            status: 'REJECTED_RATE_LIMITED',
            errorMessage,
          },
        });
        reply.code(429);
        return { data: null, error: errorMessage };
      }

      // 1c. HMAC-SHA256 webhook signature verification (supports dual-key rotation)
      const hmacSecret = process.env.ONESHIP_WEBHOOK_HMAC_SECRET?.trim() || '';
      const previousHmacSecret = process.env.ONESHIP_WEBHOOK_HMAC_SECRET_PREVIOUS?.trim() || '';
      const signatureHeader = extractWebhookSignatureHeader(req.headers as Record<string, unknown>);
      if (hmacSecret || previousHmacSecret || signatureHeader) {
        const rawBodyString =
          (req as unknown as { rawWebhookBody?: string }).rawWebhookBody ??
          (typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? {}));

        const primaryValid =
          Boolean(hmacSecret) &&
          Boolean(signatureHeader) &&
          verifyWebhookHmacSignature(rawBodyString, signatureHeader!, hmacSecret);
        const previousValid =
          Boolean(previousHmacSecret) &&
          Boolean(signatureHeader) &&
          verifyWebhookHmacSignature(rawBodyString, signatureHeader!, previousHmacSecret);
        const signatureValid = primaryValid || previousValid;

        if (!signatureValid) {
          const errorMessage = 'Invalid or missing X-Webhook-Signature';
          await server.prisma.integrationEvent.create({
            data: {
              orgId: apiKey.orgId,
              apiKeyId: apiKey.id,
              source: fallbackSource,
              externalShipmentId: fallbackExternalId,
              eventType: fallbackEvent === 'INVALID_PAYLOAD' ? 'INVALID_SIGNATURE' : fallbackEvent,
              idempotencyKey: `err-${randomUUID()}`,
              rawPayload: safeJsonPayload(rawBody),
              normalizedPayload: {},
              status: 'REJECTED_INVALID_SIGNATURE',
              errorMessage,
            },
          });
          reply.code(401);
          return { data: null, error: errorMessage };
        }
      }

      // Record last usage timestamp
      await server.prisma.apiKey.update({
        where: { id: apiKey.id, orgId: apiKey.orgId },
        data: { lastUsedAt: new Date() },
      });

      // 2. Validate payload via Zod
      const parsed = webhookEventPayloadSchema.safeParse(rawBody);
      if (!parsed.success) {
        const errorMessage = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'payload'}: ${issue.message}`)
          .join('; ');

        await server.prisma.integrationEvent.create({
          data: {
            orgId: apiKey.orgId,
            apiKeyId: apiKey.id,
            source: fallbackSource,
            externalShipmentId: fallbackExternalId,
            eventType: fallbackEvent,
            idempotencyKey: `err-${randomUUID()}`,
            rawPayload: safeJsonPayload(rawBody),
            normalizedPayload: {},
            status: 'REJECTED_INVALID_PAYLOAD',
            errorMessage,
          },
        });

        reply.code(422);
        return { data: null, error: errorMessage };
      }

      const { external_shipment_id, event, timestamp, source } = parsed.data;
      const normalizedEvent = event.trim().toUpperCase();

      // 2b. Replay-window guard (reject stale or far-future timestamps)
      const eventTime = new Date(timestamp);
      const windowHours = getWebhookReplayWindowHours();
      if (windowHours > 0 && Math.abs(Date.now() - eventTime.getTime()) > windowHours * 3600_000) {
        const errorMessage = 'Webhook timestamp outside allowed replay window';
        await server.prisma.integrationEvent.create({
          data: {
            orgId: apiKey.orgId,
            apiKeyId: apiKey.id,
            source,
            externalShipmentId: external_shipment_id,
            eventType: normalizedEvent,
            idempotencyKey: `err-${randomUUID()}`,
            rawPayload: safeJsonPayload(rawBody),
            normalizedPayload: {},
            status: 'REJECTED_STALE_TIMESTAMP',
            errorMessage,
          },
        });

        reply.code(422);
        return { data: null, error: errorMessage };
      }

      // 3. Event normalization check
      if (!ALLOWED_WEBHOOK_EVENT_SET.has(normalizedEvent)) {
        const errorMessage = `Unsupported event type: ${normalizedEvent}`;
        await server.prisma.integrationEvent.create({
          data: {
            orgId: apiKey.orgId,
            apiKeyId: apiKey.id,
            source,
            externalShipmentId: external_shipment_id,
            eventType: normalizedEvent,
            idempotencyKey: `err-${randomUUID()}`,
            rawPayload: safeJsonPayload(rawBody),
            normalizedPayload: {},
            status: 'REJECTED_UNKNOWN_EVENT',
            errorMessage,
          },
        });

        reply.code(422);
        return { data: null, error: errorMessage };
      }

      // 4. Resolve external_shipment_id and verify org authorization (owner OR ACCEPTED partner)
      // tenancy-exempt: partner org resolves shipment by external ref and verifies owner or ACCEPTED partner below
      const matchingRefs = await server.prisma.shipmentExternalReference.findMany({
        where: { refValue: external_shipment_id },
        include: {
          shipment: {
            include: {
              partners: true,
            },
          },
        },
      });

      const authorizedRef = matchingRefs.find((ref) => {
        const shipment = ref.shipment;
        if (!shipment || shipment.archived || shipment.deletedAt) {
          return false;
        }
        if (shipment.orgId === apiKey.orgId) {
          return true;
        }
        return shipment.partners.some(
          (partner) => partner.partnerOrgId === apiKey.orgId && partner.status === 'ACCEPTED',
        );
      });

      if (!authorizedRef) {
        const errorMessage = 'Shipment not found or organization not authorized';
        await server.prisma.integrationEvent.create({
          data: {
            orgId: apiKey.orgId,
            apiKeyId: apiKey.id,
            source,
            externalShipmentId: external_shipment_id,
            eventType: normalizedEvent,
            idempotencyKey: `err-${randomUUID()}`,
            rawPayload: safeJsonPayload(rawBody),
            normalizedPayload: {},
            status: 'REJECTED_NOT_FOUND',
            errorMessage,
          },
        });

        reply.code(404);
        return { data: null, error: errorMessage };
      }

      const shipment = authorizedRef.shipment;

      // 5. Idempotency check
      const idempotencyKey = buildWebhookIdempotencyKey(
        source,
        external_shipment_id,
        normalizedEvent,
        timestamp,
      );

      const existingEvent = await server.prisma.integrationEvent.findUnique({
        where: {
          orgId_idempotencyKey: {
            orgId: shipment.orgId,
            idempotencyKey,
          },
        },
      });

      if (existingEvent) {
        reply.code(409);
        return { data: null, error: 'Duplicate integration event' };
      }

      const normalizedPayload = {
        event: normalizedEvent,
        externalShipmentId: external_shipment_id,
        source,
        sourceLabel: SOURCE_LABEL,
        simulated: true,
        timestamp,
      };

      const shipmentEventType = `oneship.webhook.${normalizedEvent.toLowerCase()}`;
      const eventDate = new Date(timestamp);

      // 6. Atomic persistence of IntegrationEvent, ShipmentEvent, AuditLog, and Notifications
      try {
        const result = await server.prisma.$transaction(async (tx) => {
          const integrationEvent = await tx.integrationEvent.create({
            data: {
              orgId: shipment.orgId,
              apiKeyId: apiKey.id,
              source,
              externalShipmentId: external_shipment_id,
              shipmentId: shipment.id,
              eventType: normalizedEvent,
              idempotencyKey,
              rawPayload: safeJsonPayload(rawBody),
              normalizedPayload,
              status: 'PROCESSED',
            },
          });

          const shipmentEvent = await tx.shipmentEvent.create({
            data: {
              shipmentId: shipment.id,
              eventType: shipmentEventType,
              description: `[${SOURCE_LABEL}] ${normalizedEvent} (${external_shipment_id})`,
              source: SOURCE_LABEL,
              sourceEventId: integrationEvent.id,
              eventTime: eventDate,
              rawPayload: {
                simulated: true,
                sourceLabel: SOURCE_LABEL,
                source,
                external_shipment_id,
                event: normalizedEvent,
                timestamp,
                integrationEventId: integrationEvent.id,
              },
            },
          });

          await tx.auditLog.create({
            data: {
              orgId: shipment.orgId,
              entityType: 'integration_event',
              entityId: integrationEvent.id,
              action: 'webhook.event_ingested',
              description: `${SOURCE_LABEL} ingested ${normalizedEvent} for shipment ${shipment.reference} (${external_shipment_id})`,
              changes: {
                shipmentId: shipment.id,
                externalShipmentId: external_shipment_id,
                eventType: normalizedEvent,
                source,
                apiKeyId: apiKey.id,
              },
              ipAddress: req.ip ?? null,
              userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
            },
          });

          // Notify users in owning org and all ACCEPTED partner orgs
          const acceptedPartnerOrgIds = shipment.partners
            .filter((p) => p.status === 'ACCEPTED')
            .map((p) => p.partnerOrgId);
          const recipientOrgIds = Array.from(new Set([shipment.orgId, ...acceptedPartnerOrgIds]));

          if (tx.user && tx.notification) {
            const recipientUsers = await tx.user.findMany({
              where: {
                organizationId: { in: recipientOrgIds },
                active: true,
              },
              select: { id: true, organizationId: true },
            });

            if (recipientUsers.length > 0) {
              await tx.notification.createMany({
                data: recipientUsers.map((user) => ({
                  userId: user.id,
                  orgId: user.organizationId,
                  title: `Shipment ${shipment.reference}: ${normalizedEvent}`,
                  body: `${SOURCE_LABEL} reported ${normalizedEvent}`,
                  category: 'shipment_update',
                  severity: 'info',
                  entityType: 'shipment',
                  entityId: shipment.id,
                  actionUrl: `/shipments/${shipment.id}`,
                  eventId: integrationEvent.id,
                  eventType: shipmentEventType,
                })),
              });
            }
          }

          const webhookEvt = buildOneShipDomainEvent({
            eventName: ONESHIP_TWIN_EVENT_TYPES.WEBHOOK_RECEIVED,
            orgId: shipment.orgId,
            shipmentId: shipment.id,
            sourceRevision: `integrationEvent:${integrationEvent.id}`,
            actorId: null,
            source: 'webhook',
            payload: { integrationEventId: integrationEvent.id, eventType: normalizedEvent },
          });
          const webhookEvtPersisted = await persistOneShipOutboxEvent(tx, webhookEvt);

          return { integrationEvent, shipmentEvent, webhookEvt, webhookEvtPersisted };
        });

        await fanOutOneShipOutboxEvent(result.webhookEvt, result.webhookEvtPersisted);

        reply.code(201);
        return {
          data: {
            integrationEvent: result.integrationEvent,
            shipmentEvent: result.shipmentEvent,
          },
          error: null,
        };
      } catch (err: unknown) {
        const prismaCode = (err as { code?: string })?.code;
        if (prismaCode === 'P2002') {
          reply.code(409);
          return { data: null, error: 'Duplicate integration event' };
        }
        throw err;
      }
    },
  );
}

/**
 * Authenticated Org Admin routes for managing OneShip API keys and viewing IntegrationEvents.
 * Registered inside the JWT scope in registerTmsAuthenticatedRoutes.
 */
export async function oneshipWebhookAdminRoutes(server: FastifyInstance): Promise<void> {
  // POST /api/v1/oneship/api-keys
  server.post(
    '/api/v1/oneship/api-keys',
    {
      schema: {
        description: 'Create a new organization-scoped API key for OneShip webhook integrations. Raw key is returned once.',
        tags: ['OneShip Webhooks'],
      },
    },
    async (req, reply) => {
      const orgId = req.orgId!;
      const parsed = createApiKeySchema.safeParse(req.body);
      if (!parsed.success) {
        reply.code(400);
        return {
          data: null,
          error: parsed.error.issues.map((i) => i.message).join('; '),
        };
      }

      const rawKey = `os_live_${randomBytes(32).toString('hex')}`;
      const keyHash = hashApiKey(rawKey);
      const keyPrefix = rawKey.slice(0, 12);

      const created = await server.prisma.apiKey.create({
        data: {
          orgId,
          name: parsed.data.name,
          keyHash,
          keyPrefix,
          active: true,
        },
      });

      await server.prisma.auditLog.create({
        data: {
          orgId,
          entityType: 'api_key',
          entityId: created.id,
          action: 'api_key.created',
          description: `Created OneShip API key "${created.name}" (${created.keyPrefix}...)`,
          userId: req.user?.sub ?? null,
          userName: req.user?.email ?? null,
        },
      });

      reply.code(201);
      return {
        data: {
          id: created.id,
          name: created.name,
          keyPrefix: created.keyPrefix,
          apiKey: rawKey,
          active: created.active,
          createdAt: created.createdAt,
        },
        error: null,
      };
    },
  );

  // GET /api/v1/oneship/api-keys
  server.get(
    '/api/v1/oneship/api-keys',
    {
      schema: {
        description: 'List API keys belonging to the caller organization (never returns keyHash).',
        tags: ['OneShip Webhooks'],
      },
    },
    async (req) => {
      const orgId = req.orgId!;

      const keys = await server.prisma.apiKey.findMany({
        where: { orgId },
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          active: true,
          lastUsedAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      return { data: keys, error: null };
    },
  );

  // DELETE /api/v1/oneship/api-keys/:id
  server.delete(
    '/api/v1/oneship/api-keys/:id',
    {
      schema: {
        description: 'Revoke an organization API key by setting active=false.',
        tags: ['OneShip Webhooks'],
      },
    },
    async (req, reply) => {
      const orgId = req.orgId!;
      const { id } = req.params as { id: string };

      const existing = await server.prisma.apiKey.findFirst({
        where: { id, orgId },
      });

      if (!existing) {
        reply.code(404);
        return { data: null, error: 'API key not found' };
      }

      const updated = await server.prisma.apiKey.update({
        where: { id: existing.id, orgId },
        data: { active: false },
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          active: true,
          lastUsedAt: true,
          createdAt: true,
        },
      });

      await server.prisma.auditLog.create({
        data: {
          orgId,
          entityType: 'api_key',
          entityId: existing.id,
          action: 'api_key.revoked',
          description: `Revoked OneShip API key "${existing.name}" (${existing.keyPrefix}...)`,
          userId: req.user?.sub ?? null,
          userName: req.user?.email ?? null,
        },
      });

      return { data: updated, error: null };
    },
  );

  // GET /api/v1/oneship/integration-events
  server.get(
    '/api/v1/oneship/integration-events',
    {
      schema: {
        description: 'List recent 50 integration events for the caller organization or ACCEPTED partner shipments.',
        tags: ['OneShip Webhooks'],
      },
    },
    async (req) => {
      const orgId = req.orgId!;

      const events = await server.prisma.integrationEvent.findMany({
        where: {
          OR: [
            { orgId },
            {
              shipment: {
                partners: {
                  some: {
                    partnerOrgId: orgId,
                    status: 'ACCEPTED',
                  },
                },
              },
            },
          ],
        },
        select: {
          id: true,
          orgId: true,
          apiKeyId: true,
          source: true,
          externalShipmentId: true,
          shipmentId: true,
          eventType: true,
          idempotencyKey: true,
          normalizedPayload: true,
          status: true,
          errorMessage: true,
          receivedAt: true,
          shipment: {
            select: {
              id: true,
              reference: true,
            },
          },
        },
        orderBy: { receivedAt: 'desc' },
        take: 50,
      });

      return { data: events, error: null };
    },
  );
}
