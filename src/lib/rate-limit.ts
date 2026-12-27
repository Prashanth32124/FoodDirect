import "server-only";

import { NextResponse } from "next/server";

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

const PRUNE_THRESHOLD = 1000;
const store = new Map<string, BucketEntry>();

function pruneExpired(nowMs: number): void {
  for (const [key, entry] of store.entries()) {
    if (entry.resetAtMs <= nowMs) {
      store.delete(key);
    }
  }
}

/**
 * Extracts the client IP safely, parsing the first non-empty IP from `x-forwarded-for`.
 */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first && first.length > 0) {
      return first;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp && realIp.length > 0) {
    return realIp;
  }
  return "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Lightweight fixed-window rate limiter (per-instance memory).
 */
export function checkRateLimit(
  key: string,
  options: { maxRequests: number; windowMs: number }
): RateLimitResult {
  const nowMs = Date.now();
  if (store.size > PRUNE_THRESHOLD) {
    pruneExpired(nowMs);
  }

  const existing = store.get(key);
  if (!existing || existing.resetAtMs <= nowMs) {
    store.set(key, {
      count: 1,
      resetAtMs: nowMs + options.windowMs,
    });
    return {
      allowed: true,
      remaining: Math.max(0, options.maxRequests - 1),
      retryAfterSeconds: 0,
    };
  }

  if (existing.count >= options.maxRequests) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.resetAtMs - nowMs) / 1000)
    );
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, options.maxRequests - existing.count),
    retryAfterSeconds: 0,
  };
}

export function rateLimitExceededResponse(retryAfterSeconds: number) {
  return NextResponse.json(
    {
      error: "Too many requests. Please slow down and try again.",
      code: "RATE_LIMITED",
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))),
      },
    }
  );
}

/**
 * Clears all rate-limit buckets. Intended strictly for deterministic test isolation.
 */
export function resetRateLimitStore(): void {
  store.clear();
}
