import type { MiddlewareHandler } from "hono";
import { clientIp } from "./client-ip.ts";

export type RateLimitOptions = {
  /** Max requests per key within one window. */
  limit: number;
  windowMs: number;
  now?: () => number;
};

type Window = { start: number; count: number };

/**
 * Fixed-window counters per key, kept in memory only (ADR 0002). Counters
 * reset when the process restarts, which is accepted.
 */
export class FixedWindowCounter {
  private readonly windows = new Map<string, Window>();
  private readonly limit: number;
  private readonly windowMs: number;
  private lastPrune = 0;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Seconds until `key` may be counted again, or 0 if it is under the limit. */
  retryAfter(key: string, t: number): number {
    const w = this.current(key, t);
    if (!w || w.count < this.limit) return 0;
    return Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000));
  }

  count(key: string, t: number): void {
    this.prune(t);
    let w = this.current(key, t);
    if (!w) {
      w = { start: t, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
  }

  private current(key: string, t: number): Window | undefined {
    const w = this.windows.get(key);
    return w && t - w.start < this.windowMs ? w : undefined;
  }

  // Drop expired windows now and then, so the map can't grow forever.
  private prune(t: number) {
    if (t - this.lastPrune < this.windowMs) return;
    for (const [key, w] of this.windows) {
      if (t - w.start >= this.windowMs) this.windows.delete(key);
    }
    this.lastPrune = t;
  }
}

export function tooManyRequests(c: Parameters<MiddlewareHandler>[0], retryAfter: number) {
  c.header("Retry-After", String(retryAfter));
  return c.json({ error: "too_many_requests" }, 429);
}

/** General rate limit per client IP, on every request. */
export function rateLimitPerIp({ limit, windowMs, now = Date.now }: RateLimitOptions): MiddlewareHandler {
  const counter = new FixedWindowCounter(limit, windowMs);

  return async (c, next) => {
    const t = now();
    const key = clientIp(c);
    const retryAfter = counter.retryAfter(key, t);
    if (retryAfter > 0) return tooManyRequests(c, retryAfter);
    counter.count(key, t);
    await next();
  };
}
