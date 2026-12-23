import { describe, expect, it } from "vitest";
import {
  allowOnly,
  createFakeMailer,
  createScalewayMailer,
  EmailError,
  emailKey,
  recordSends,
  SendLog,
  type Mailer,
} from "../src/email.ts";

const message = { to: "player@example.com", subject: "Hei", text: "Tekst" };

describe("fake mailer", () => {
  it("keeps sent messages and never logs the recipient", async () => {
    const lines: Record<string, unknown>[] = [];
    const mailer = createFakeMailer((l) => lines.push(l));
    await mailer.send(message);
    expect(mailer.sent).toEqual([message]);
    expect(JSON.stringify(lines)).not.toContain("player@example.com");
  });

  it("does not log links by default, since they hold tokens", async () => {
    const lines: Record<string, unknown>[] = [];
    const mailer = createFakeMailer((l) => lines.push(l));
    await mailer.send({ ...message, text: "Open http://localhost:3000/verify?token=abc" });
    expect(JSON.stringify(lines)).not.toContain("token=abc");
  });

  it("logs the links with logLinks, so sign-in can be tested locally", async () => {
    const lines: Record<string, unknown>[] = [];
    const mailer = createFakeMailer((l) => lines.push(l), { logLinks: true });
    await mailer.send({
      to: "player@example.com",
      subject: "Sign in",
      text: "Hi player@example.com, open http://localhost:3000/api/auth/magic-link/verify?token=abc&callbackURL=x to sign in.",
    });
    expect(lines).toEqual([
      {
        msg: "email sent (fake)",
        subject: "Sign in",
        links: ["http://localhost:3000/api/auth/magic-link/verify?token=abc&callbackURL=x"],
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain("player@example.com");
  });
});

describe("Scaleway mailer", () => {
  function setup(status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ to: "player@example.com" }), { status });
    }) as typeof globalThis.fetch;
    const mailer = createScalewayMailer({
      from: "no-reply@firstplayer.fun",
      secretKey: "secret",
      projectId: "project",
      fetch,
    });
    return { mailer, calls };
  }

  it("posts the message to the Transactional Email API", async () => {
    const { mailer, calls } = setup();
    await mailer.send(message);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-Auth-Token"]).toBe("secret");
    expect(JSON.parse(init.body as string)).toEqual({
      from: { email: "no-reply@firstplayer.fun", name: "firstplayer.fun" },
      to: [{ email: "player@example.com" }],
      subject: "Hei",
      text: "Tekst",
      project_id: "project",
    });
  });

  it("throws on an error response, without the recipient in the message", async () => {
    const { mailer } = setup(400);
    const error = await mailer.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect((error as Error).message).toContain("400");
    expect((error as Error).message).not.toContain("player@example.com");
  });
});

describe("allowOnly", () => {
  const allowlist = ["Tester@Example.com", "qa.person@gmail.com"];

  function setup() {
    const lines: Record<string, unknown>[] = [];
    const inner = createFakeMailer();
    const mailer = allowOnly(inner, allowlist, (l) => lines.push(l));
    return { inner, mailer, lines };
  }

  it.each(["tester@example.com", "TESTER@example.com", "tester+user2@example.com", " tester@example.com "])(
    "sends to %s, which is on the list",
    async (to) => {
      const { inner, mailer, lines } = setup();
      await mailer.send({ ...message, to });
      expect(inner.sent).toHaveLength(1);
      expect(lines).toEqual([]);
    },
  );

  it("matches Gmail per inbox, ignoring dots", async () => {
    const { inner, mailer } = setup();
    await mailer.send({ ...message, to: "qaperson+x@gmail.com" });
    expect(inner.sent).toHaveLength(1);
  });

  it.each(["other@example.com", "tester@example.org", "xtester@example.com"])(
    "refuses %s without error, and logs without the address",
    async (to) => {
      const { inner, mailer, lines } = setup();
      await expect(mailer.send({ ...message, to })).resolves.toBeUndefined();
      expect(inner.sent).toEqual([]);
      expect(lines).toEqual([{ msg: "email refused (not on allowlist)" }]);
    },
  );

  it("does not count a refused send in the SendLog", async () => {
    const sendLog = new SendLog();
    const failing: Mailer = { send: () => Promise.reject(new Error("boom")) };
    const mailer = allowOnly(recordSends(failing, sendLog), ["tester@example.com"], () => {});
    await mailer.send({ ...message, to: "other@example.com" });
    await mailer.send({ ...message, to: "other2@example.com" });
    expect(sendLog.isFailing()).toBe(false);
  });
});

describe("emailKey", () => {
  it.each([
    ["anna@example.com", "anna@example.com"],
    ["anna+games@example.com", "anna@example.com"],
    ["a.n.na@example.com", "a.n.na@example.com"],
    ["a.n.na+x@gmail.com", "anna@gmail.com"],
    ["anna@googlemail.com", "anna@gmail.com"],
    [" Anna+X@Example.com ", "anna@example.com"],
  ])("%s -> %s", (email, key) => {
    expect(emailKey(email)).toBe(key);
  });
});
