import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import {
  buildOtpAuthUri,
  consumeMfaRecoveryCode,
  countRemainingRecoveryCodes,
  decryptMfaSecret,
  encryptMfaSecret,
  generateMfaRecoveryCodes,
  generateMfaSecret,
  verifyAndConsumeTotpCode,
} from '../services/docIntelligence/MfaService.js';
import { checkAndRecordActorRateLimit } from '../services/docIntelligence/rateLimiter.js';

const MFA_ISSUER = 'OneShip';
const MFA_RATE_LIMIT = { limit: 5, windowMs: 5 * 60 * 1000 }; // 5 attempts per 5 minutes
const REFRESH_RATE_LIMIT = { limit: 30, windowMs: 60 * 1000 }; // 30 attempts per minute
const REFRESH_TOKEN_PREFIX = 'os_rt_';
const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const ACCESS_TOKEN_TTL_SECONDS = 900; // 15 minutes
const JWT_ISSUER = 'open-tms-auth';

export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function generateRefreshToken(): string {
  return `${REFRESH_TOKEN_PREFIX}${randomBytes(16).toString('hex')}`;
}

function getJwtSecret(): string {
  if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET environment variable is required in production');
  }
  return process.env.JWT_SECRET || 'open-tms-dev-secret-change-in-production';
}

function mintShortLivedAccessToken(claims: {
  sub: string;
  email: string;
  firstName: string;
  lastName: string;
  roles: string[];
  permissions: string[];
  organizationId: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    ...claims,
    iat: now,
    exp: now + ACCESS_TOKEN_TTL_SECONDS,
    iss: JWT_ISSUER,
  };

  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', getJwtSecret())
    .update(`${header}.${body}`)
    .digest('base64url');

  return `${header}.${body}.${signature}`;
}

function aggregateRolesAndPermissions(
  userRoles: Array<{ role: { name: string; permissions: unknown } }>,
): { roles: string[]; permissions: string[] } {
  const roles = userRoles.map((ur) => ur.role.name);
  const permSet = new Set<string>();
  for (const ur of userRoles) {
    const perms = Array.isArray(ur.role.permissions) ? (ur.role.permissions as string[]) : [];
    for (const p of perms) permSet.add(p);
  }
  return { roles, permissions: Array.from(permSet) };
}

/**
 * Authenticated OneShip Phase 3B security routes:
 * - TOTP MFA status / enroll / verify / disable
 * - Refresh-token issuance for the current authenticated user
 */
export async function oneshipSecurityAuthenticatedRoutes(server: FastifyInstance) {
  // 1. GET /api/v1/oneship/security/mfa/status
  server.get('/api/v1/oneship/security/mfa/status', {
    schema: {
      description: 'Get TOTP MFA enrollment status for the current authenticated user.',
      tags: ['OneShip Security'],
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: { mfaEnabled: true, mfaEnrolledAt: true, mfaRecoveryCodeHashes: true },
    });

    if (!user) {
      reply.code(404);
      return { data: null, error: 'User not found' };
    }

    return {
      data: {
        mfaEnabled: user.mfaEnabled,
        mfaEnrolledAt: user.mfaEnrolledAt,
        remainingRecoveryCodes: countRemainingRecoveryCodes(user.mfaRecoveryCodeHashes),
      },
      error: null,
    };
  });

  // 2. POST /api/v1/oneship/security/mfa/enroll
  server.post('/api/v1/oneship/security/mfa/enroll', {
    schema: {
      description: 'Generate and store an encrypted TOTP MFA secret (pending verification).',
      tags: ['OneShip Security'],
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: { id: true, email: true, organizationId: true },
    });

    if (!user) {
      reply.code(404);
      return { data: null, error: 'User not found' };
    }

    const secretBase32 = generateMfaSecret();
    const encryptedSecret = encryptMfaSecret(secretBase32);
    const otpauthUri = buildOtpAuthUri(user.email, secretBase32, MFA_ISSUER);

    await server.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id, organizationId: callerOrgId },
        data: {
          mfaSecret: encryptedSecret,
          mfaEnabled: false,
          mfaEnrolledAt: null,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: user.id,
          action: 'security.mfa_enrolled',
          description: 'Generated new TOTP MFA enrollment secret (pending verification)',
          userId: user.id,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });
    });

    return {
      data: {
        otpauthUri,
        secretBase32,
        issuer: MFA_ISSUER,
      },
      error: null,
    };
  });

  // 3. POST /api/v1/oneship/security/mfa/verify
  server.post('/api/v1/oneship/security/mfa/verify', {
    schema: {
      description: 'Verify a 6-digit TOTP code to enable MFA for the current user.',
      tags: ['OneShip Security'],
      body: {
        type: 'object',
        required: ['code'],
        properties: {
          code: { type: 'string', minLength: 6, maxLength: 10 },
        },
      },
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const mfaRate = checkAndRecordActorRateLimit(`mfa_verify:${callerOrgId}:${userId}`, Date.now(), MFA_RATE_LIMIT);
    if (!mfaRate.allowed) {
      await server.prisma.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: userId,
          action: 'security.rate_limit_exceeded',
          description: 'MFA verification rate limit exceeded',
          userId,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });
      reply.header('Retry-After', String(mfaRate.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Too many MFA verification attempts. Please retry later.' };
    }

    const { code } = (req.body ?? {}) as { code?: string };
    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: { id: true, mfaSecret: true, mfaLastUsedStep: true },
    });

    if (!user) {
      reply.code(404);
      return { data: null, error: 'User not found' };
    }

    if (!user.mfaSecret) {
      reply.code(400);
      return { data: null, error: 'MFA enrollment has not been initiated' };
    }

    let secretBase32: string;
    try {
      secretBase32 = decryptMfaSecret(user.mfaSecret);
    } catch {
      reply.code(400);
      return { data: null, error: 'Stored MFA secret could not be decrypted' };
    }

    const totpResult = code ? verifyAndConsumeTotpCode(user.id, secretBase32, code) : { valid: false, replayed: false, matchedStep: null };
    const dbStepReplayed =
      totpResult.valid &&
      totpResult.matchedStep !== null &&
      typeof user.mfaLastUsedStep === 'number' &&
      totpResult.matchedStep <= user.mfaLastUsedStep;

    if (!totpResult.valid || dbStepReplayed) {
      if (totpResult.replayed || dbStepReplayed) {
        await server.prisma.auditLog.create({
          data: {
            orgId: callerOrgId,
            entityType: 'user',
            entityId: user.id,
            action: 'security.mfa_replay_rejected',
            description: 'Replayed TOTP code rejected on MFA verification',
            userId: user.id,
            ipAddress: req.ip ?? null,
            userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
          },
        });
        reply.code(400);
        return { data: null, error: 'TOTP code has already been used; wait for the next 30-second code' };
      }
      reply.code(400);
      return { data: null, error: 'Invalid TOTP verification code' };
    }

    const enrolledAt = new Date();
    const { plainCodes, hashedRecords } = generateMfaRecoveryCodes(8);

    await server.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id, organizationId: callerOrgId },
        data: {
          mfaEnabled: true,
          mfaEnrolledAt: enrolledAt,
          mfaLastUsedStep: totpResult.matchedStep,
          mfaRecoveryCodeHashes: hashedRecords as unknown as Prisma.InputJsonValue,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: user.id,
          action: 'security.mfa_enabled',
          description: 'TOTP MFA verified and enabled; 8 single-use hashed recovery codes generated',
          userId: user.id,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });
    });

    return {
      data: {
        mfaEnabled: true,
        mfaEnrolledAt: enrolledAt,
        recoveryCodes: plainCodes,
        remainingRecoveryCodes: plainCodes.length,
      },
      error: null,
    };
  });

  // 4. POST /api/v1/oneship/security/mfa/disable
  server.post('/api/v1/oneship/security/mfa/disable', {
    schema: {
      description: 'Verify a valid 6-digit TOTP code and disable MFA for the current user.',
      tags: ['OneShip Security'],
      body: {
        type: 'object',
        properties: {
          code: { type: 'string', minLength: 6, maxLength: 10 },
          recoveryCode: { type: 'string', minLength: 8, maxLength: 16 },
        },
      },
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const mfaRate = checkAndRecordActorRateLimit(`mfa_disable:${callerOrgId}:${userId}`, Date.now(), MFA_RATE_LIMIT);
    if (!mfaRate.allowed) {
      await server.prisma.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: userId,
          action: 'security.rate_limit_exceeded',
          description: 'MFA disable rate limit exceeded',
          userId,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });
      reply.header('Retry-After', String(mfaRate.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Too many MFA verification attempts. Please retry later.' };
    }

    const { code, recoveryCode } = (req.body ?? {}) as { code?: string; recoveryCode?: string };
    if (!code && !recoveryCode) {
      reply.code(400);
      return { data: null, error: 'Either a 6-digit TOTP code or a single-use recoveryCode is required' };
    }

    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: {
        id: true,
        mfaSecret: true,
        mfaEnabled: true,
        mfaLastUsedStep: true,
        mfaRecoveryCodeHashes: true,
      },
    });

    if (!user) {
      reply.code(404);
      return { data: null, error: 'User not found' };
    }

    if (!user.mfaEnabled || !user.mfaSecret) {
      reply.code(400);
      return { data: null, error: 'MFA is not enabled for this account' };
    }

    let usedRecoveryCode = false;
    if (recoveryCode) {
      const consumed = consumeMfaRecoveryCode(recoveryCode, user.mfaRecoveryCodeHashes);
      if (!consumed.valid) {
        reply.code(400);
        return {
          data: null,
          error: consumed.alreadyUsed
            ? 'Recovery code has already been used'
            : 'Invalid recovery code',
        };
      }
      usedRecoveryCode = true;
    } else {
      let secretBase32: string;
      try {
        secretBase32 = decryptMfaSecret(user.mfaSecret);
      } catch {
        reply.code(400);
        return { data: null, error: 'Stored MFA secret could not be decrypted' };
      }

      const totpResult = code ? verifyAndConsumeTotpCode(user.id, secretBase32, code) : { valid: false, replayed: false, matchedStep: null };
      const dbStepReplayed =
        totpResult.valid &&
        totpResult.matchedStep !== null &&
        typeof user.mfaLastUsedStep === 'number' &&
        totpResult.matchedStep <= user.mfaLastUsedStep;

      if (!totpResult.valid || dbStepReplayed) {
        if (totpResult.replayed || dbStepReplayed) {
          await server.prisma.auditLog.create({
            data: {
              orgId: callerOrgId,
              entityType: 'user',
              entityId: user.id,
              action: 'security.mfa_replay_rejected',
              description: 'Replayed TOTP code rejected on MFA disable',
              userId: user.id,
              ipAddress: req.ip ?? null,
              userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
            },
          });
          reply.code(400);
          return { data: null, error: 'TOTP code has already been used; wait for the next 30-second code' };
        }
        reply.code(400);
        return { data: null, error: 'Invalid TOTP verification code' };
      }
    }

    const disableResult = await server.prisma.$transaction(async (tx) => {
      const claimed = await tx.user.updateMany({
        where: {
          id: user.id,
          organizationId: callerOrgId,
          mfaEnabled: true,
          ...(usedRecoveryCode
            ? {
                mfaRecoveryCodeHashes: {
                  equals: user.mfaRecoveryCodeHashes as Prisma.InputJsonValue,
                },
              }
            : {}),
        },
        data: {
          mfaSecret: null,
          mfaEnabled: false,
          mfaEnrolledAt: null,
          mfaLastUsedStep: null,
          mfaRecoveryCodeHashes: null as unknown as Prisma.InputJsonValue,
        },
      });

      if (claimed.count === 0) {
        return { conflict: true as const };
      }

      await tx.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: user.id,
          action: 'security.mfa_disabled',
          description: usedRecoveryCode
            ? 'TOTP MFA disabled using a single-use recovery code'
            : 'TOTP MFA disabled after code verification',
          userId: user.id,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });

      return { conflict: false as const };
    });

    if (disableResult.conflict) {
      reply.code(409);
      return {
        data: null,
        error: 'MFA state changed concurrently; please retry',
      };
    }

    return {
      data: {
        mfaEnabled: false,
        mfaEnrolledAt: null,
      },
      error: null,
    };
  });

  // 4b. POST /api/v1/oneship/security/mfa/recovery-codes/verify
  server.post('/api/v1/oneship/security/mfa/recovery-codes/verify', {
    schema: {
      description: 'Verify and consume a single-use MFA recovery code.',
      tags: ['OneShip Security'],
      body: {
        type: 'object',
        required: ['recoveryCode'],
        properties: {
          recoveryCode: { type: 'string', minLength: 8, maxLength: 16 },
        },
      },
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const mfaRate = checkAndRecordActorRateLimit(`mfa_recovery:${callerOrgId}:${userId}`, Date.now(), MFA_RATE_LIMIT);
    if (!mfaRate.allowed) {
      reply.header('Retry-After', String(mfaRate.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Too many recovery code attempts. Please retry later.' };
    }

    const { recoveryCode } = (req.body ?? {}) as { recoveryCode?: string };
    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: { id: true, mfaEnabled: true, mfaRecoveryCodeHashes: true },
    });

    if (!user || !user.mfaEnabled) {
      reply.code(400);
      return { data: null, error: 'MFA is not enabled for this account' };
    }

    const consumed = consumeMfaRecoveryCode(recoveryCode ?? '', user.mfaRecoveryCodeHashes);
    if (!consumed.valid) {
      reply.code(400);
      return {
        data: null,
        error: consumed.alreadyUsed ? 'Recovery code has already been used' : 'Invalid recovery code',
      };
    }

    const recoveryResult = await server.prisma.$transaction(async (tx) => {
      // Atomic CAS on the JSONB array: if a concurrent request already consumed a code, count === 0.
      const claimed = await tx.user.updateMany({
        where: {
          id: user.id,
          organizationId: callerOrgId,
          mfaEnabled: true,
          mfaRecoveryCodeHashes: {
            equals: user.mfaRecoveryCodeHashes as Prisma.InputJsonValue,
          },
        },
        data: {
          mfaRecoveryCodeHashes: consumed.updatedRecords as unknown as Prisma.InputJsonValue,
        },
      });

      if (claimed.count === 0) {
        return { conflict: true as const };
      }

      await tx.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: user.id,
          action: 'security.mfa_recovery_code_used',
          description: `Single-use MFA recovery code consumed (${consumed.remainingCount} remaining)`,
          userId: user.id,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });

      return { conflict: false as const };
    });

    if (recoveryResult.conflict) {
      reply.code(409);
      return {
        data: null,
        error: 'Recovery code was already consumed by a concurrent request',
      };
    }

    return {
      data: {
        verified: true,
        remainingRecoveryCodes: consumed.remainingCount,
      },
      error: null,
    };
  });

  // 4c. POST /api/v1/oneship/security/mfa/recovery-codes/regenerate
  server.post('/api/v1/oneship/security/mfa/recovery-codes/regenerate', {
    schema: {
      description: 'Regenerate 8 single-use MFA recovery codes after verifying a valid TOTP code.',
      tags: ['OneShip Security'],
      body: {
        type: 'object',
        required: ['code'],
        properties: {
          code: { type: 'string', minLength: 6, maxLength: 10 },
        },
      },
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const mfaRate = checkAndRecordActorRateLimit(`mfa_regen:${callerOrgId}:${userId}`, Date.now(), MFA_RATE_LIMIT);
    if (!mfaRate.allowed) {
      reply.header('Retry-After', String(mfaRate.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Too many MFA verification attempts. Please retry later.' };
    }

    const { code } = (req.body ?? {}) as { code?: string };
    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: { id: true, mfaEnabled: true, mfaSecret: true, mfaLastUsedStep: true },
    });

    if (!user || !user.mfaEnabled || !user.mfaSecret) {
      reply.code(400);
      return { data: null, error: 'MFA is not enabled for this account' };
    }

    let secretBase32: string;
    try {
      secretBase32 = decryptMfaSecret(user.mfaSecret);
    } catch {
      reply.code(400);
      return { data: null, error: 'Stored MFA secret could not be decrypted' };
    }

    const totpResult = code ? verifyAndConsumeTotpCode(user.id, secretBase32, code) : { valid: false, replayed: false, matchedStep: null };
    const dbStepReplayed =
      totpResult.valid &&
      totpResult.matchedStep !== null &&
      typeof user.mfaLastUsedStep === 'number' &&
      totpResult.matchedStep <= user.mfaLastUsedStep;

    if (!totpResult.valid || dbStepReplayed) {
      reply.code(400);
      return {
        data: null,
        error:
          totpResult.replayed || dbStepReplayed
            ? 'TOTP code has already been used; wait for the next 30-second code'
            : 'Invalid TOTP verification code',
      };
    }

    const { plainCodes, hashedRecords } = generateMfaRecoveryCodes(8);

    await server.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id, organizationId: callerOrgId },
        data: {
          mfaLastUsedStep: totpResult.matchedStep,
          mfaRecoveryCodeHashes: hashedRecords as unknown as Prisma.InputJsonValue,
        },
      });

      await tx.auditLog.create({
        data: {
          orgId: callerOrgId,
          entityType: 'user',
          entityId: user.id,
          action: 'security.mfa_recovery_codes_regenerated',
          description: '8 single-use hashed MFA recovery codes regenerated',
          userId: user.id,
          ipAddress: req.ip ?? null,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        },
      });
    });

    return {
      data: {
        recoveryCodes: plainCodes,
        remainingRecoveryCodes: plainCodes.length,
      },
      error: null,
    };
  });

  // 5. POST /api/v1/oneship/auth/issue-refresh
  server.post('/api/v1/oneship/auth/issue-refresh', {
    schema: {
      description: 'Issue a 7-day rotatable refresh token bound to a server-side Session.',
      tags: ['OneShip Security'],
    },
  }, async (req, reply) => {
    const userId = req.user?.sub;
    const callerOrgId = req.orgId!;
    if (!userId) {
      reply.code(401);
      return { data: null, error: 'Authentication required' };
    }

    const user = await server.prisma.user.findUnique({
      where: { id: userId, organizationId: callerOrgId },
      select: { id: true, active: true },
    });

    if (!user || !user.active) {
      reply.code(401);
      return { data: null, error: 'User not found or inactive' };
    }

    const refreshToken = generateRefreshToken();
    const tokenHash = hashRefreshToken(refreshToken);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

    await server.prisma.session.create({
      data: {
        userId: user.id,
        tokenHash,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        ipAddress: req.ip ?? null,
        expiresAt,
      },
    });

    return {
      data: {
        refreshToken,
        expiresAt,
      },
      error: null,
    };
  });
}

/**
 * Public OneShip Phase 3B auth routes (registered outside JWT scope):
 * - Refresh-token rotation with replay/reuse detection
 */
export async function oneshipSecurityPublicRoutes(server: FastifyInstance) {
  // POST /api/v1/oneship/auth/refresh
  server.post('/api/v1/oneship/auth/refresh', {
    schema: {
      description: 'Rotate a refresh token and mint a fresh 15-minute access JWT. Revokes all user sessions on replay/reuse.',
      tags: ['OneShip Security'],
      body: {
        type: 'object',
        required: ['refreshToken'],
        properties: {
          refreshToken: { type: 'string', minLength: 1, maxLength: 256 },
        },
      },
    },
  }, async (req, reply) => {
    const refreshRate = checkAndRecordActorRateLimit(
      `auth_refresh:${req.ip ?? 'unknown'}`,
      Date.now(),
      REFRESH_RATE_LIMIT,
    );
    if (!refreshRate.allowed) {
      reply.header('Retry-After', String(refreshRate.retryAfterSeconds));
      reply.code(429);
      return { data: null, error: 'Too many token refresh attempts. Please retry later.' };
    }

    const { refreshToken } = (req.body ?? {}) as { refreshToken?: string };
    const rawToken = typeof refreshToken === 'string' ? refreshToken.trim() : '';
    if (!rawToken) {
      reply.code(401);
      return { data: null, error: 'Invalid or expired refresh token' };
    }

    const tokenHash = hashRefreshToken(rawToken);
    const now = new Date();

    // tenancy-exempt: refresh token establishes caller identity; orgId comes from the linked User record.
    const session = await server.prisma.session.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            roles: {
              include: { role: true },
            },
          },
        },
      },
    });

    if (!session || !session.user || !session.user.active) {
      reply.code(401);
      return { data: null, error: 'Invalid or expired refresh token' };
    }

    // Replay / reuse detection: presenting an already-revoked token revokes ALL sessions for this user.
    if (session.revokedAt !== null) {
      await server.prisma.$transaction(async (tx) => {
        // tenancy-exempt: Session is scoped by verified session.userId (no orgId column on Session).
        await tx.session.updateMany({
          where: { userId: session.userId, revokedAt: null },
          data: { revokedAt: now },
        });

        await tx.auditLog.create({
          data: {
            orgId: session.user.organizationId,
            entityType: 'session',
            entityId: session.id,
            action: 'security.refresh_token_reuse_detected',
            description: 'Refresh token reuse/replay detected; all active sessions for user revoked',
            userId: session.userId,
            ipAddress: req.ip ?? null,
            userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
          },
        });
      });

      reply.code(401);
      return { data: null, error: 'Refresh token reuse detected; all sessions revoked' };
    }

    if (session.expiresAt.getTime() <= now.getTime()) {
      reply.code(401);
      return { data: null, error: 'Invalid or expired refresh token' };
    }

    const newRefreshToken = generateRefreshToken();
    const newHash = hashRefreshToken(newRefreshToken);
    const newExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);

    const rotationResult = await server.prisma.$transaction(async (tx) => {
      // Atomic CAS: only one concurrent refresh request can consume an unrevoked Session row.
      // tenancy-exempt: Session is scoped by verified session.id + session.userId (no orgId column on Session).
      const claimed = await tx.session.updateMany({
        where: { id: session.id, userId: session.userId, revokedAt: null },
        data: {
          revokedAt: now,
          replacedByTokenHash: newHash,
        },
      });

      if (claimed.count === 0) {
        // Concurrent rotation race lost — treat as refresh-token replay and revoke ALL active sessions.
        // tenancy-exempt: Session is scoped by verified session.userId (no orgId column on Session).
        await tx.session.updateMany({
          where: { userId: session.userId, revokedAt: null },
          data: { revokedAt: now },
        });

        await tx.auditLog.create({
          data: {
            orgId: session.user.organizationId,
            entityType: 'session',
            entityId: session.id,
            action: 'security.refresh_token_reuse_detected',
            description: 'Concurrent refresh token reuse/replay detected; all active sessions for user revoked',
            userId: session.userId,
            ipAddress: req.ip ?? null,
            userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
          },
        });

        return { replayed: true as const };
      }

      await tx.session.create({
        data: {
          userId: session.userId,
          tokenHash: newHash,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
          ipAddress: req.ip ?? null,
          expiresAt: newExpiresAt,
        },
      });

      return { replayed: false as const };
    });

    if (rotationResult.replayed) {
      reply.code(401);
      return { data: null, error: 'Refresh token reuse detected; all sessions revoked' };
    }

    const { roles, permissions } = aggregateRolesAndPermissions(session.user.roles);
    const token = mintShortLivedAccessToken({
      sub: session.user.id,
      email: session.user.email,
      firstName: session.user.firstName,
      lastName: session.user.lastName,
      roles,
      permissions,
      organizationId: session.user.organizationId,
    });

    return {
      data: {
        token,
        refreshToken: newRefreshToken,
        expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
      },
      error: null,
    };
  });
}
