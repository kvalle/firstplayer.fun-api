import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { magicLink } from "better-auth/plugins";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AuthConfig } from "./config.ts";
import type { Mailer } from "./email.ts";
import type { Log } from "./request-log.ts";

export type AuthDeps = {
  db: DatabaseSync;
  config: AuthConfig;
  allowedOrigins: string[];
  mailer: Mailer;
  log: Log;
};

export const SIGN_IN_LINK_TTL_SECONDS = 15 * 60;
const DAY = 24 * 60 * 60;

/**
 * Sign-in with Sign-in Links (ADR 0001), on Better Auth with the magic-link
 * plugin. Routes live under /api/auth.
 */
export function createAuth({ db, config, allowedOrigins, mailer, log }: AuthDeps) {
  return betterAuth({
    database: db,
    baseURL: config.baseUrl,
    secret: config.secret,
    trustedOrigins: allowedOrigins,
    emailAndPassword: { enabled: false },
    // Abuse protection is our own (ticket 06), not Better Auth's.
    rateLimit: { enabled: false },
    session: {
      expiresIn: 365 * DAY,
      // Extend the session at most once a day while the User is active.
      updateAge: DAY,
    },
    advanced: {
      useSecureCookies: config.baseUrl.startsWith("https://"),
      // Host-only on the API's own host. firstplayer.fun and
      // api.firstplayer.fun are same-site, so the website's credentialed
      // requests still carry it, and it never reaches other subdomains.
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      ipAddress: { disableIpTracking: true },
      // Explicit, because Better Auth turns these off when NODE_ENV=test,
      // and the tests should run what production runs.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    databaseHooks: {
      // A User stores only id, email and created at (ADR 0001). Better Auth
      // requires name and image, so they are always empty, whatever is sent.
      user: {
        create: {
          before: async (user) => ({ data: { ...user, name: "", image: null } }),
        },
      },
      // Store no IP address or user agent with the session.
      session: {
        create: {
          before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }),
        },
      },
    },
    logger: {
      level: "warn",
      // Better Auth messages may contain email addresses, so redact them.
      log: (level, message) => log({ level, msg: "auth", detail: redactEmails(message) }),
    },
    plugins: [
      magicLink({
        expiresIn: SIGN_IN_LINK_TTL_SECONDS,
        storeToken: "hashed",
        sendMagicLink: async ({ email, url, token }) => {
          invalidateEarlierLinks(db, email, token);
          await mailer.send(signInEmail(email, url));
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** Creates or updates Better Auth's tables. Safe to run on every start. */
export async function migrateAuth(auth: Auth) {
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
}

/**
 * Asking for a new link makes earlier ones for the same address stop working.
 * Runs after the new link is stored, so it keeps only the new one.
 */
function invalidateEarlierLinks(db: DatabaseSync, email: string, token: string) {
  db.prepare(
    `DELETE FROM verification
     WHERE identifier LIKE 'magic-link:%'
       AND identifier != ?
       AND lower(json_extract(value, '$.email')) = lower(?)`,
  ).run(`magic-link:${hashToken(token)}`, email);
}

/** Same hash as Better Auth's storeToken: "hashed" (SHA-256, base64url). */
function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

function signInEmail(to: string, url: string) {
  return {
    to,
    subject: "Sign in to firstplayer.fun",
    text: [
      "Open this link to sign in to firstplayer.fun:",
      "",
      url,
      "",
      "The link works once and expires in 15 minutes.",
      "If you didn't ask for this email, you can ignore it.",
    ].join("\n"),
  };
}

function redactEmails(text: string): string {
  return String(text).replace(/[^\s@]+@[^\s@]+/g, "[email]");
}
