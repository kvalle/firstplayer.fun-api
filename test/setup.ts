import { DatabaseSync } from "node:sqlite";
import { createApp, type AppDeps } from "../src/app.ts";
import { createAuth, migrateAuth } from "../src/auth.ts";
import { createFakeMailer, recordSends, SendLog } from "../src/email.ts";

export const ORIGINS = ["https://firstplayer.fun", "https://test.firstplayer.fun"];

/** The whole app on an in-memory database, as production configures it. */
export async function setup(overrides: Partial<AppDeps> = {}) {
  const lines: Record<string, unknown>[] = [];
  const log = (line: Record<string, unknown>) => lines.push(line);
  const db = overrides.db ?? new DatabaseSync(":memory:");
  const sendLog = overrides.sendLog ?? new SendLog();
  const mailer = recordSends(createFakeMailer(log), sendLog);
  const auth = createAuth({
    db,
    config: {
      baseUrl: "https://api.firstplayer.fun",
      secret: "test-secret-that-is-at-least-32-chars",
    },
    allowedOrigins: ORIGINS,
    mailer,
    log,
  });
  await migrateAuth(auth);
  const app = createApp({
    db,
    allowedOrigins: ORIGINS,
    rateLimit: { limit: 1000, windowMs: 60_000 },
    signInLimits: { perEmailPerHour: 1000, perIpPerHour: 1000, globalPerHour: 1000, globalPerDay: 1000 },
    log,
    auth,
    sendLog,
    ...overrides,
  });
  return { app, db, lines, mailer, sendLog };
}

type App = Awaited<ReturnType<typeof setup>>["app"];
type Mailer = Awaited<ReturnType<typeof setup>>["mailer"];

/** Signs in through a Sign-in Link and returns the Cookie header to send. */
export async function signIn(app: App, mailer: Mailer, email = "anna@example.com"): Promise<string> {
  await app.request("/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGINS[0]! },
    body: JSON.stringify({ email, callbackURL: `${ORIGINS[0]}/` }),
  });
  const link = mailer.sent.at(-1)?.text.match(/https:\/\/\S+/)?.[0];
  if (!link) throw new Error("no link in email");
  const url = new URL(link);
  const res = await app.request(url.pathname + url.search);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}
