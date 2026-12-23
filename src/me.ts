import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import type { Auth } from "./auth.ts";
import type { Log } from "./request-log.ts";

/**
 * The signed-in User's own account. DELETE /me deletes the User and all
 * their data right away: sessions, unused Sign-in Links and Favorites. Favorite
 * Counts are counted from Favorites, so they go down with it.
 */
export function meRoutes(db: DatabaseSync, auth: Auth, allowedOrigins: string[], log: Log) {
  const app = new Hono();

  app.delete("/me", async (c) => {
    // Deleting can't be undone, so only the website may ask, on top of CORS
    // and SameSite. Better Auth checks Origin only on its own routes.
    if (!allowedOrigins.includes(c.req.header("Origin") ?? "")) {
      return c.json({ error: "forbidden" }, 403);
    }
    const headers = c.req.raw.headers;
    const session = await auth.api.getSession({ headers });
    if (!session) return c.json({ error: "unauthorized" }, 401);

    deleteUser(db, session.user.id, session.user.email);
    // Only for the headers that clear the session cookie; the session row
    // is already gone. If it fails, the User is still deleted and the cookie
    // no longer works, so the answer must still say so.
    try {
      const signOut = await auth.api.signOut({ headers, returnHeaders: true });
      for (const cookie of signOut.headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      log({ level: "warn", msg: "sign-out after delete failed", error: error.name, stack: error.stack });
    }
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
    // Unused Sign-in Links (Better Auth stores them as magic-link:*).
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
