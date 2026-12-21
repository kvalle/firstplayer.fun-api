// One-off command to check email delivery from the server:
//   docker compose exec api node src/send-test-email.ts you@example.com
import { loadConfig } from "./config.ts";
import { createMailer } from "./email.ts";
import { jsonLog } from "./request-log.ts";

const to = process.argv[2];
if (!to || !to.includes("@")) {
  console.error("Usage: node src/send-test-email.ts <recipient>");
  process.exit(2);
}

const config = loadConfig();
const mailer = createMailer(config.email, jsonLog);

await mailer.send({
  to,
  subject: "Test fra firstplayer.fun",
  text: "Dette er en test av e-postutsending fra firstplayer.fun.",
});
jsonLog({ msg: "test email sent", provider: config.email.provider });
