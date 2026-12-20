import type { Context } from "hono";

/**
 * The client's IP address, used only as a rate limit key. Never log it.
 *
 * In production the API is reachable only through Caddy. Caddy overwrites
 * X-Forwarded-For with the real client IP (it does not trust a value sent by
 * the client), so the last entry is the one Caddy saw. Without the header
 * (local runs) we fall back to the socket address.
 */
export function clientIp(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for");
  if (forwarded) {
    const last = forwarded.split(",").at(-1)?.trim();
    if (last) return last;
  }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  return incoming?.socket?.remoteAddress ?? "unknown";
}
