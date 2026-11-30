import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import {
  assertShipmentAccess,
  ShipmentAccessError,
  type ShipmentAccessResult,
} from '../services/docIntelligence/shipmentAccess.js';
import { checkAndRecordActorRateLimit } from '../services/docIntelligence/rateLimiter.js';
import {
  computeCanonicalStateHash,
  computeTwinStructuralDiff,
  DigitalTwinRoleError,
  redactTwinForRole,
  validateDigitalTwinRole,
  type CanonicalDigitalTwinPayload,
} from '../services/docIntelligence/digitalTwin/DigitalTwinBuilder.js';
import {
  detectStaleProjection,
  DigitalTwinConcurrencyError,
  DigitalTwinNotFoundError,
  getOrBuildDigitalTwin,
  getTwinCheckpointByVersion,
  listTwinCheckpoints,
  reconcileShipmentDigitalTwin,
} from '../services/docIntelligence/digitalTwin/DigitalTwinService.js';
import { getDigitalTwinProjectionMetrics } from '../events/projections/ShipmentDigitalTwinProjection.js';
import { container } from '../di/container.js';
import { TOKENS } from '../di/tokens.js';
import type { IQueueAdapter } from '../queue/IQueueAdapter.js';

const DIGITAL_TWIN_PROJECTION_QUEUE = 'evt.projection.shipment_digital_twin';
const HEALTH_STALE_SCAN_LIMIT = 100;

function isDigitalTwinHealthAuthorized(user: { roles?: unknown[]; permissions?: unknown[] } | undefined): boolean {
  if (!user) return false;
  const roles = Array.isArray(user.roles) ? user.roles.map((r) => String(r).toLowerCase()) : [];
  const permissions = Array.isArray(user.permissions)
    ? user.permissions.map((p) => String(p).toLowerCase())
    : [];
  return (
    roles.includes('admin') ||
    roles.includes('owner') ||
    roles.includes('super_admin') ||
    permissions.includes('*') ||
    permissions.includes('admin') ||
    permissions.includes('digital_twin:health')
  );
}

const RECONCILE_RATE_LIMIT = { limit: 10, windowMs: 5 * 60 * 1000 }; // 10 reconciliations per 5 min per org+shipment

/**
 * OneShip Phase 5 Stage 1 — Shipment Digital Twin Read, Diff & Reconcile APIs.
 *
 * Security & immutability guarantees:
 * - Authenticated JWT scope only; every route enforces `assertShipmentAccess`.
 * - Role-based commercial redaction applied strictly at serialization time
 *   (fail-closed 403 on unrecognized roles).
 * - ZERO PUT, PATCH, or DELETE routes for Digital Twin state or checkpoints.
 * - Reconciliation is rate-limited, OWNER-only, and never mutates authoritative tables.
 */
export async function oneshipDigitalTwinRoutes(server: FastifyInstance) {
  // 1. GET /api/v1/oneship/shipments/:shipmentId/twin
  server.get('/api/v1/oneship/shipments/:shipmentId/twin', {
    schema: {
      description: 'Retrieve the role-scoped OneShip Shipment Digital Twin (lazy-built if missing).',
      tags: ['OneShip Digital Twin'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId;
    const actorId = req.user?.sub ?? null;
    if (!callerOrgId || !actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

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

    try {
      const record = await getOrBuildDigitalTwin(server.prisma, access.ownerOrgId, shipmentId, actorId);
      const redacted = redactTwinForRole(record.canonicalState, access.accessRole);
      const exposedHash = redacted.redactionApplied
        ? computeCanonicalStateHash(redacted.twin)
        : record.stateHashSha256;

      return {
        data: {
          shipmentId: record.shipmentId,
          twinVersion: record.twinVersion,
          twinSchemaVersion: record.twinSchemaVersion,
          stateHashSha256: exposedHash,
          lastEventId: record.lastEventId,
          lastTriggerType: record.lastTriggerType,
          projectedAt: record.projectedAt,
          lastSourceUpdatedAt: record.lastSourceUpdatedAt,
          isStale: record.isStale,
          projectionStatus: record.isStale ? 'STALE' : 'UP_TO_DATE',
          accessRole: redacted.accessRole,
          redactionApplied: redacted.redactionApplied,
          redactedFields: redacted.redactedFields,
          twin: redacted.twin,
        },
        error: null,
      };
    } catch (err) {
      if (err instanceof DigitalTwinNotFoundError || err instanceof DigitalTwinRoleError || err instanceof DigitalTwinConcurrencyError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }
  });

  // 2. GET /api/v1/oneship/shipments/:shipmentId/twin/checkpoints
  server.get('/api/v1/oneship/shipments/:shipmentId/twin/checkpoints', {
    schema: {
      description: 'List immutable historical Digital Twin checkpoints with cursor pagination.',
      tags: ['OneShip Digital Twin'],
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
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          cursor: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId;
    const actorId = req.user?.sub ?? null;
    if (!callerOrgId || !actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const { shipmentId } = req.params as { shipmentId: string };
    const query = (req.query ?? {}) as { limit?: number; cursor?: number };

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

    let roleInfo: { normalizedRole: string; isRestricted: boolean };
    try {
      roleInfo = validateDigitalTwinRole(access.accessRole);
    } catch (err) {
      if (err instanceof DigitalTwinRoleError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }

    const limit = typeof query.limit === 'number' ? query.limit : 20;
    const cursorVersion = typeof query.cursor === 'number' ? query.cursor : undefined;

    const page = await listTwinCheckpoints(server.prisma, access.ownerOrgId, shipmentId, {
      limit,
      cursorVersion,
    });

    return {
      data: {
        shipmentId,
        accessRole: roleInfo.normalizedRole,
        redactionApplied: roleInfo.isRestricted,
        items: page.items.map((cp) => ({
          id: cp.id,
          twinVersion: cp.twinVersion,
          twinSchemaVersion: cp.twinSchemaVersion,
          triggerEventId: cp.triggerEventId,
          triggerEventType: cp.triggerEventType,
          provenance: cp.provenanceJson,
          // Do not leak canonical commercial hash or unredacted changedDomains to restricted roles
          stateHashSha256: roleInfo.isRestricted ? null : cp.stateHashSha256,
          diffSummary: roleInfo.isRestricted
            ? null
            : cp.diffFromPrevJson
              ? {
                  changedDomains: (cp.diffFromPrevJson as any).changedDomains ?? [],
                  identical: Boolean((cp.diffFromPrevJson as any).identical),
                }
              : null,
          retentionUntil: cp.retentionUntil ? cp.retentionUntil.toISOString() : null,
          createdAt: cp.createdAt.toISOString(),
        })),
        pagination: {
          limit,
          hasMore: page.hasMore,
          nextCursor: page.nextCursorVersion,
        },
      },
      error: null,
    };
  });

  // 3. GET /api/v1/oneship/shipments/:shipmentId/twin/checkpoints/:version
  server.get('/api/v1/oneship/shipments/:shipmentId/twin/checkpoints/:version', {
    schema: {
      description: 'Retrieve a specific immutable historical Digital Twin checkpoint (role-redacted at request time).',
      tags: ['OneShip Digital Twin'],
      params: {
        type: 'object',
        required: ['shipmentId', 'version'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
          version: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId;
    const actorId = req.user?.sub ?? null;
    if (!callerOrgId || !actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const { shipmentId, version } = req.params as { shipmentId: string; version: number };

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

    const cp = await getTwinCheckpointByVersion(server.prisma, access.ownerOrgId, shipmentId, version);
    if (!cp) {
      reply.code(404);
      return { data: null, error: `Digital Twin checkpoint v${version} not found` };
    }

    try {
      const redacted = redactTwinForRole(
        cp.stateJson as unknown as CanonicalDigitalTwinPayload,
        access.accessRole,
      );
      const exposedHash = redacted.redactionApplied
        ? computeCanonicalStateHash(redacted.twin)
        : cp.stateHashSha256;

      return {
        data: {
          id: cp.id,
          shipmentId: cp.shipmentId,
          twinVersion: cp.twinVersion,
          twinSchemaVersion: cp.twinSchemaVersion,
          triggerEventType: cp.triggerEventType,
          provenance: cp.provenanceJson,
          stateHashSha256: exposedHash,
          retentionUntil: cp.retentionUntil ? cp.retentionUntil.toISOString() : null,
          createdAt: cp.createdAt.toISOString(),
          accessRole: redacted.accessRole,
          redactionApplied: redacted.redactionApplied,
          redactedFields: redacted.redactedFields,
          twin: redacted.twin,
        },
        error: null,
      };
    } catch (err) {
      if (err instanceof DigitalTwinRoleError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }
  });

  // 4. GET /api/v1/oneship/shipments/:shipmentId/twin/diff
  server.get('/api/v1/oneship/shipments/:shipmentId/twin/diff', {
    schema: {
      description: 'Compute deterministic structural diff between two Digital Twin checkpoint versions (role-redacted).',
      tags: ['OneShip Digital Twin'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
      querystring: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: { type: 'integer', minimum: 1 },
          to: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId;
    const actorId = req.user?.sub ?? null;
    if (!callerOrgId || !actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const { shipmentId } = req.params as { shipmentId: string };
    const { from, to } = req.query as { from: number; to: number };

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

    const [fromCp, toCp] = await Promise.all([
      getTwinCheckpointByVersion(server.prisma, access.ownerOrgId, shipmentId, from),
      getTwinCheckpointByVersion(server.prisma, access.ownerOrgId, shipmentId, to),
    ]);

    if (!fromCp || !toCp) {
      reply.code(404);
      return { data: null, error: `Checkpoint v${!fromCp ? from : to} not found` };
    }

    try {
      // Diff on role-redacted views so commercial field changes cannot leak to TRANSPORTER/VIEWER
      const fromRedacted = redactTwinForRole(
        fromCp.stateJson as unknown as CanonicalDigitalTwinPayload,
        access.accessRole,
      );
      const toRedacted = redactTwinForRole(
        toCp.stateJson as unknown as CanonicalDigitalTwinPayload,
        access.accessRole,
      );

      const diff = computeTwinStructuralDiff(
        fromCp.twinVersion,
        fromRedacted.twin,
        toCp.twinVersion,
        toRedacted.twin,
      );

      return {
        data: {
          shipmentId,
          accessRole: fromRedacted.accessRole,
          redactionApplied: fromRedacted.redactionApplied || toRedacted.redactionApplied,
          ...diff,
        },
        error: null,
      };
    } catch (err) {
      if (err instanceof DigitalTwinRoleError) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }
  });

  // 5. POST /api/v1/oneship/shipments/:shipmentId/twin/reconcile
  server.post('/api/v1/oneship/shipments/:shipmentId/twin/reconcile', {
    schema: {
      description: 'Reconcile/rebuild the Digital Twin projection from authoritative records (OWNER only, rate-limited, never mutates authoritative tables).',
      tags: ['OneShip Digital Twin'],
      params: {
        type: 'object',
        required: ['shipmentId'],
        properties: {
          shipmentId: { type: 'string', format: 'uuid' },
        },
      },
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId;
    const actorId = req.user?.sub ?? null;
    if (!callerOrgId || !actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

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

    if (access.accessRole !== 'OWNER') {
      reply.code(403);
      return {
        data: null,
        error: 'Only the shipment OWNER organization may trigger Digital Twin reconciliation',
      };
    }

    const rateKey = `twin_reconcile:${callerOrgId}:${shipmentId}`;
    const rate = checkAndRecordActorRateLimit(rateKey, Date.now(), RECONCILE_RATE_LIMIT);
    if (!rate.allowed) {
      await server.prisma.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'security',
          entityId: shipmentId,
          action: 'security.rate_limit_exceeded',
          description: `Digital Twin reconciliation rate limit exceeded for shipment ${shipmentId}`,
          userId: actorId,
        },
      });
      reply.header('Retry-After', String(rate.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Too many Digital Twin reconciliation requests. Please retry later.' };
    }

    try {
      const result = await reconcileShipmentDigitalTwin(server.prisma, access.ownerOrgId, shipmentId, {
        triggerEventType: 'twin.manual_reconcile',
        actorId,
      });

      if (result.createdCheckpoint) {
        await server.prisma.auditLog.create({
          data: {
            orgId: access.ownerOrgId,
            entityType: 'shipment_digital_twin',
            entityId: shipmentId,
            action: 'digital_twin.reconciled',
            description: `Digital Twin reconciled to v${result.record.twinVersion} (hash ${result.record.stateHashSha256.slice(0, 12)})`,
            userId: actorId,
            changes: {
              shipmentId,
              previousVersion: result.previousVersion,
              twinVersion: result.record.twinVersion,
              stateHashSha256: result.record.stateHashSha256,
            } as Prisma.InputJsonValue,
          },
        });
      }

      const redacted = redactTwinForRole(result.record.canonicalState, access.accessRole);

      return {
        data: {
          shipmentId: result.record.shipmentId,
          twinVersion: result.record.twinVersion,
          twinSchemaVersion: result.record.twinSchemaVersion,
          stateHashSha256: result.record.stateHashSha256,
          projectedAt: result.record.projectedAt,
          lastSourceUpdatedAt: result.record.lastSourceUpdatedAt,
          isStale: result.record.isStale,
          createdCheckpoint: result.createdCheckpoint,
          idempotentNoOp: result.idempotentNoOp,
          staleRejected: result.staleRejected,
          twin: redacted.twin,
        },
        error: null,
      };
    } catch (err) {
      if (
        err instanceof DigitalTwinNotFoundError ||
        err instanceof DigitalTwinRoleError ||
        err instanceof DigitalTwinConcurrencyError
      ) {
        reply.code(err.statusCode);
        return { data: null, error: err.message };
      }
      throw err;
    }
  });

  // 6. GET /api/v1/oneship/digital-twin/health (F-2.4 Operational Observability)
  server.get('/api/v1/oneship/digital-twin/health', {
    schema: {
      description: 'Authenticated, org-scoped, admin/owner-only operational health and observability metrics for the Shipment Digital Twin projection pipeline.',
      tags: ['OneShip Digital Twin'],
    },
  }, async (req, reply) => {
    const callerOrgId = req.orgId;
    const actorId = req.user?.sub ?? null;
    if (!callerOrgId || !actorId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    if (!isDigitalTwinHealthAuthorized(req.user)) {
      reply.code(403);
      return { data: null, error: 'Admin or Owner role required to access Digital Twin operational health' };
    }

    const rawMetrics = getDigitalTwinProjectionMetrics();

    // Queue depth & DLQ stats (best-effort if queue adapter is registered in DI)
    let queueStats = {
      queueName: DIGITAL_TWIN_PROJECTION_QUEUE,
      deadLetterQueue: `${DIGITAL_TWIN_PROJECTION_QUEUE}.dead`,
      queuedCount: 0,
      activeCount: 0,
      deferredCount: 0,
      dlqCount: 0,
      available: false,
    };
    try {
      const queueAdapter = container.resolve<IQueueAdapter>(TOKENS.IQueueAdapter);
      if (queueAdapter && typeof queueAdapter.getQueueStats === 'function') {
        const stats = await queueAdapter.getQueueStats(DIGITAL_TWIN_PROJECTION_QUEUE);
        queueStats = {
          queueName: DIGITAL_TWIN_PROJECTION_QUEUE,
          deadLetterQueue: stats.deadLetterQueue ?? `${DIGITAL_TWIN_PROJECTION_QUEUE}.dead`,
          queuedCount: stats.queued ?? 0,
          activeCount: stats.active ?? 0,
          deferredCount: stats.deferred ?? 0,
          dlqCount: stats.failed ?? 0,
          available: true,
        };
      }
    } catch {
      // Queue adapter not initialized in unit/isolated test context
    }

    // Org-scoped outbox backlog metrics
    const [pendingOutboxCount, oldestPendingOutbox, totalTwins, sampleTwins] = await Promise.all([
      server.prisma.domainEventLog.count({
        where: {
          orgId: callerOrgId,
          type: { startsWith: 'oneship.' },
          dispatchedAt: null,
        },
      }),
      server.prisma.domainEventLog.findFirst({
        where: {
          orgId: callerOrgId,
          type: { startsWith: 'oneship.' },
          dispatchedAt: null,
        },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      server.prisma.shipmentDigitalTwinState.count({
        where: { orgId: callerOrgId },
      }),
      server.prisma.shipmentDigitalTwinState.findMany({
        where: { orgId: callerOrgId },
        select: { shipmentId: true, lastSourceUpdatedAt: true },
        orderBy: { updatedAt: 'asc' },
        take: HEALTH_STALE_SCAN_LIMIT,
      }),
    ]);

    let staleTwinCount = 0;
    for (const twin of sampleTwins) {
      const probe = await detectStaleProjection(
        server.prisma,
        callerOrgId,
        twin.shipmentId,
        twin.lastSourceUpdatedAt,
      );
      if (probe.isStale) staleTwinCount++;
    }

    const oldestPendingAgeSeconds = oldestPendingOutbox
      ? Math.max(0, Math.floor((Date.now() - oldestPendingOutbox.createdAt.getTime()) / 1000))
      : null;

    const status =
      queueStats.dlqCount > 0 || pendingOutboxCount > 0 || staleTwinCount > 0 || rawMetrics.lastErrorCategory
        ? 'DEGRADED'
        : 'HEALTHY';

    return {
      data: {
        status,
        checkedAt: new Date().toISOString(),
        orgId: callerOrgId,
        projection: {
          processedCount: rawMetrics.processedCount,
          checkpointsCreatedCount: rawMetrics.checkpointsCreatedCount,
          idempotentSkippedCount: rawMetrics.idempotentSkippedCount,
          staleRejectedCount: rawMetrics.staleRejectedCount,
          crossTenantRejectedCount: rawMetrics.crossTenantRejectedCount,
          unsupportedSchemaCount: rawMetrics.incompatibleSchemaSkippedCount,
          malformedEventCount: rawMetrics.malformedEventCount,
          failureCount: rawMetrics.failureCount,
          lastErrorCategory: rawMetrics.lastErrorCategory,
          lastProcessedAt: rawMetrics.lastProcessedAt,
          lastLatencyMs: rawMetrics.lastLatencyMs,
        },
        queue: queueStats,
        outbox: {
          pendingCount: pendingOutboxCount,
          oldestPendingAgeSeconds,
        },
        twins: {
          totalCount: totalTwins,
          sampledCount: sampleTwins.length,
          staleCount: staleTwinCount,
        },
      },
      error: null,
    };
  });
}
