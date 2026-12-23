import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { askForLink, ORIGINS, setup, signIn, type App } from "./setup.ts";

const ORIGIN = ORIGINS[0]!;
const RULE = "0b6f4c1e-2f53-4a7e-9a4b-1c2d3e4f5a6b";

function call(app: App, method: string, path: string, cookie?: string) {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (cookie) headers.Cookie = cookie;
  return app.request(path, { method, headers });
}

const deleteMe = (app: App, cookie?: string) => call(app, "DELETE", "/me", cookie);
const session = async (app: App, cookie: string) =>
  (await call(app, "GET", "/api/auth/get-session", cookie)).json();
const count = (db: DatabaseSync, sql: string) => (db.prepare(sql).get() as { n: number }).n;

describe("DELETE /me", () => {
  it("requires a session", async () => {
    const { app } = await setup();
    const res = await deleteMe(app);
    expect(res.status).toBe(401);
  });

  it("deletes the User, their sessions, unused Sign-in Links and Favorites", async () => {
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer, "anna@example.com");
    const other = await signIn(app, mailer, "anna@example.com");
    await call(app, "PUT", `/favorites/${RULE}`, cookie);
    // An unused Sign-in Link for the same address.
    await askForLink(app, "anna@example.com");

    const res = await deleteMe(app, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });

    expect(count(db, "SELECT count(*) AS n FROM user")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM session")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM account")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM favorite")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM verification")).toBe(0);
    expect(await session(app, other)).toBeNull();
  });

  it.each([
    ["no Origin", undefined],
    ["another Origin", "https://evil.example"],
  ])("refuses requests with %s, and deletes nothing", async (_, origin) => {
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const headers: Record<string, string> = { Cookie: cookie };
    if (origin) headers.Origin = origin;
    const res = await app.request("/me", { method: "DELETE", headers });
    expect(res.status).toBe(403);
    expect(count(db, "SELECT count(*) AS n FROM user")).toBe(1);
  });

  it("still says the User is deleted if signing out fails afterwards", async () => {
    const { app, auth, db, lines, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    vi.spyOn(auth.api, "signOut").mockRejectedValue(new Error("boom"));

    const res = await deleteMe(app, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(count(db, "SELECT count(*) AS n FROM user")).toBe(0);
    expect(lines).toContainEqual(expect.objectContaining({ level: "warn", msg: "sign-out after delete failed" }));
  });

  it("clears the session cookie", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await deleteMe(app, cookie);
    const cleared = res.headers.getSetCookie().find((c) => c.includes("session_token="));
    expect(cleared).toMatch(/Max-Age=0/i);
  });

  it("lowers Favorite Counts and leaves other Users alone", async () => {
    const { app, mailer } = await setup();
    const anna = await signIn(app, mailer, "anna@example.com");
    const bob = await signIn(app, mailer, "bob@example.com");
    await call(app, "PUT", `/favorites/${RULE}`, anna);
    await call(app, "PUT", `/favorites/${RULE}`, bob);

    await deleteMe(app, anna);

    const res = await call(app, "GET", `/favorite-counts?ruleIds=${RULE}`);
    expect(await res.json()).toEqual({ counts: { [RULE]: 1 } });
    expect(await (await call(app, "GET", "/favorites", bob)).json()).toEqual({ ruleIds: [RULE] });
  });

  it("signing in again with the same address creates a new, empty User", async () => {
    const { app, mailer } = await setup();
    const before = await signIn(app, mailer, "anna@example.com");
    const oldId = ((await session(app, before)) as { user: { id: string } }).user.id;
    await call(app, "PUT", `/favorites/${RULE}`, before);
    await deleteMe(app, before);

    const after = await signIn(app, mailer, "anna@example.com");
    const newId = ((await session(app, after)) as { user: { id: string } }).user.id;
    expect(newId).not.toBe(oldId);
    expect(await (await call(app, "GET", "/favorites", after)).json()).toEqual({ ruleIds: [] });
  });
});
