import type { MiddlewareHandler } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { clientIp } from "./client-ip.ts";
import {
  FixedWindowCounter,
  secondsLeft,
  tooManyRequests,
  type Window,
  type WindowCounter,
} from "./rate-limit.ts";

export type SignInLimitsOptions = {
  perEmailPerHour: number;
  perIpPerHour: number;
  globalPerHour: number;
  globalPerDay: number;
  now?: () => number;
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Abuse protection for asking for Sign-in Links: limits per email address and
 * per IP, and caps per hour and per day for everyone. Protects email cost and
 * sender reputation (spec: Abuse protection).
 *
 * The limits per email and per IP are in memory only, so no email or IP
 * address is ever stored. The two caps hold no personal data and are stored
 * in the database, so a deploy doesn't reset them.
 *
 * A request is counted only if it passes every limit, so a refused request
 * doesn't use up the others. The answer depends only on counters, never on
 * whether a User exists.
 */
export function limitSignInLinks(db: DatabaseSync, options: SignInLimitsOptions): MiddlewareHandler {
  const now = options.now ?? Date.now;
  const perEmail = new FixedWindowCounter(options.perEmailPerHour, HOUR);
  const perIp = new FixedWindowCounter(options.perIpPerHour, HOUR);
  createCapTable(db);
  const perHour = new StoredCap(db, "hour", options.globalPerHour, HOUR);
  const perDay = new StoredCap(db, "day", options.globalPerDay, DAY);

  return async (c, next) => {
    const email = await emailFrom(c.req.raw);
    // Not an email address: Better Auth refuses it and sends nothing, so it
    // must not use up the caps either.
    if (email === undefined) return next();

    const t = now();
    const checks: [WindowCounter, string][] = [
      [perEmail, emailKey(email)],
      [perIp, ipKey(clientIp(c))],
      [perHour, ""],
      [perDay, ""],
    ];
    const retryAfter = Math.max(...checks.map(([counter, key]) => counter.retryAfter(key, t)));
    if (retryAfter > 0) return tooManyRequests(c, retryAfter);

    for (const [counter, key] of checks) counter.count(key, t);
    await next();
  };
}

const CAP_ALERT_SHARE = 0.8;

/**
 * True when the cap per hour or per day for everyone is at 80 % or more, so
 * sign-in is about to stop. Only reads, never counts.
 */
export function isSignInCapNearlyUsed(db: DatabaseSync, options: SignInLimitsOptions): boolean {
  const t = (options.now ?? Date.now)();
  createCapTable(db);
  const caps = [
    new StoredCap(db, "hour", options.globalPerHour, HOUR),
    new StoredCap(db, "day", options.globalPerDay, DAY),
  ];
  return caps.some((cap) => cap.share(t) >= CAP_ALERT_SHARE);
}

function createCapTable(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS sign_in_link_cap (
    name TEXT PRIMARY KEY,
    start INTEGER NOT NULL,
    count INTEGER NOT NULL
  )`);
}

/** One counter for everyone, stored in the database. Ignores the key. */
class StoredCap implements WindowCounter {
  private readonly db: DatabaseSync;
  private readonly name: string;
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(db: DatabaseSync, name: string, limit: number, windowMs: number) {
    this.db = db;
    this.name = name;
    this.limit = limit;
    this.windowMs = windowMs;
  }

  retryAfter(_key: string, t: number): number {
    return secondsLeft(this.window(), this.limit, this.windowMs, t);
  }

  /** How full the cap is, from 0 to 1. A window that is over counts as 0. */
  share(t: number): number {
    const w = this.window();
    if (!w || t - w.start >= this.windowMs) return 0;
    return w.count / this.limit;
  }

  count(_key: string, t: number): void {
    // A new window starts when the stored one is over.
    this.db
      .prepare(
        `INSERT INTO sign_in_link_cap (name, start, count) VALUES (?, ?, 1)
         ON CONFLICT (name) DO UPDATE SET
           start = CASE WHEN ? - start >= ? THEN excluded.start ELSE start END,
           count = CASE WHEN ? - start >= ? THEN 1 ELSE count + 1 END`,
      )
      .run(this.name, t, t, this.windowMs, t, this.windowMs);
  }

  private window(): Window | undefined {
    return this.db.prepare("SELECT start, count FROM sign_in_link_cap WHERE name = ?").get(this.name) as
      | Window
      | undefined;
  }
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
 * Variants of one inbox count as one address: anything from "+" to "@" is
 * dropped, and for Gmail also the dots. Only for counting, never for sending.
 */
export function emailKey(email: string): string {
  const at = email.lastIndexOf("@");
  let local = email.slice(0, at).split("+")[0]!;
  let domain = email.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replaceAll(".", "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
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
