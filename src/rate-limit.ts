import type { Context, MiddlewareHandler } from "hono";
import { clientIp } from "./client-ip.ts";

export type RateLimitOptions = {
  /** Max requests per key within one window. */
  limit: number;
  windowMs: number;
  now?: () => number;
};

export type Window = { start: number; count: number };

/** Counts requests per key in fixed windows. */
export interface WindowCounter {
  /** Seconds until `key` may be counted again, or 0 if it is under the limit. */
  retryAfter(key: string, t: number): number;
  count(key: string, t: number): void;
}

/** Seconds left of a full window, or 0 if the window has room or is over. */
export function secondsLeft(w: Window | undefined, limit: number, windowMs: number, t: number): number {
  if (!w || t - w.start >= windowMs || w.count < limit) return 0;
  return Math.max(1, Math.ceil((w.start + windowMs - t) / 1000));
}

/**
 * Fixed-window counters per key, kept in memory only (ADR 0002). Counters
 * reset when the process restarts, which is accepted.
 */
export class FixedWindowCounter implements WindowCounter {
  private readonly windows = new Map<string, Window>();
  private readonly limit: number;
  private readonly windowMs: number;
  private lastPrune = 0;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  retryAfter(key: string, t: number): number {
    return secondsLeft(this.windows.get(key), this.limit, this.windowMs, t);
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

export function tooManyRequests(c: Context, retryAfter: number) {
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
