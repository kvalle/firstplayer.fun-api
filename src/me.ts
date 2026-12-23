import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import type { Auth } from "./auth.ts";

/**
 * The signed-in User's own account. DELETE /me deletes the User and all
 * their data right away: sessions, sign-in tokens and Favorites. Favorite
 * Counts are counted from Favorites, so they go down with it.
 */
export function meRoutes(db: DatabaseSync, auth: Auth) {
  const app = new Hono();

  app.delete("/me", async (c) => {
    const headers = c.req.raw.headers;
    const session = await auth.api.getSession({ headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);

    // Sign out first, for the headers that clear the session cookie.
    const signOut = await auth.api.signOut({ headers, returnHeaders: true });
    deleteUser(db, session.user.id, session.user.email);

    for (const cookie of signOut.headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
    c.header("Cache-Control", "private, no-store");
    return c.json({ deleted: true });
  });

  return app;
}

function deleteUser(db: DatabaseSync, userId: string, email: string) {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM favorite WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM session WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM account WHERE userId = ?").run(userId);
    db.prepare(
      `DELETE FROM verification
       WHERE identifier LIKE 'magic-link:%'
         AND lower(json_extract(value, '$.email')) = lower(?)`,
    ).run(email);
    db.prepare("DELETE FROM user WHERE id = ?").run(userId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
