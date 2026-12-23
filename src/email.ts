import type { EmailConfig } from "./config.ts";
import type { Log } from "./request-log.ts";

/**
 * Sending email, with the provider hidden behind one function.
 *
 * Never log the recipient address (spec: no email addresses in logs).
 */
export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export type Mailer = {
  send(message: EmailMessage): Promise<void>;
};

export class EmailError extends Error {}

export function createMailer(config: EmailConfig, log: Log): Mailer {
  switch (config.provider) {
    case "fake":
      return createFakeMailer(log, { logLinks: config.logLinks });
    case "scaleway":
      return createScalewayMailer(config);
  }
}

/**
 * Local and tests: keeps the messages in memory and logs the subject.
 * With `logLinks` it also logs the links, so a Sign-in Link can be opened
 * locally. Off by default, since the links hold sign-in tokens. Never logs
 * the text, which may contain the recipient's address.
 */
export function createFakeMailer(
  log: Log = () => {},
  { logLinks = false }: { logLinks?: boolean } = {},
): Mailer & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    async send(message) {
      sent.push(message);
      const line = { msg: "email sent (fake)", subject: message.subject };
      if (!logLinks) return log(line);
      const links = message.text.match(/https?:\/\/[^\s<>"]+/g) ?? [];
      log({ ...line, links });
    },
  };
}

type ScalewayOptions = {
  from: string;
  secretKey: string;
  projectId: string;
  region?: string;
  fetch?: typeof fetch;
};

/** Scaleway Transactional Email over the HTTP API. */
export function createScalewayMailer({
  from,
  secretKey,
  projectId,
  region = "fr-par",
  fetch: fetchFn = fetch,
}: ScalewayOptions): Mailer {
  const url = `https://api.scaleway.com/transactional-email/v1alpha1/regions/${region}/emails`;
  return {
    async send(message) {
      const res = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Auth-Token": secretKey },
        body: JSON.stringify({
          from: { email: from, name: "firstplayer.fun" },
          to: [{ email: message.to }],
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
          project_id: projectId,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        // The body may echo the recipient, so only the status goes in the error.
        await res.body?.cancel();
        throw new EmailError(`Scaleway send failed with status ${res.status}`);
      }
      await res.body?.cancel();
    },
  };
}

const SENDS_KEPT = 10;
const SEND_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FAILURES_ALERT = 2;

/**
 * The results of the last sends, for the `email-sending` health check. In
 * memory only, so it resets on restart (accepted). Holds no recipients.
 */
export class SendLog {
  private readonly sends: { t: number; ok: boolean }[] = [];
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  record(ok: boolean): void {
    this.sends.push({ t: this.now(), ok });
    if (this.sends.length > SENDS_KEPT) this.sends.shift();
  }

  /** True when 2 or more of the last 10 sends failed, counting only the last 24 hours. */
  isFailing(): boolean {
    const t = this.now();
    const failures = this.sends.filter((s) => !s.ok && t - s.t < SEND_MAX_AGE_MS).length;
    return failures >= FAILURES_ALERT;
  }
}

/** Wraps a mailer so each send is recorded in the log. Failures are passed on. */
export function recordSends<M extends Mailer>(mailer: M, log: SendLog): M {
  return {
    ...mailer,
    async send(message) {
      try {
        await mailer.send(message);
      } catch (err) {
        log.record(false);
        throw err;
      }
      log.record(true);
    },
  };
}

/**
 * Wraps a mailer so it only sends to inboxes on the allowlist (the test API).
 * Matches per inbox with `emailKey`, so "+" and case variants are let through.
 * A refused send is logged without the address and resolves as normal, so
 * the sign-in answer stays the same. Wrap outside `recordSends`, so a refused
 * send is not counted.
 */
export function allowOnly<M extends Mailer>(mailer: M, allowlist: string[], log: Log): M {
  const allowed = new Set(allowlist.map(normalizedKey));
  return {
    ...mailer,
    async send(message) {
      if (!allowed.has(normalizedKey(message.to))) {
        log({ msg: "email refused (not on allowlist)" });
        return;
      }
      await mailer.send(message);
    },
  };
}

function normalizedKey(email: string): string {
  return emailKey(email.trim().toLowerCase());
}

/**
 * Variants of one inbox count as one address: anything from "+" to "@" is
 * dropped, and for Gmail also the dots. Expects a trimmed, lowercased
 * address. Used to compare inboxes, never as the address to send to.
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
