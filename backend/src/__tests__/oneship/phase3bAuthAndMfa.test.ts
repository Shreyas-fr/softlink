import Fastify from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateMfaSecret,
  generateTotpCode,
  resetTotpReplayCache,
  verifyAndConsumeTotpCode,
  verifyTotpCode,
} from '../../services/docIntelligence/MfaService';
import { resetOneShipApiRateLimitStore } from '../../services/docIntelligence/rateLimiter';
import {
  hashRefreshToken,
  oneshipSecurityAuthenticatedRoutes,
  oneshipSecurityPublicRoutes,
} from '../../routes/oneshipSecurity';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '99999999-9999-4999-8999-999999999991';

describe('OneShip Option C — Phase 3B TOTP MFA & Refresh-Token Rotation', () => {
  describe('MfaService (RFC 6238 pure node:crypto)', () => {
    it('round-trips Base32 encoding/decoding and secret encryption at rest', () => {
      const raw = Buffer.from('12345678901234567890', 'utf8');
      const encoded = base32Encode(raw);
      expect(encoded).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
      expect(base32Decode(encoded).toString('utf8')).toBe('12345678901234567890');

      const secret = generateMfaSecret();
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);

      const encrypted = encryptMfaSecret(secret);
      expect(encrypted.startsWith('v1:')).toBe(true);
      expect(encrypted).not.toContain(secret);
      expect(decryptMfaSecret(encrypted)).toBe(secret);

      const uri = buildOtpAuthUri('alice@oneship.io', secret, 'OneShip');
      expect(uri).toContain('otpauth://totp/OneShip:alice%40oneship.io');
      expect(uri).toContain(`secret=${secret}`);
      expect(uri).toContain('issuer=OneShip');
    });

    it('matches RFC 6238 SHA-1 test vector and enforces window tolerance', () => {
      // RFC 6238 Appendix B: secret = "12345678901234567890" (ASCII), T = 59s -> 8-digit 94287082 -> 6-digit 287082
      const rfcSecret = base32Encode(Buffer.from('12345678901234567890', 'utf8'));
      const codeAt59s = generateTotpCode(rfcSecret, 59_000);
      expect(codeAt59s).toBe('287082');

      // Exact match and ±1 step (30s) accepted
      expect(verifyTotpCode(rfcSecret, codeAt59s, 59_000, 1)).toBe(true);
      expect(verifyTotpCode(rfcSecret, codeAt59s, 89_000, 1)).toBe(true);
      expect(verifyTotpCode(rfcSecret, codeAt59s, 29_000, 1)).toBe(true);

      // Outside ±1 step (e.g. +60s) or malformed code rejected
      expect(verifyTotpCode(rfcSecret, codeAt59s, 119_000, 1)).toBe(false);
      expect(verifyTotpCode(rfcSecret, '000000', 59_000, 1)).toBe(false);
      expect(verifyTotpCode(rfcSecret, '12345', 59_000, 1)).toBe(false);
    });
  });

  describe('MFA lifecycle & Refresh-Token Rotation HTTP routes', () => {
    beforeEach(() => {
      resetTotpReplayCache();
      resetOneShipApiRateLimitStore();
    });

    function buildSecurityApp() {
      const state: {
        users: Array<{
          id: string;
          email: string;
          firstName: string;
          lastName: string;
          active: boolean;
          organizationId: string;
          mfaSecret: string | null;
          mfaEnabled: boolean;
          mfaEnrolledAt: Date | null;
          mfaLastUsedStep: number | null;
          mfaRecoveryCodeHashes: unknown;
          roles: Array<{ role: { name: string; permissions: string[] } }>;
        }>;
        sessions: Array<{
          id: string;
          userId: string;
          tokenHash: string;
          userAgent: string | null;
          ipAddress: string | null;
          expiresAt: Date;
          revokedAt: Date | null;
          replacedByTokenHash: string | null;
          createdAt: Date;
        }>;
        auditLogs: Array<{
          orgId: string;
          entityType: string;
          entityId: string;
          action: string;
          description: string;
          userId: string | null;
        }>;
      } = {
        users: [
          {
            id: USER_ID,
            email: 'ops@oneship.test',
            firstName: 'Ops',
            lastName: 'Admin',
            active: true,
            organizationId: ORG_ID,
            mfaSecret: null,
            mfaEnabled: false,
            mfaEnrolledAt: null,
            mfaLastUsedStep: null,
            mfaRecoveryCodeHashes: null,
            roles: [{ role: { name: 'admin', permissions: ['*'] } }],
          },
        ],
        sessions: [],
        auditLogs: [],
      };

      let sessionCounter = 1;

      const prismaOps: any = {
        user: {
          findUnique: jest.fn(async ({ where }: any) => {
            const u = state.users.find(
              (item) =>
                item.id === where.id &&
                (!where.organizationId || item.organizationId === where.organizationId),
            );
            return u ? { ...u } : null;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const u = state.users.find(
              (item) =>
                item.id === where.id &&
                (!where.organizationId || item.organizationId === where.organizationId),
            );
            if (!u) throw new Error('User not found');
            Object.assign(u, data);
            return { ...u };
          }),
          // Compare-and-swap semantics mirroring Postgres conditional UPDATE ... WHERE
          updateMany: jest.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const u of state.users) {
              if (where.id && u.id !== where.id) continue;
              if (where.organizationId && u.organizationId !== where.organizationId) continue;
              if (where.mfaEnabled !== undefined && u.mfaEnabled !== where.mfaEnabled) continue;
              if (
                where.mfaRecoveryCodeHashes?.equals !== undefined &&
                JSON.stringify(u.mfaRecoveryCodeHashes) !== JSON.stringify(where.mfaRecoveryCodeHashes.equals)
              ) continue;
              if (Array.isArray(where.OR)) {
                const ok = where.OR.some((c: any) =>
                  c.mfaLastUsedStep === null
                    ? u.mfaLastUsedStep === null
                    : typeof c.mfaLastUsedStep?.lt === 'number'
                      ? typeof u.mfaLastUsedStep === 'number' && u.mfaLastUsedStep < c.mfaLastUsedStep.lt
                      : false,
                );
                if (!ok) continue;
              }
              Object.assign(u, data);
              count++;
            }
            return { count };
          }),
        },
        session: {
          create: jest.fn(async ({ data }: any) => {
            const created = {
              id: `sess-${sessionCounter++}`,
              userId: data.userId,
              tokenHash: data.tokenHash,
              userAgent: data.userAgent ?? null,
              ipAddress: data.ipAddress ?? null,
              expiresAt: data.expiresAt,
              revokedAt: null,
              replacedByTokenHash: null,
              createdAt: new Date(),
            };
            state.sessions.push(created);
            return { ...created };
          }),
          findUnique: jest.fn(async ({ where }: any) => {
            const s = state.sessions.find((item) => item.tokenHash === where.tokenHash);
            if (!s) return null;
            const user = state.users.find((u) => u.id === s.userId) ?? null;
            return { ...s, user };
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const s = state.sessions.find((item) => item.id === where.id);
            if (!s) throw new Error('Session not found');
            Object.assign(s, data);
            return { ...s };
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const s of state.sessions) {
              if (where.id && s.id !== where.id) continue;
              if (where.userId && s.userId !== where.userId) continue;
              if (where.revokedAt === null && s.revokedAt !== null) continue;
              Object.assign(s, data);
              count++;
            }
            return { count };
          }),
        },
        auditLog: {
          create: jest.fn(async ({ data }: any) => {
            state.auditLogs.push(data);
            return { id: `audit-${state.auditLogs.length}`, ...data };
          }),
        },
      };

      const mockPrisma = {
        ...prismaOps,
        $transaction: jest.fn(async (fn: any) => fn(prismaOps)),
      } as unknown as PrismaClient;

      const app = Fastify();
      app.decorate('prisma', mockPrisma);

      // Register public refresh route without auth context
      app.register(oneshipSecurityPublicRoutes);

      // Register authenticated routes in encapsulated scope with simulated JWT auth
      app.register(async (authed) => {
        authed.addHook('onRequest', async (req) => {
          req.orgId = ORG_ID;
          req.user = {
            sub: USER_ID,
            email: 'ops@oneship.test',
            roles: ['admin'],
            permissions: ['*'],
            organizationId: ORG_ID,
          };
        });
        await authed.register(oneshipSecurityAuthenticatedRoutes);
      });

      return { app, state, prismaOps };
    }

    it('completes full MFA lifecycle: status -> enroll -> reject invalid -> verify -> disable', async () => {
      const { app, state } = buildSecurityApp();
      await app.ready();

      // 1. Initial status
      const status1 = await app.inject({
        method: 'GET',
        url: '/api/v1/oneship/security/mfa/status',
      });
      expect(status1.statusCode).toBe(200);
      expect(status1.json().data).toEqual({
        mfaEnabled: false,
        mfaEnrolledAt: null,
        remainingRecoveryCodes: 0,
      });

      // 2. Enroll
      const enrollRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/enroll',
      });
      expect(enrollRes.statusCode).toBe(200);
      const { secretBase32, otpauthUri, issuer } = enrollRes.json().data;
      expect(issuer).toBe('OneShip');
      expect(otpauthUri).toContain('otpauth://totp/OneShip:');
      expect(state.users[0].mfaSecret?.startsWith('v1:')).toBe(true);
      expect(state.users[0].mfaEnabled).toBe(false);
      expect(state.auditLogs.map((l) => l.action)).toContain('security.mfa_enrolled');

      // 3. Reject invalid code
      const badVerify = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/verify',
        payload: { code: '000000' },
      });
      expect(badVerify.statusCode).toBe(400);
      expect(state.users[0].mfaEnabled).toBe(false);

      // 4. Verify valid TOTP code
      const validCode = generateTotpCode(secretBase32);
      const okVerify = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/verify',
        payload: { code: validCode },
      });
      expect(okVerify.statusCode).toBe(200);
      expect(okVerify.json().data.mfaEnabled).toBe(true);
      expect(okVerify.json().data.mfaEnrolledAt).toBeTruthy();
      expect(state.auditLogs.map((l) => l.action)).toContain('security.mfa_enabled');

      // 4b. Replaying the exact same TOTP code must be rejected
      const replayCodeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/disable',
        payload: { code: validCode },
      });
      expect(replayCodeRes.statusCode).toBe(400);
      expect(replayCodeRes.json().error).toContain('already been used');
      expect(state.auditLogs.map((l) => l.action)).toContain('security.mfa_replay_rejected');

      // 5. Disable MFA with a fresh valid code (next 30s step within +1 window)
      const nextStepCode = generateTotpCode(secretBase32, Date.now() + 30_000);
      const disableRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/disable',
        payload: { code: nextStepCode },
      });
      expect(disableRes.statusCode).toBe(200);
      expect(disableRes.json().data).toEqual({ mfaEnabled: false, mfaEnrolledAt: null });
      expect(state.users[0].mfaSecret).toBeNull();
      expect(state.auditLogs.map((l) => l.action)).toContain('security.mfa_disabled');

      await app.close();
    });

    it('rejects TOTP code replay at service level and accepts next time step', () => {
      const secret = generateMfaSecret();
      const t0 = 1_700_000_000_000;
      const code = generateTotpCode(secret, t0);

      const first = verifyAndConsumeTotpCode(USER_ID, secret, code, t0);
      expect(first.valid).toBe(true);
      expect(first.replayed).toBe(false);

      const second = verifyAndConsumeTotpCode(USER_ID, secret, code, t0 + 5_000);
      expect(second.valid).toBe(false);
      expect(second.replayed).toBe(true);

      const nextCode = generateTotpCode(secret, t0 + 30_000);
      const third = verifyAndConsumeTotpCode(USER_ID, secret, nextCode, t0 + 30_000);
      expect(third.valid).toBe(true);
      expect(third.replayed).toBe(false);
    });

    it('enforces brute-force rate limits on MFA verification (429 + AuditLog)', async () => {
      const { app, state } = buildSecurityApp();
      await app.ready();

      await app.inject({ method: 'POST', url: '/api/v1/oneship/security/mfa/enroll' });

      // 5 bad attempts allowed, 6th must be 429
      for (let i = 0; i < 5; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/oneship/security/mfa/verify',
          payload: { code: '000000' },
        });
        expect(res.statusCode).toBe(400);
      }

      const throttled = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/verify',
        payload: { code: '000000' },
      });
      expect(throttled.statusCode).toBe(429);
      expect(throttled.headers['retry-after']).toBeDefined();
      expect(state.auditLogs.map((l) => l.action)).toContain('security.rate_limit_exceeded');

      await app.close();
    });

    it('handles concurrent refresh-token rotation atomically so only one succeeds and replay revokes all sessions', async () => {
      const { app, state } = buildSecurityApp();
      await app.ready();

      const issueRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/auth/issue-refresh',
      });
      const token1: string = issueRes.json().data.refreshToken;

      // Fire two concurrent refresh requests with the exact same refreshToken
      const [resA, resB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/oneship/auth/refresh',
          payload: { refreshToken: token1 },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/oneship/auth/refresh',
          payload: { refreshToken: token1 },
        }),
      ]);

      const statuses = [resA.statusCode, resB.statusCode].sort();
      expect(statuses).toEqual([200, 401]);

      // Replay detection must have revoked ALL sessions including the winner's new session
      expect(state.sessions.every((s) => s.revokedAt !== null)).toBe(true);
      expect(state.auditLogs.map((l) => l.action)).toContain('security.refresh_token_reuse_detected');

      // Raw refresh token must never appear in stored sessions or audit logs
      expect(JSON.stringify(state.sessions)).not.toContain(token1);
      expect(JSON.stringify(state.auditLogs)).not.toContain(token1);

      await app.close();
    });

    it('enforces multi-instance TOTP replay via DB mfaLastUsedStep and supports single-use hashed recovery codes', async () => {
      const { app, state } = buildSecurityApp();
      await app.ready();

      // Enroll + verify MFA
      const enrollRes = await app.inject({ method: 'POST', url: '/api/v1/oneship/security/mfa/enroll' });
      const { secretBase32 } = enrollRes.json().data;
      const code = generateTotpCode(secretBase32);

      const verifyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/verify',
        payload: { code },
      });
      expect(verifyRes.statusCode).toBe(200);
      const recoveryCodes: string[] = verifyRes.json().data.recoveryCodes;
      expect(recoveryCodes).toHaveLength(8);
      expect(recoveryCodes[0]).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

      // Plaintext recovery codes must NEVER be stored in DB
      const storedHashesJson = JSON.stringify(state.users[0].mfaRecoveryCodeHashes);
      for (const rc of recoveryCodes) {
        expect(storedHashesJson).not.toContain(rc);
        expect(storedHashesJson).not.toContain(rc.replace('-', ''));
      }

      // Simulate a SECOND app instance by clearing the in-memory replay cache
      resetTotpReplayCache();
      // DB mfaLastUsedStep must STILL reject the same TOTP step!
      const crossInstanceReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/disable',
        payload: { code },
      });
      expect(crossInstanceReplay.statusCode).toBe(400);
      expect(crossInstanceReplay.json().error).toContain('already been used');

      // Consume recovery code #1 -> succeeds, remaining drops from 8 -> 7
      const use1 = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/recovery-codes/verify',
        payload: { recoveryCode: recoveryCodes[0] },
      });
      expect(use1.statusCode).toBe(200);
      expect(use1.json().data).toEqual({ verified: true, remainingRecoveryCodes: 7 });

      // Reusing recovery code #1 must fail (single-use!)
      const reuse1 = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/recovery-codes/verify',
        payload: { recoveryCode: recoveryCodes[0] },
      });
      expect(reuse1.statusCode).toBe(400);
      expect(reuse1.json().error).toContain('already been used');

      // Disabling MFA with unused recovery code #2 succeeds
      const disableViaRecovery = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/disable',
        payload: { recoveryCode: recoveryCodes[1] },
      });
      expect(disableViaRecovery.statusCode).toBe(200);
      expect(state.users[0].mfaEnabled).toBe(false);
      expect(state.users[0].mfaRecoveryCodeHashes).toBeNull();

      await app.close();
    });

    it('prevents concurrent double-consumption of one recovery code and invalidates old codes on regeneration', async () => {
      const { app, state, prismaOps } = buildSecurityApp() as any;
      await app.ready();

      const enrollRes = await app.inject({ method: 'POST', url: '/api/v1/oneship/security/mfa/enroll' });
      const { secretBase32 } = enrollRes.json().data;
      const verifyRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/verify',
        payload: { code: generateTotpCode(secretBase32) },
      });
      const oldCodes: string[] = verifyRes.json().data.recoveryCodes;

      // Force both requests to read the user row BEFORE either writes (worst-case interleaving).
      const realFindUnique = prismaOps.user.findUnique.getMockImplementation();
      let pendingReads = 0;
      let releaseReads: () => void = () => {};
      const bothRead = new Promise<void>((r) => { releaseReads = r; });
      prismaOps.user.findUnique.mockImplementation(async (args: any) => {
        const row = await realFindUnique(args);
        pendingReads++;
        if (pendingReads >= 2) releaseReads();
        await bothRead;
        return row ? JSON.parse(JSON.stringify(row)) : row;
      });

      const [a, b] = await Promise.all([
        app.inject({ method: 'POST', url: '/api/v1/oneship/security/mfa/recovery-codes/verify', payload: { recoveryCode: oldCodes[0] } }),
        app.inject({ method: 'POST', url: '/api/v1/oneship/security/mfa/recovery-codes/verify', payload: { recoveryCode: oldCodes[0] } }),
      ]);
      prismaOps.user.findUnique.mockImplementation(realFindUnique);

      const statuses = [a.statusCode, b.statusCode].sort();
      expect(statuses[0]).toBe(200);
      expect(statuses[1]).not.toBe(200); // loser must be rejected (409 conflict)
      const usedCount = (state.users[0].mfaRecoveryCodeHashes as any[]).filter((r) => r.usedAt !== null).length;
      expect(usedCount).toBe(1);

      // Regenerate (next TOTP step) -> every previously issued code must be invalid
      const regen = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/security/mfa/recovery-codes/regenerate',
        payload: { code: generateTotpCode(secretBase32, Date.now() + 30_000) },
      });
      expect(regen.statusCode).toBe(200);
      const newCodes: string[] = regen.json().data.recoveryCodes;
      expect(newCodes).toHaveLength(8);
      expect(newCodes.some((c) => oldCodes.includes(c))).toBe(false);

      for (const old of oldCodes.slice(1, 4)) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/oneship/security/mfa/recovery-codes/verify',
          payload: { recoveryCode: old },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Invalid recovery code');
      }

      await app.close();
    });

    it('rotates refresh tokens and revokes ALL user sessions on replay/reuse detection', async () => {
      const { app, state } = buildSecurityApp();
      await app.ready();

      // 1. Issue initial refresh token (token1)
      const issueRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/auth/issue-refresh',
      });
      expect(issueRes.statusCode).toBe(200);
      const token1: string = issueRes.json().data.refreshToken;
      expect(token1).toMatch(/^os_rt_[a-f0-9]{32}$/);
      expect(state.sessions).toHaveLength(1);
      expect(state.sessions[0].tokenHash).toBe(hashRefreshToken(token1));

      // 2. Rotate token1 -> token2 + fresh 15-min JWT
      const refresh1 = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/auth/refresh',
        payload: { refreshToken: token1 },
      });
      expect(refresh1.statusCode).toBe(200);
      const refresh1Data = refresh1.json().data;
      expect(refresh1Data.expiresInSeconds).toBe(900);
      expect(refresh1Data.refreshToken).toMatch(/^os_rt_[a-f0-9]{32}$/);
      expect(refresh1Data.refreshToken).not.toBe(token1);

      const jwtParts = refresh1Data.token.split('.');
      expect(jwtParts).toHaveLength(3);
      const jwtPayload = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8'));
      expect(jwtPayload.sub).toBe(USER_ID);
      expect(jwtPayload.iss).toBe('open-tms-auth');
      expect(jwtPayload.exp - jwtPayload.iat).toBe(900);

      // Old session marked revoked & linked to replacement hash
      expect(state.sessions[0].revokedAt).not.toBeNull();
      expect(state.sessions[0].replacedByTokenHash).toBe(hashRefreshToken(refresh1Data.refreshToken));
      expect(state.sessions).toHaveLength(2);
      expect(state.sessions[1].revokedAt).toBeNull();

      // 3. Replay attack: attacker reuses already-rotated token1!
      const replayRes = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/auth/refresh',
        payload: { refreshToken: token1 },
      });
      expect(replayRes.statusCode).toBe(401);
      expect(replayRes.json().error).toBe('Refresh token reuse detected; all sessions revoked');

      // ALL sessions for this user (including token2!) must now be revoked
      expect(state.sessions.every((s) => s.revokedAt !== null)).toBe(true);
      expect(state.auditLogs.map((l) => l.action)).toContain(
        'security.refresh_token_reuse_detected',
      );

      // 4. Legitimate user presenting token2 is now also rejected (401)
      const token2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/oneship/auth/refresh',
        payload: { refreshToken: refresh1Data.refreshToken },
      });
      expect(token2Res.statusCode).toBe(401);

      await app.close();
    });
  });
});
