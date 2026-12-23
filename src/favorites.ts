import { Hono, type Context } from "hono";
import type { DatabaseSync } from "node:sqlite";
import type { Auth } from "./auth.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_RULE_IDS = 100;
const COUNTS_MAX_AGE_SECONDS = 30;

/**
 * Favorites (a User's saved Rules) and the public Favorite Count per Rule.
 *
 * Rule ids are UUIDs from the static rules.json. The API doesn't know which
 * Rules exist, so it only checks the format. A Favorite Count is always
 * counted from the Favorites that exist; there is no separate counter.
 */
export function favoriteRoutes(db: DatabaseSync, auth: Auth) {
  createFavoriteTable(db);
  const app = new Hono<{ Variables: { userId: string } }>();

  const requireUser = async (c: Context, next: () => Promise<void>) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);
    c.set("userId", session.user.id);
    await next();
    // A User's own Favorites must never be cached.
    c.header("Cache-Control", "private, no-store");
  };

  app.get("/favorites", requireUser, (c) => {
    const rows = db
      .prepare("SELECT rule_id FROM favorite WHERE user_id = ? ORDER BY created_at, rule_id")
      .all(c.get("userId")) as { rule_id: string }[];
    return c.json({ ruleIds: rows.map((r) => r.rule_id) });
  });

  app.put("/favorites/:ruleId", requireUser, (c) => {
    const ruleId = toRuleId(c.req.param("ruleId") ?? "");
    if (!ruleId) return c.json({ error: "invalid_rule_id" }, 400);
    db.prepare("INSERT OR IGNORE INTO favorite (user_id, rule_id, created_at) VALUES (?, ?, ?)").run(
      c.get("userId"),
      ruleId,
      Date.now(),
    );
    return c.json({ ruleId, favorite: true, favoriteCount: countOf(db, ruleId) });
  });

  app.delete("/favorites/:ruleId", requireUser, (c) => {
    const ruleId = toRuleId(c.req.param("ruleId") ?? "");
    if (!ruleId) return c.json({ error: "invalid_rule_id" }, 400);
    db.prepare("DELETE FROM favorite WHERE user_id = ? AND rule_id = ?").run(c.get("userId"), ruleId);
    return c.json({ ruleId, favorite: false, favoriteCount: countOf(db, ruleId) });
  });

  // Public, so it holds only totals, never who.
  app.get("/favorite-counts", (c) => {
    const raw = (c.req.query("ruleIds") ?? "").split(",").filter(Boolean);
    const ruleIds = raw.map(toRuleId);
    if (ruleIds.length === 0 || ruleIds.length > MAX_RULE_IDS || ruleIds.some((id) => !id)) {
      return c.json({ error: "invalid_rule_ids" }, 400);
    }
    const counts: Record<string, number> = {};
    for (const id of ruleIds as string[]) counts[id] = countOf(db, id);
    c.header("Cache-Control", `public, max-age=${COUNTS_MAX_AGE_SECONDS}`);
    return c.json({ counts });
  });

  return app;
}

function toRuleId(value: string): string | undefined {
  const id = value.toLowerCase();
  return UUID.test(id) ? id : undefined;
}

function countOf(db: DatabaseSync, ruleId: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM favorite WHERE rule_id = ?").get(ruleId) as { n: number };
  return row.n;
}

/** Needs Better Auth's user table, so run it after migrateAuth. */
function createFavoriteTable(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS favorite (
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, rule_id)
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS favorite_rule_id ON favorite (rule_id)");
}
