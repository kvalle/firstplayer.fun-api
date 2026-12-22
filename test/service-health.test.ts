import { describe, expect, it } from "vitest";
import { EmailError, recordSends, SendLog, type Mailer } from "../src/email.ts";
import type { SignInLimitsOptions } from "../src/sign-in-limits.ts";
import { setup } from "./setup.ts";

const ORIGIN = "https://test.firstplayer.fun";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type App = Awaited<ReturnType<typeof setup>>["app"];

function askForLink(app: App, n: number) {
  return app.request("/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, "X-Forwarded-For": `1.1.1.${n}` },
    body: JSON.stringify({ email: `player${n}@example.com`, callbackURL: `${ORIGIN}/` }),
  });
}

async function askForLinks(app: App, count: number) {
  for (let i = 0; i < count; i++) expect((await askForLink(app, i)).status).toBe(200);
}

async function health(app: App) {
  const res = await app.request("/health/service");
  return { status: res.status, body: await res.json() };
}

const OK = { status: 200, body: { status: "ok" } };
const failing = (...names: string[]) => ({ status: 503, body: { status: "error", failing: names } });

function setupWith(limits: Partial<SignInLimitsOptions>, clock = { t: 0 }) {
  const signInLimits = {
    perEmailPerHour: 1000,
    perIpPerHour: 1000,
    globalPerHour: 1000,
    globalPerDay: 1000,
    ...limits,
    now: () => clock.t,
  };
  return setup({ signInLimits, sendLog: new SendLog(() => clock.t) });
}

describe("GET /health/service", () => {
  it("answers ok when nothing is wrong", async () => {
    const { app } = await setup();
    expect(await health(app)).toEqual(OK);
  });

  describe("sign-in-caps", () => {
    it.each([
      ["per hour", { globalPerHour: 100 }],
      ["per day", { globalPerDay: 100 }],
    ])("passes at 79 %% and fails at 80 %% of the cap %s", async (_, limits) => {
      const { app } = await setupWith(limits);
      await askForLinks(app, 79);
      expect(await health(app)).toEqual(OK);
      await askForLinks(app, 1);
      expect(await health(app)).toEqual(failing("sign-in-caps"));
    });

    it("passes again when the window is over", async () => {
      const clock = { t: 0 };
      const { app } = await setupWith({ globalPerHour: 10, globalPerDay: 10 }, clock);
      await askForLinks(app, 8);
      expect(await health(app)).toEqual(failing("sign-in-caps"));
      clock.t = HOUR;
      expect((await health(app)).body).toEqual(failing("sign-in-caps").body);
      clock.t = DAY;
      expect(await health(app)).toEqual(OK);
    });
  });

  describe("email-sending", () => {
    it("passes with 1 failed send of the last 10, fails with 2", async () => {
      const { app, sendLog } = await setupWith({});
      sendLog.record(false);
      for (let i = 0; i < 8; i++) sendLog.record(true);
      expect(await health(app)).toEqual(OK);
      // The 10th send.
      sendLog.record(false);
      expect(await health(app)).toEqual(failing("email-sending"));
    });

    it("doesn't count failures pushed out by 10 newer sends", async () => {
      const { app, sendLog } = await setupWith({});
      sendLog.record(false);
      sendLog.record(false);
      for (let i = 0; i < 9; i++) sendLog.record(true);
      expect(await health(app)).toEqual(OK);
    });

    it("doesn't count failures older than 24 hours", async () => {
      const clock = { t: 0 };
      const { app, sendLog } = await setupWith({}, clock);
      sendLog.record(false);
      sendLog.record(false);
      expect(await health(app)).toEqual(failing("email-sending"));
      clock.t = DAY;
      expect(await health(app)).toEqual(OK);
    });
  });

  it("lists both when both fail, with no personal data or counts", async () => {
    const { app, sendLog, lines } = await setupWith({ globalPerHour: 5 });
    await askForLinks(app, 4);
    sendLog.record(false);
    sendLog.record(false);
    const res = await app.request("/health/service");
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toEqual(failing("sign-in-caps", "email-sending").body);
    const all = text + JSON.stringify(lines);
    for (const secret of ["example.com", "1.1.1."]) expect(all).not.toContain(secret);
    expect(text).not.toMatch(/\d/);
  });
});

describe("recordSends", () => {
  it("records successes and failures, and passes failures on", async () => {
    const log = new SendLog(() => 0);
    let fail = false;
    const inner: Mailer = {
      async send() {
        if (fail) throw new EmailError("Scaleway send failed with status 500");
      },
    };
    const mailer = recordSends(inner, log);
    const message = { to: "player@example.com", subject: "Hei", text: "Tekst" };

    await mailer.send(message);
    fail = true;
    await expect(mailer.send(message)).rejects.toThrow(EmailError);
    expect(log.isFailing()).toBe(false);
    await expect(mailer.send(message)).rejects.toThrow(EmailError);
    expect(log.isFailing()).toBe(true);
  });
});
