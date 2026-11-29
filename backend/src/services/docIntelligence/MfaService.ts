/**
 * MfaService — RFC 6238 TOTP Multi-Factor Authentication using pure Node.js
 * `node:crypto` (zero external dependencies) and AES-256-GCM at-rest secret
 * encryption via `secretVault`.
 */

import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { encryptString, decryptString } from '../../security/secretVault.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

/** Encode raw bytes to RFC 4648 Base32 (no padding). */
export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i];
    bits += 8;

    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

/** Decode an RFC 4648 Base32 string (case-insensitive, ignores spaces/hyphens/padding). */
export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=-]+/g, '');
  if (!cleaned) {
    throw new Error('Base32 input is empty');
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) {
      throw new Error(`Invalid Base32 character: ${cleaned[i]}`);
    }
    value = (value << 5) | idx;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/** Generate a cryptographically random 160-bit TOTP secret encoded as Base32. */
export function generateMfaSecret(numBytes = 20): string {
  return base32Encode(randomBytes(numBytes));
}

/** Build an otpauth:// URI compatible with Google Authenticator / Authy / 1Password. */
export function buildOtpAuthUri(
  email: string,
  secretBase32: string,
  issuer = 'OneShip',
): string {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedEmail = encodeURIComponent(email);
  return (
    `otpauth://totp/${encodedIssuer}:${encodedEmail}` +
    `?secret=${secretBase32}&issuer=${encodedIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`
  );
}

/**
 * Compute an RFC 6238 TOTP 6-digit code using HMAC-SHA1 and a 30-second step.
 */
export function generateTotpCode(
  secretBase32: string,
  timestampMs: number = Date.now(),
): string {
  const key = base32Decode(secretBase32);
  const counter = BigInt(Math.floor(timestampMs / 1000 / TOTP_PERIOD_SECONDS));

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(counter, 0);

  const hmac = createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return otp.toString().padStart(TOTP_DIGITS, '0');
}

/**
 * Verify a 6-digit TOTP code against the given Base32 secret within
 * `[-window, +window]` time steps using constant-time comparison.
 */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  timestampMs: number = Date.now(),
  window = 1,
): boolean {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) {
    return false;
  }

  const providedBuf = Buffer.from(normalized, 'utf8');
  let matched = false;

  for (let step = -window; step <= window; step++) {
    const candidateTs = timestampMs + step * TOTP_PERIOD_SECONDS * 1000;
    if (candidateTs < 0) continue;
    const candidate = generateTotpCode(secretBase32, candidateTs);
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (candidateBuf.length === providedBuf.length && timingSafeEqual(candidateBuf, providedBuf)) {
      matched = true;
    }
  }

  return matched;
}

const TOTP_REPLAY_TTL_MS = 120_000; // Covers [-1, +1] 30s steps + skew buffer
const totpUsedStepCache = new Map<string, number>();

export interface TotpConsumeResult {
  valid: boolean;
  replayed: boolean;
  matchedStep: number | null;
}

function pruneExpiredTotpReplayEntries(nowMs: number): void {
  for (const [key, expiresAt] of totpUsedStepCache.entries()) {
    if (expiresAt <= nowMs) {
      totpUsedStepCache.delete(key);
    }
  }
}

/**
 * Reset the in-memory TOTP replay cache (intended for unit/integration tests).
 */
export function resetTotpReplayCache(): void {
  totpUsedStepCache.clear();
}

/**
 * Verify a 6-digit TOTP code and consume it for `(userId, timeStep, code)` so the
 * same OTP cannot be replayed within the validity window.
 */
export function verifyAndConsumeTotpCode(
  userId: string,
  secretBase32: string,
  code: string,
  timestampMs: number = Date.now(),
  window = 1,
): TotpConsumeResult {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, replayed: false, matchedStep: null };
  }

  pruneExpiredTotpReplayEntries(timestampMs);

  const providedBuf = Buffer.from(normalized, 'utf8');
  let matchedStep: number | null = null;
  const baseStep = Math.floor(timestampMs / 1000 / TOTP_PERIOD_SECONDS);

  for (let offset = -window; offset <= window; offset++) {
    const candidateStep = baseStep + offset;
    if (candidateStep < 0) continue;
    const candidateTs = candidateStep * TOTP_PERIOD_SECONDS * 1000;
    const candidate = generateTotpCode(secretBase32, candidateTs);
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (candidateBuf.length === providedBuf.length && timingSafeEqual(candidateBuf, providedBuf)) {
      if (matchedStep === null) {
        matchedStep = candidateStep;
      }
    }
  }

  if (matchedStep === null) {
    return { valid: false, replayed: false, matchedStep: null };
  }

  const replayKey = `${userId}:${matchedStep}:${normalized}`;
  const existingExpiry = totpUsedStepCache.get(replayKey);
  if (existingExpiry !== undefined && existingExpiry > timestampMs) {
    return { valid: false, replayed: true, matchedStep };
  }

  totpUsedStepCache.set(replayKey, timestampMs + TOTP_REPLAY_TTL_MS);
  return { valid: true, replayed: false, matchedStep };
}

/** Encrypt a Base32 TOTP secret for at-rest storage in User.mfaSecret. */
export function encryptMfaSecret(secretBase32: string): string {
  return encryptString(secretBase32);
}

/** Decrypt an encrypted User.mfaSecret back to Base32. */
export function decryptMfaSecret(encryptedSecret: string): string {
  return decryptString(encryptedSecret);
}

// ---------------------------------------------------------------------------
// Single-Use MFA Recovery Codes (stored strictly as per-code salted scrypt hashes)
// ---------------------------------------------------------------------------

const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excludes ambiguous 0/O/1/I
const RECOVERY_CODE_DEFAULT_COUNT = 8;

export interface MfaRecoveryCodeRecord {
  id: string;
  salt: string;
  hash: string;
  usedAt: string | null;
}

function normalizeRecoveryCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashRecoveryCode(normalized: string, saltHex: string): string {
  return scryptSync(normalized, saltHex, 32).toString('hex');
}

function generateSinglePlainRecoveryCode(): string {
  const bytes = randomBytes(8);
  let chars = '';
  for (let i = 0; i < 8; i++) {
    chars += RECOVERY_CODE_ALPHABET[bytes[i] % RECOVERY_CODE_ALPHABET.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

/**
 * Generate N single-use recovery codes. Returns plaintext codes ONCE for display
 * to the user, plus salted scrypt hash records for database storage.
 */
export function generateMfaRecoveryCodes(count = RECOVERY_CODE_DEFAULT_COUNT): {
  plainCodes: string[];
  hashedRecords: MfaRecoveryCodeRecord[];
} {
  const plainCodes: string[] = [];
  const hashedRecords: MfaRecoveryCodeRecord[] = [];

  for (let i = 0; i < count; i++) {
    const plain = generateSinglePlainRecoveryCode();
    const normalized = normalizeRecoveryCode(plain);
    const salt = randomBytes(16).toString('hex');
    const hash = hashRecoveryCode(normalized, salt);

    plainCodes.push(plain);
    hashedRecords.push({
      id: randomUUID(),
      salt,
      hash,
      usedAt: null,
    });
  }

  return { plainCodes, hashedRecords };
}

export function parseMfaRecoveryCodeRecords(raw: unknown): MfaRecoveryCodeRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is MfaRecoveryCodeRecord =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as any).id === 'string' &&
      typeof (item as any).salt === 'string' &&
      typeof (item as any).hash === 'string' &&
      ((item as any).usedAt === null || typeof (item as any).usedAt === 'string'),
  );
}

export function countRemainingRecoveryCodes(raw: unknown): number {
  return parseMfaRecoveryCodeRecords(raw).filter((r) => r.usedAt === null).length;
}

/**
 * Verify and consume a single-use recovery code using constant-time comparison.
 * Never mutates the input array; returns an updated copy with `usedAt` stamped.
 */
export function consumeMfaRecoveryCode(
  rawCode: string,
  storedRaw: unknown,
  nowIso: string = new Date().toISOString(),
): {
  valid: boolean;
  alreadyUsed: boolean;
  matchedId: string | null;
  updatedRecords: MfaRecoveryCodeRecord[];
  remainingCount: number;
} {
  const records = parseMfaRecoveryCodeRecords(storedRaw);
  const normalized = normalizeRecoveryCode(rawCode);
  if (normalized.length !== 8) {
    return {
      valid: false,
      alreadyUsed: false,
      matchedId: null,
      updatedRecords: records,
      remainingCount: records.filter((r) => r.usedAt === null).length,
    };
  }

  let matchedIndex = -1;
  let alreadyUsed = false;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const computedHex = hashRecoveryCode(normalized, rec.salt);
    const computedBuf = Buffer.from(computedHex, 'hex');
    const storedBuf = Buffer.from(rec.hash, 'hex');
    if (computedBuf.length === storedBuf.length && timingSafeEqual(computedBuf, storedBuf)) {
      if (rec.usedAt !== null) {
        alreadyUsed = true;
      } else if (matchedIndex === -1) {
        matchedIndex = i;
      }
    }
  }

  if (matchedIndex === -1) {
    return {
      valid: false,
      alreadyUsed,
      matchedId: null,
      updatedRecords: records,
      remainingCount: records.filter((r) => r.usedAt === null).length,
    };
  }

  const updatedRecords = records.map((r, idx) =>
    idx === matchedIndex ? { ...r, usedAt: nowIso } : { ...r },
  );

  return {
    valid: true,
    alreadyUsed: false,
    matchedId: records[matchedIndex].id,
    updatedRecords,
    remainingCount: updatedRecords.filter((r) => r.usedAt === null).length,
  };
}
