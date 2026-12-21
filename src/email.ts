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
      return createFakeMailer(log);
    case "scaleway":
      return createScalewayMailer(config);
  }
}

/** Local and tests: keeps the messages in memory and logs only the subject. */
export function createFakeMailer(log: Log = () => {}): Mailer & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    async send(message) {
      sent.push(message);
      log({ msg: "email sent (fake)", subject: message.subject });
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
