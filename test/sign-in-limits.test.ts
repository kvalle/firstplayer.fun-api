import { describe, expect, it } from "vitest";
import { emailKey, ipKey, type SignInLimitsOptions } from "../src/sign-in-limits.ts";
import { setup } from "./setup.ts";

const ORIGIN = "https://test.firstplayer.fun";
const HOUR = 60 * 60 * 1000;

const roomy: SignInLimitsOptions = {
  perEmailPerHour: 100,
  perIpPerHour: 100,
  globalPerHour: 100,
  globalPerDay: 100,
};

async function setupWith(limits: Partial<SignInLimitsOptions>, clock = { t: 0 }) {
  return setup({ signInLimits: { ...roomy, ...limits, now: () => clock.t } });
}

type App = Awaited<ReturnType<typeof setup>>["app"];

function askForLink(app: App, email: string, ip = "1.1.1.1") {
  return app.request("/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, "X-Forwarded-For": ip },
    body: JSON.stringify({ email, callbackURL: `${ORIGIN}/` }),
  });
}

describe("Sign-in Link limits", () => {
  it("limit links per email address, whatever the case", async () => {
    const { app, mailer } = await setupWith({ perEmailPerHour: 2 });
    expect((await askForLink(app, "anna@example.com", "1.1.1.1")).status).toBe(200);
    expect((await askForLink(app, "Anna@Example.com", "2.2.2.2")).status).toBe(200);
    const limited = await askForLink(app, "anna@example.com", "3.3.3.3");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "too_many_requests" });
    expect(mailer.sent).toHaveLength(2);
    // Other addresses are not affected.
    expect((await askForLink(app, "bob@example.com")).status).toBe(200);
  });

  it("limit links per IP address", async () => {
    const { app, mailer } = await setupWith({ perIpPerHour: 2 });
    expect((await askForLink(app, "a@example.com")).status).toBe(200);
    expect((await askForLink(app, "b@example.com")).status).toBe(200);
    expect((await askForLink(app, "c@example.com")).status).toBe(429);
    expect((await askForLink(app, "c@example.com", "2.2.2.2")).status).toBe(200);
    expect(mailer.sent).toHaveLength(3);
  });

  it("cap links per hour for everyone", async () => {
    const clock = { t: 0 };
    const { app, mailer } = await setupWith({ globalPerHour: 2 }, clock);
    expect((await askForLink(app, "a@example.com", "1.1.1.1")).status).toBe(200);
    expect((await askForLink(app, "b@example.com", "2.2.2.2")).status).toBe(200);
    expect((await askForLink(app, "c@example.com", "3.3.3.3")).status).toBe(429);
    expect(mailer.sent).toHaveLength(2);

    clock.t = HOUR;
    expect((await askForLink(app, "c@example.com", "3.3.3.3")).status).toBe(200);
  });

  it("cap links per day for everyone", async () => {
    const clock = { t: 0 };
    const { app } = await setupWith({ globalPerDay: 2 }, clock);
    expect((await askForLink(app, "a@example.com", "1.1.1.1")).status).toBe(200);
    clock.t = 2 * HOUR;
    expect((await askForLink(app, "b@example.com", "2.2.2.2")).status).toBe(200);
    clock.t = 4 * HOUR;
    const limited = await askForLink(app, "c@example.com", "3.3.3.3");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBe(20 * 60 * 60);

    clock.t = 24 * HOUR;
    expect((await askForLink(app, "c@example.com", "3.3.3.3")).status).toBe(200);
  });

  it("reset per email after an hour", async () => {
    const clock = { t: 0 };
    const { app } = await setupWith({ perEmailPerHour: 1 }, clock);
    expect((await askForLink(app, "anna@example.com")).status).toBe(200);
    const limited = await askForLink(app, "anna@example.com");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("3600");
    clock.t = HOUR;
    expect((await askForLink(app, "anna@example.com")).status).toBe(200);
  });

  it("do not count refused requests against other limits", async () => {
    const { app } = await setupWith({ perEmailPerHour: 1, globalPerHour: 2 });
    expect((await askForLink(app, "anna@example.com", "1.1.1.1")).status).toBe(200);
    // Refused by the email limit, so it must not use up the global cap.
    expect((await askForLink(app, "anna@example.com", "2.2.2.2")).status).toBe(429);
    expect((await askForLink(app, "bob@example.com", "3.3.3.3")).status).toBe(200);
  });

  it("answer the same for known and unknown Users", async () => {
    const { app } = await setupWith({ perEmailPerHour: 1 });
    await askForLink(app, "known@example.com");
    await askForLink(app, "unknown@example.com");
    const known = await askForLink(app, "known@example.com");
    const unknown = await askForLink(app, "unknown@example.com");
    expect(known.status).toBe(429);
    expect(unknown.status).toBe(known.status);
    expect(await unknown.text()).toBe(await known.text());
  });

  it("carry CORS headers so the website can read the 429", async () => {
    const { app } = await setupWith({ perEmailPerHour: 1 });
    await askForLink(app, "anna@example.com");
    const limited = await askForLink(app, "anna@example.com");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  });

  it("count variants of one inbox as one address", async () => {
    const { app } = await setupWith({ perEmailPerHour: 1 });
    expect((await askForLink(app, "anna.b@gmail.com", "1.1.1.1")).status).toBe(200);
    expect((await askForLink(app, "annab+x@googlemail.com", "2.2.2.2")).status).toBe(429);
  });

  it("keep the caps for everyone through a restart, but not the others", async () => {
    const clock = { t: 0 };
    const limits = { ...roomy, perEmailPerHour: 1, globalPerDay: 2, now: () => clock.t };
    const first = await setup({ signInLimits: limits });
    expect((await askForLink(first.app, "anna@example.com")).status).toBe(200);

    // Same database, new process.
    const second = await setup({ db: first.db, signInLimits: limits });
    expect((await askForLink(second.app, "anna@example.com")).status).toBe(200);
    expect((await askForLink(second.app, "bob@example.com")).status).toBe(429);
    const stored = first.db.prepare("SELECT * FROM sign_in_link_cap").all();
    expect(JSON.stringify(stored)).not.toMatch(/@|1\.1\.1\.1/);
  });

  it("count IPv6 addresses per /64", async () => {
    const { app } = await setupWith({ perIpPerHour: 1 });
    expect((await askForLink(app, "a@example.com", "2001:db8:1:2::1")).status).toBe(200);
    expect((await askForLink(app, "b@example.com", "2001:db8:1:2:ffff::9")).status).toBe(429);
    expect((await askForLink(app, "c@example.com", "2001:db8:1:3::1")).status).toBe(200);
  });

  it("do not count requests without a valid email address", async () => {
    const { app } = await setupWith({ globalPerHour: 1 });
    expect((await askForLink(app, "x")).status).toBe(400);
    expect((await askForLink(app, "x")).status).toBe(400);
    expect((await askForLink(app, "anna@example.com")).status).toBe(200);
  });

  it("let an invalid body through to Better Auth's own validation", async () => {
    const { app } = await setupWith({});
    const res = await app.request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: "not json",
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe("emailKey", () => {
  it.each([
    ["anna@example.com", "anna@example.com"],
    ["anna+games@example.com", "anna@example.com"],
    ["a.n.na@example.com", "a.n.na@example.com"],
    ["a.n.na+x@gmail.com", "anna@gmail.com"],
    ["anna@googlemail.com", "anna@gmail.com"],
  ])("%s -> %s", (email, key) => {
    expect(emailKey(email)).toBe(key);
  });
});

describe("ipKey", () => {
  it.each([
    ["1.2.3.4", "1.2.3.4"],
    ["::ffff:1.2.3.4", "1.2.3.4"],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
  ])("%s -> %s", (ip, key) => {
    expect(ipKey(ip)).toBe(key);
  });
});
