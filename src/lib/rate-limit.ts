import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "./env";

export type RateLimitScope = "upload" | "comments" | "reports" | "search";

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
}

export const RATE_LIMIT_POLICIES: Record<RateLimitScope, RateLimitPolicy> = {
  upload: { limit: 60, windowMs: 60_000 },
  comments: { limit: 20, windowMs: 60_000 },
  reports: { limit: 10, windowMs: 60_000 },
  search: { limit: 90, windowMs: 60_000 },
};

interface RateLimitStore {
  buckets: Map<string, number[]>;
  lastCleanupAt: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __resourceHubRateLimiter: RateLimitStore | undefined;
}

function getRateLimitStore(): RateLimitStore {
  if (!globalThis.__resourceHubRateLimiter) {
    globalThis.__resourceHubRateLimiter = {
      buckets: new Map(),
      lastCleanupAt: Date.now(),
    };
  }
  return globalThis.__resourceHubRateLimiter;
}

function cleanupStaleBuckets(store: RateLimitStore, now: number) {
  if (now - store.lastCleanupAt < 120_000) return;
  store.lastCleanupAt = now;
  const maxAgeMs = 10 * 60_000;
  for (const [key, timestamps] of store.buckets.entries()) {
    const active = timestamps.filter((t) => now - t < maxAgeMs);
    if (active.length === 0) {
      store.buckets.delete(key);
    } else {
      store.buckets.set(key, active);
    }
  }
}

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
}

/**
 * In-memory sliding-window rate limiter (zero external dependencies).
 */
export function checkRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
}): RateLimitCheckResult {
  const { rateLimitEnabled } = getEnv();
  if (!rateLimitEnabled) {
    return {
      allowed: true,
      limit: params.limit,
      remaining: params.limit,
      resetMs: 0,
    };
  }

  const now = Date.now();
  const store = getRateLimitStore();
  cleanupStaleBuckets(store, now);

  const windowStart = now - params.windowMs;
  const existing = store.buckets.get(params.key) || [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= params.limit) {
    store.buckets.set(params.key, active);
    const oldest = active[0] ?? now;
    return {
      allowed: false,
      limit: params.limit,
      remaining: 0,
      resetMs: Math.max(1000, oldest + params.windowMs - now),
    };
  }

  active.push(now);
  store.buckets.set(params.key, active);

  const oldest = active[0] ?? now;
  return {
    allowed: true,
    limit: params.limit,
    remaining: Math.max(0, params.limit - active.length),
    resetMs: Math.max(0, oldest + params.windowMs - now),
  };
}

function getClientIdentifier(
  request: NextRequest,
  userId?: string | null
): string {
  if (userId) return `user:${userId}`;
  const forwarded = request.headers.get("x-forwarded-for");
  const ip =
    forwarded?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "localhost";
  return `ip:${ip}`;
}

/**
 * Enforces a sliding-window limit for a route handler. Returns a 429 JSON
 * response if blocked, or `null` when the request is allowed.
 */
export function enforceRateLimit(
  request: NextRequest,
  scope: RateLimitScope,
  userId?: string | null
): NextResponse | null {
  const policy = RATE_LIMIT_POLICIES[scope];
  const subject = getClientIdentifier(request, userId);
  const res = checkRateLimit({
    key: `${scope}:${subject}`,
    limit: policy.limit,
    windowMs: policy.windowMs,
  });

  if (res.allowed) {
    return null;
  }

  const retryAfterSeconds = Math.max(1, Math.ceil(res.resetMs / 1000));
  return NextResponse.json(
    {
      error: `Too many ${scope} requests. Please wait ${retryAfterSeconds}s before trying again.`,
      retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfterSeconds),
        "X-RateLimit-Limit": String(res.limit),
        "X-RateLimit-Remaining": "0",
      },
    }
  );
}
