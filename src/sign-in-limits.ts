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
export function limitSignInLinks(options: SignInLimitsOptions): MiddlewareHandler {
  const now = options.now ?? Date.now;
  const perEmail = new FixedWindowCounter(options.perEmailPerHour, HOUR);
  const perIp = new FixedWindowCounter(options.perIpPerHour, HOUR);
  const perHour = new FixedWindowCounter(options.globalPerHour, HOUR);
  const perDay = new FixedWindowCounter(options.globalPerDay, DAY);

  return async (c, next) => {
    const email = await emailFrom(c.req.raw);
    // Not an email address: Better Auth refuses it and sends nothing, so it
    // must not use up the caps either.
    if (email === undefined) return next();

    const t = now();
    const checks: [FixedWindowCounter, string][] = [
      [perEmail, email],
      [perIp, ipKey(clientIp(c))],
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
    if (typeof email !== "string") return undefined;
    const normalized = email.trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One IPv6 host usually has a whole /64, so count IPv6 per /64. IPv4 (also
 * when mapped into IPv6) is counted per address.
 */
export function ipKey(ip: string): string {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1]!;
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = ip.includes("::") && tail ? tail.split(":") : [];
  const zeros = Array(Math.max(0, 8 - headParts.length - tailParts.length)).fill("0");
  const full = ip.includes("::") ? [...headParts, ...zeros, ...tailParts] : headParts;
  return full.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
