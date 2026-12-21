import { Hono } from "hono";
import { cors } from "hono/cors";
import type { DatabaseSync } from "node:sqlite";
import type { Auth } from "./auth.ts";
import { isDatabaseReachable } from "./db.ts";
import { rateLimitPerIp, type RateLimitOptions } from "./rate-limit.ts";
import { requestLog, type Log } from "./request-log.ts";

export type AppDeps = {
  db: DatabaseSync;
  allowedOrigins: string[];
  rateLimit: RateLimitOptions;
  log: Log;
  auth: Auth;
};

export function createApp({ db, allowedOrigins, rateLimit, log, auth }: AppDeps) {
  const app = new Hono();

  app.use(requestLog(log));
  // CORS before the rate limit, so a 429 still carries CORS headers and the
  // browser can show it.
  app.use(
    cors({
      origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
      credentials: true,
      allowMethods: ["GET", "PUT", "DELETE", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type"],
      maxAge: 600,
    }),
  );
  app.use(rateLimitPerIp(rateLimit));

  app.get("/health", (c) => {
    if (!isDatabaseReachable(db)) {
      return c.json({ status: "error" }, 503);
    }
    return c.json({ status: "ok" });
  });

  // Sign-in, session and sign-out (Better Auth).
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.notFound((c) => c.json({ error: "not_found" }, 404));

  app.onError((err, c) => {
    // Log only the error type and stack, never the request.
    log({ level: "error", error: err.name, stack: err.stack });
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}
