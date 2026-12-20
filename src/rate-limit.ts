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
 * Fixed-window rate limit per client IP, kept in memory only (ADR 0002).
 * Counters reset when the process restarts, which is accepted.
 */
export function rateLimitPerIp({ limit, windowMs, now = Date.now }: RateLimitOptions): MiddlewareHandler {
  const windows = new Map<string, Window>();
  let lastPrune = now();

  return async (c, next) => {
    const t = now();

    // Drop expired windows now and then, so the map can't grow forever.
    if (t - lastPrune >= windowMs) {
      for (const [key, w] of windows) {
        if (t - w.start >= windowMs) windows.delete(key);
      }
      lastPrune = t;
    }

    const key = clientIp(c);
    let w = windows.get(key);
    if (!w || t - w.start >= windowMs) {
      w = { start: t, count: 0 };
      windows.set(key, w);
    }
    w.count++;

    if (w.count > limit) {
      const retryAfter = Math.ceil((w.start + windowMs - t) / 1000);
      c.header("Retry-After", String(retryAfter));
      return c.json({ error: "too_many_requests" }, 429);
    }
    await next();
  };
}
