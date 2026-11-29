/**
 * Reusable in-memory sliding-window per-actor rate limiter for OneShip endpoints.
 * Controlled via ONESHIP_API_RATE_LIMIT_PER_MIN (default 120; 0 disables).
 */

const DEFAULT_API_RATE_LIMIT_PER_MIN = 120;
const RATE_LIMIT_WINDOW_MS = 60_000;

const actorRateLimitBuckets = new Map<string, number[]>();

export interface ActorRateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export function getOneShipApiRateLimitPerMin(): number {
  const raw = process.env.ONESHIP_API_RATE_LIMIT_PER_MIN;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_API_RATE_LIMIT_PER_MIN;
}

export function resetOneShipApiRateLimitStore(): void {
  actorRateLimitBuckets.clear();
}

export interface ActorRateLimitOptions {
  limit?: number;
  windowMs?: number;
}

export function checkAndRecordActorRateLimit(
  actorKey: string,
  nowMs: number = Date.now(),
  options?: ActorRateLimitOptions,
): ActorRateLimitResult {
  const configuredGlobalLimit = getOneShipApiRateLimitPerMin();
  const limit =
    options?.limit !== undefined
      ? configuredGlobalLimit <= 0
        ? 0
        : Math.max(0, Math.floor(options.limit))
      : configuredGlobalLimit;
  const windowMs =
    options?.windowMs !== undefined && options.windowMs > 0
      ? Math.floor(options.windowMs)
      : RATE_LIMIT_WINDOW_MS;

  if (limit <= 0) {
    return {
      allowed: true,
      limit: 0,
      remaining: Number.MAX_SAFE_INTEGER,
      retryAfterSeconds: 0,
    };
  }

  const cutoff = nowMs - windowMs;
  const existing = actorRateLimitBuckets.get(actorKey) ?? [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= limit) {
    actorRateLimitBuckets.set(actorKey, active);
    const oldestTs = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1_000, oldestTs + windowMs - nowMs);
    return {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
    };
  }

  active.push(nowMs);
  actorRateLimitBuckets.set(actorKey, active);

  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - active.length),
    retryAfterSeconds: 0,
  };
}
