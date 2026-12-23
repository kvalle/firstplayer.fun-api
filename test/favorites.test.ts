import { describe, expect, it } from "vitest";
import { ORIGINS, setup, signIn } from "./setup.ts";

const ORIGIN = ORIGINS[0]!;
const RULE = "0b6f4c1e-2f53-4a7e-9a4b-1c2d3e4f5a6b";
const OTHER_RULE = "9d8c7b6a-5f4e-4d3c-8b2a-1a0b9c8d7e6f";

type App = Awaited<ReturnType<typeof setup>>["app"];

function call(app: App, method: string, path: string, cookie?: string) {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (cookie) headers.Cookie = cookie;
  return app.request(path, { method, headers });
}

const put = (app: App, ruleId: string, cookie?: string) => call(app, "PUT", `/favorites/${ruleId}`, cookie);
const del = (app: App, ruleId: string, cookie?: string) => call(app, "DELETE", `/favorites/${ruleId}`, cookie);
const mine = (app: App, cookie?: string) => call(app, "GET", "/favorites", cookie);
const counts = (app: App, ...ruleIds: string[]) =>
  call(app, "GET", `/favorite-counts?ruleIds=${ruleIds.join(",")}`);

describe("Favorites of the signed-in User", () => {
  it("starts empty", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await mine(app, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ruleIds: [] });
  });

  it("PUT adds a Favorite and answers with the new Favorite Count", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await put(app, RULE, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ruleId: RULE, favorite: true, favoriteCount: 1 });
    expect(await (await mine(app, cookie)).json()).toEqual({ ruleIds: [RULE] });
  });

  it("PUT is idempotent", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    await put(app, RULE, cookie);
    const res = await put(app, RULE, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ruleId: RULE, favorite: true, favoriteCount: 1 });
  });

  it("DELETE removes a Favorite and is idempotent", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    await put(app, RULE, cookie);
    for (let i = 0; i < 2; i++) {
      const res = await del(app, RULE, cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ruleId: RULE, favorite: false, favoriteCount: 0 });
    }
    expect(await (await mine(app, cookie)).json()).toEqual({ ruleIds: [] });
  });

  it("are private to each User", async () => {
    const { app, mailer } = await setup();
    const anna = await signIn(app, mailer, "anna@example.com");
    const bob = await signIn(app, mailer, "bob@example.com");
    await put(app, RULE, anna);
    expect(await (await mine(app, bob)).json()).toEqual({ ruleIds: [] });
    // Bob can't remove Anna's Favorite.
    await del(app, RULE, bob);
    expect(await (await mine(app, anna)).json()).toEqual({ ruleIds: [RULE] });
  });

  it.each([
    ["GET", "/favorites"],
    ["PUT", `/favorites/${RULE}`],
    ["DELETE", `/favorites/${RULE}`],
  ])("%s %s requires a session", async (method, path) => {
    const { app } = await setup();
    const res = await call(app, method, path);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("are never cached", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    expect((await mine(app, cookie)).headers.get("cache-control")).toBe("private, no-store");
    expect((await put(app, RULE, cookie)).headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses a rule id that is not a UUID", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    const res = await put(app, "not-a-uuid", cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_rule_id" });
  });

  it("stores rule ids in lower case", async () => {
    const { app, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    await put(app, RULE.toUpperCase(), cookie);
    expect(await (await mine(app, cookie)).json()).toEqual({ ruleIds: [RULE] });
  });

  it("are deleted with the User", async () => {
    const { app, db, mailer } = await setup();
    const cookie = await signIn(app, mailer);
    await put(app, RULE, cookie);
    db.prepare("DELETE FROM user").run();
    expect(await (await counts(app, RULE)).json()).toEqual({ counts: { [RULE]: 0 } });
  });
});

describe("GET /favorite-counts", () => {
  it("counts the Favorites of each Rule, without a session", async () => {
    const { app, mailer } = await setup();
    const anna = await signIn(app, mailer, "anna@example.com");
    const bob = await signIn(app, mailer, "bob@example.com");
    await put(app, RULE, anna);
    await put(app, RULE, bob);
    await put(app, OTHER_RULE, bob);

    const res = await counts(app, RULE, OTHER_RULE);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ counts: { [RULE]: 2, [OTHER_RULE]: 1 } });
  });

  it("gives 0 for a Rule without Favorites", async () => {
    const { app } = await setup();
    expect(await (await counts(app, RULE)).json()).toEqual({ counts: { [RULE]: 0 } });
  });

  it("can be cached for a short time", async () => {
    const { app } = await setup();
    const res = await counts(app, RULE);
    expect(res.headers.get("cache-control")).toBe("public, max-age=30");
  });

  it.each([
    ["no rule ids", ""],
    ["a rule id that is not a UUID", `${RULE},nope`],
    ["too many rule ids", Array.from({ length: 101 }, () => RULE).join(",")],
  ])("refuses %s", async (_, ruleIds) => {
    const { app } = await setup();
    const res = await call(app, "GET", `/favorite-counts?ruleIds=${ruleIds}`);
    expect(res.status).toBe(400);
  });
});
