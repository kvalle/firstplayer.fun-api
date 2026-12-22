import type { MiddlewareHandler } from "hono";
import { clientIp } from "./client-ip.ts";
import { FixedWindowCounter, tooManyRequests } from "./rate-limit.ts";

export type SignInLimitsOptions = {
  perEmailPerHour: number;
  perIpPerHour: number;
  globalPerHour: number;
  globalPerDay: number;
  now?: () => number;
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const GLOBAL = "all";

/**
 * Abuse protection for asking for Sign-in Links: limits per email address and
 * per IP, and global caps per hour and per day. Protects email cost and sender
 * reputation (spec: Abuse protection). In memory only.
 *
 * A request is counted only if it passes every limit, so a refused request
 * doesn't use up the others. The answer depends only on counters, never on
 * whether a User exists.
 */
export function signInLimits(o: SignInLimitsOptions): MiddlewareHandler {
  const now = o.now ?? Date.now;
  const perEmail = new FixedWindowCounter(o.perEmailPerHour, HOUR);
  const perIp = new FixedWindowCounter(o.perIpPerHour, HOUR);
  const perHour = new FixedWindowCounter(o.globalPerHour, HOUR);
  const perDay = new FixedWindowCounter(o.globalPerDay, DAY);

  return async (c, next) => {
    const email = await emailFrom(c.req.raw);
    // No usable email: Better Auth refuses it and sends nothing.
    if (email === undefined) return next();

    const t = now();
    const checks: [FixedWindowCounter, string][] = [
      [perEmail, email],
      [perIp, clientIp(c)],
      [perHour, GLOBAL],
      [perDay, GLOBAL],
    ];
    const retryAfter = Math.max(...checks.map(([counter, key]) => counter.retryAfter(key, t)));
    if (retryAfter > 0) return tooManyRequests(c, retryAfter);

    for (const [counter, key] of checks) counter.count(key, t);
    await next();
  };
}

async function emailFrom(req: Request): Promise<string | undefined> {
  try {
    // Clone, so Better Auth can still read the body.
    const body = (await req.clone().json()) as { email?: unknown } | null;
    const email = body?.email;
    return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}
