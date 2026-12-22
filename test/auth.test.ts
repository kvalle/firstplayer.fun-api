import { afterEach, describe, expect, it, vi } from "vitest";
import { setup } from "./setup.ts";

type App = Awaited<ReturnType<typeof setup>>["app"];
type Mailer = Awaited<ReturnType<typeof setup>>["mailer"];

const ORIGIN = "https://test.firstplayer.fun";

function askForLink(app: App, email: string, callbackURL = `${ORIGIN}/`) {
  return app.request("/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL }),
  });
}

function lastLink(mailer: Mailer): URL {
  const text = mailer.sent.at(-1)?.text ?? "";
  const match = text.match(/https:\/\/\S+/);
  if (!match) throw new Error("no link in email");
  return new URL(match[0]);
}

function open(app: App, link: URL) {
  return app.request(link.pathname + link.search);
}

function sessionCookie(res: Response): string | undefined {
  return res.headers.getSetCookie().find((c) => c.includes("session_token="));
}

function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function signIn(app: App, mailer: Mailer, email = "anna@example.com") {
  await askForLink(app, email);
  const res = await open(app, lastLink(mailer));
  return cookieHeader(res);
}

function getSession(app: App, cookie: string) {
  return app.request("/api/auth/get-session", { headers: { Cookie: cookie, Origin: ORIGIN } });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("asking for a Sign-in Link", () => {
  it("emails a link to the API", async () => {
    const { app, mailer } = await setup();
    const res = await askForLink(app, "anna@example.com");
    expect(res.status).toBe(200);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.to).toBe("anna@example.com");
    expect(mailer.sent[0]!.subject).toBe("Sign in to firstplayer.fun");
    expect(mailer.sent[0]!.text).toContain("expires in 15 minutes");
    const link = lastLink(mailer);
    expect(link.origin).toBe("https://api.firstplayer.fun");
    expect(link.pathname).toBe("/api/auth/magic-link/verify");
  });

  it("gives the same response whether or not the User exists", async () => {
    const { app, mailer } = await setup();
    await signIn(app, mailer, "known@example.com");

    const known = await askForLink(app, "known@example.com");
    const unknown = await askForLink(app, "unknown@example.com");
    expect(known.status).toBe(unknown.status);
    expect(await known.text()).toBe(await unknown.text());
  });

  it("refuses a callback URL outside our sites", async () => {
    const { app, mailer } = await setup();
    const res = await askForLink(app, "anna@example.com", "https://evil.example/");
    expect(res.status).toBe(403);
    expect(mailer.sent).toHaveLength(0);
  });

  it("stores only a hash of the token", async () => {
    const { app, db, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const token = lastLink(mailer).searchParams.get("token")!;
    const rows = db.prepare("SELECT identifier, value FROM verification").all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
  });
});

describe("opening a Sign-in Link", () => {
  it("creates the User, sets the session cookie and redirects back", async () => {
    const { app, db, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const res = await open(app, lastLink(mailer));

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(db.prepare("SELECT email FROM user").all()).toEqual([{ email: "anna@example.com" }]);
  });

  it("signs an existing User in without creating another", async () => {
    const { app, db, mailer } = await setup();
    await signIn(app, mailer, "anna@example.com");
    await signIn(app, mailer, "anna@example.com");
    expect(db.prepare("SELECT count(*) AS n FROM user").get()).toEqual({ n: 1 });
  });

  it("sets an HttpOnly, Secure, SameSite=Lax, host-only cookie that lasts a year", async () => {
    const { app, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const cookie = sessionCookie(await open(app, lastLink(mailer)));

    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Domain=/i);
    const maxAge = Number(cookie!.match(/Max-Age=(\d+)/i)?.[1]);
    expect(maxAge).toBe(365 * 24 * 60 * 60);
  });

  it("refuses to redirect outside our sites, even if the link is changed", async () => {
    const { app, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const link = lastLink(mailer);
    link.searchParams.set("callbackURL", "https://evil.example/");
    const res = await open(app, link);
    expect(res.status).toBe(403);
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("works only once", async () => {
    const { app, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const link = lastLink(mailer);
    await open(app, link);

    const again = await open(app, link);
    expect(sessionCookie(again)).toBeUndefined();
    expect(again.headers.get("location")).toContain("error=INVALID_TOKEN");
  });

  it("expires after 15 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { app, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    vi.advanceTimersByTime(15 * 60 * 1000 + 1000);

    const res = await open(app, lastLink(mailer));
    expect(sessionCookie(res)).toBeUndefined();
    expect(res.headers.get("location")).toContain("error=INVALID_TOKEN");
  });

  it("stops working when a newer link is asked for", async () => {
    const { app, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const first = lastLink(mailer);
    await askForLink(app, "Anna@Example.com");
    const second = lastLink(mailer);

    expect(sessionCookie(await open(app, first))).toBeUndefined();
    expect(sessionCookie(await open(app, second))).toBeDefined();
  });

  it("does not touch links for other addresses", async () => {
    const { app, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    const anna = lastLink(mailer);
    await askForLink(app, "bob@example.com");

    expect(sessionCookie(await open(app, anna))).toBeDefined();
  });
});

describe("what is stored", () => {
  it("ignores a name sent when asking for a link", async () => {
    const { app, db, mailer } = await setup();
    await app.request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ email: "anna@example.com", name: "<script>EVIL", callbackURL: `${ORIGIN}/` }),
    });
    await open(app, lastLink(mailer));
    expect(db.prepare("SELECT name, image FROM user").get()).toEqual({ name: "", image: null });
  });
  it("keeps no name, image, IP address or user agent", async () => {
    const { app, db, mailer } = await setup();
    await askForLink(app, "anna@example.com");
    await app.request(lastLink(mailer).pathname + lastLink(mailer).search, {
      headers: { "User-Agent": "TestBrowser/1.0", "X-Forwarded-For": "203.0.113.7" },
    });

    const user = db.prepare("SELECT * FROM user").get() as Record<string, unknown>;
    expect(user.id).toEqual(expect.any(String));
    expect(user.email).toBe("anna@example.com");
    expect(user.createdAt).toBeTruthy();
    expect(user.name).toBe("");
    expect(user.image).toBeNull();

    const session = db.prepare("SELECT * FROM session").get() as Record<string, unknown>;
    expect(session.ipAddress).toBeNull();
    expect(session.userAgent).toBeNull();
    expect(db.prepare("SELECT count(*) AS n FROM account").get()).toEqual({ n: 0 });
  });
});

describe("sessions", () => {
  it("are returned for the cookie", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await getSession(app, cookie);
    const body = (await res.json()) as { user: { email: string } };
    expect(body.user.email).toBe("anna@example.com");
  });

  it("never hand the session token to scripts", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const token = decodeURIComponent(cookie.match(/session_token=([^.;]+)/)![1]!);
    const res = await getSession(app, cookie);
    const body = (await res.json()) as { session: Record<string, unknown> };

    expect(body.session.expiresAt).toBeTruthy();
    expect(body.session).not.toHaveProperty("token");
    expect(body.session).not.toHaveProperty("ipAddress");
    expect(body.session).not.toHaveProperty("userAgent");
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("are extended while the User keeps using the site", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const expiresAt = () =>
      new Date((db.prepare("SELECT expiresAt FROM session").get() as { expiresAt: string }).expiresAt).getTime();
    const before = expiresAt();

    vi.advanceTimersByTime(2 * 24 * 60 * 60 * 1000);
    const res = await getSession(app, cookie);
    expect(res.status).toBe(200);
    expect(expiresAt()).toBeGreaterThan(before);
  });

  it("end on sign-out", async () => {
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await app.request("/api/auth/sign-out", {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    expect(res.status).toBe(200);
    expect(db.prepare("SELECT count(*) AS n FROM session").get()).toEqual({ n: 0 });
    expect(await (await getSession(app, cookie)).json()).toBeNull();
  });
});

describe("Better Auth routes we don't use", () => {
  it.each([
    ["POST", "/api/auth/update-user"],
    ["GET", "/api/auth/list-sessions"],
    ["POST", "/api/auth/revoke-sessions"],
    ["POST", "/api/auth/delete-user"],
    ["POST", "/api/auth/sign-in/email"],
    ["POST", "/api/auth/sign-up/email"],
    ["GET", "/api/auth/ok"],
    ["GET", "/api/auth/get-session/"],
    ["GET", "/api/auth/GET-SESSION"],
    ["POST", "/api/auth/get-session"],
  ])("%s %s answers 404", async (method, path) => {
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await app.request(path, {
      method,
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: method === "POST" ? JSON.stringify({ name: "x".repeat(5000) }) : undefined,
    });
    expect(res.status).toBe(404);
    expect(db.prepare("SELECT name FROM user").get()).toEqual({ name: "" });
  });
});

describe("sign-out from another site", () => {
  it("is refused", async () => {
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await app.request("/api/auth/sign-out", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(db.prepare("SELECT count(*) AS n FROM session").get()).toEqual({ n: 1 });
  });
});

describe("CORS for sign-in", () => {
  it("lets test.firstplayer.fun send credentials", async () => {
    const { app } = await setup();
    const preflight = await app.request("/api/auth/sign-in/magic-link", {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");

    const res = await askForLink(app, "anna@example.com");
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });
});

describe("logs", () => {
  it("contain no email addresses or tokens through the whole flow", async () => {
    const { app, lines, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    await askForLink(app, "not-an-email");
    await getSession(app, cookie);
    await app.request("/api/auth/sign-out", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } });

    const text = JSON.stringify(lines);
    expect(text).not.toContain("example.com");
    expect(text).not.toContain(lastLink(mailer).searchParams.get("token")!);
  });
});
