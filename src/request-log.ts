import type { MiddlewareHandler } from "hono";

export type Log = (line: Record<string, unknown>) => void;

export const jsonLog: Log = (line) => {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...line }));
};

/**
 * One log line per request: method, path, status and duration.
 *
 * Deliberately left out, so logs never contain personal data:
 * - the client IP and any headers
 * - the query string (sign-in links will carry tokens and email addresses)
 */
export function requestLog(log: Log): MiddlewareHandler {
  return async (c, next) => {
    const start = performance.now();
    await next();
    log({
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - start),
    });
  };
}
