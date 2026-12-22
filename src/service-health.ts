import type { Context } from "hono";

/**
 * A check for `GET /health/service`: a name, and a function that says
 * whether it passes. Add new checks here, not as new endpoints.
 */
export type HealthCheck = { name: string; passes: () => boolean };

/**
 * 200 `{"status":"ok"}` when all checks pass, otherwise 503 with only the
 * names of the failing checks (never counts or error messages).
 */
export function serviceHealth(c: Context, checks: HealthCheck[]) {
  const failing = checks.filter((check) => !check.passes()).map((check) => check.name);
  if (failing.length > 0) return c.json({ status: "error", failing }, 503);
  return c.json({ status: "ok" });
}
