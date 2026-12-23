import { serve } from "@hono/node-server";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createApp } from "./app.ts";
import { createAuth, migrateAuth } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { allowOnly, createMailer, recordSends, SendLog } from "./email.ts";
import { jsonLog } from "./request-log.ts";

const config = loadConfig();

mkdirSync(dirname(config.databasePath), { recursive: true });
const db = openDatabase(config.databasePath);

const sendLog = new SendLog();
const mailer = recordSends(createMailer(config.email, jsonLog), sendLog);
const auth = createAuth({
  db,
  config: config.auth,
  allowedOrigins: config.allowedOrigins,
  // Outside recordSends, so a refused send isn't counted in email-sending.
  mailer: config.emailAllowlist ? allowOnly(mailer, config.emailAllowlist, jsonLog) : mailer,
  log: jsonLog,
});
await migrateAuth(auth);

const app = createApp({
  db,
  allowedOrigins: config.allowedOrigins,
  rateLimit: { limit: config.rateLimitPerMinute, windowMs: 60_000 },
  signInLimits: config.signInLimits,
  log: jsonLog,
  auth,
  sendLog,
});

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  jsonLog({ msg: "listening", port: info.port });
});

function shutdown(signal: string) {
  jsonLog({ msg: "shutting down", signal });
  server.close(() => {
    db.close();
    process.exit(0);
  });
  // Don't hang forever on open connections.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
