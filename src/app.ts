import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { DatabaseSync } from "node:sqlite";
import type { Auth } from "./auth.ts";
import { isDatabaseReachable } from "./db.ts";
import { favoriteRoutes } from "./favorites.ts";
import { meRoutes } from "./me.ts";
import { rateLimitPerIp, type RateLimitOptions } from "./rate-limit.ts";
import { requestLog, type Log } from "./request-log.ts";
import type { SendLog } from "./email.ts";
import { serviceHealth } from "./service-health.ts";
import { isSignInCapNearlyUsed, limitSignInLinks, type SignInLimitsOptions } from "./sign-in-limits.ts";

export type AppDeps = {
  db: DatabaseSync;
  allowedOrigins: string[];
  rateLimit: RateLimitOptions;
  signInLimits: SignInLimitsOptions;
  log: Log;
  auth: Auth;
  /** Results of email sends, for the `email-sending` check. */
  sendLog: SendLog;
};

export function createApp({ db, allowedOrigins, rateLimit, signInLimits, log, auth, sendLog }: AppDeps) {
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

  // Problems inside the service while it is up. One endpoint for all checks,
  // so Better Stack needs only one monitor for it.
  app.get("/health/service", (c) =>
    serviceHealth(c, [
      { name: "sign-in-caps", passes: () => !isSignInCapNearlyUsed(db, signInLimits) },
      { name: "email-sending", passes: () => !sendLog.isFailing() },
    ]),
  );

  // Sign-in, session and sign-out (Better Auth). Only the routes we use are
  // passed on. Better Auth has many more (update-user, list-sessions, ...)
  // that would let Users store data we don't want or read session tokens.
  const toAuth = (c: Context) => auth.handler(c.req.raw);
  app.post("/api/auth/sign-in/magic-link", limitSignInLinks(db, signInLimits), toAuth);
  app.get("/api/auth/magic-link/verify", toAuth);
  app.get("/api/auth/get-session", async (c) => withoutSessionSecrets(await toAuth(c)));
  app.post("/api/auth/sign-out", toAuth);

  app.route("/", favoriteRoutes(db, auth));
  app.route("/", meRoutes(db, auth, allowedOrigins, log));

  app.notFound((c) => c.json({ error: "not_found" }, 404));

  app.onError((err, c) => {
    // Log only the error type and stack, never the request.
    log({ level: "error", error: err.name, stack: err.stack });
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}

/**
 * get-session returns the session token in the JSON body. The cookie is
 * HttpOnly so scripts can't read the token, and the body must not hand it
 * out either (an XSS on the website could otherwise steal the session).
 */
async function withoutSessionSecrets(res: Response): Promise<Response> {
  if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return res;
  const body = (await res.json()) as { session?: Record<string, unknown> } | null;
  if (body?.session) {
    delete body.session.token;
    delete body.session.ipAddress;
    delete body.session.userAgent;
  }
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status: res.status, headers });
}
