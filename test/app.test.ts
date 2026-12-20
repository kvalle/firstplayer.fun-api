import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createApp, type AppDeps } from "../src/app.ts";

function setup(overrides: Partial<AppDeps> = {}) {
  const lines: Record<string, unknown>[] = [];
  const db = new DatabaseSync(":memory:");
  const app = createApp({
    db,
    allowedOrigins: ["https://firstplayer.fun", "https://test.firstplayer.fun"],
    rateLimit: { limit: 100, windowMs: 60_000 },
    log: (line) => lines.push(line),
    ...overrides,
  });
  return { app, db, lines };
}

describe("GET /health", () => {
  it("answers ok when the database is reachable", async () => {
    const { app } = setup();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 503 when the database is not reachable", async () => {
    const { app, db } = setup();
    db.close();
    const res = await app.request("/health");
    expect(res.status).toBe(503);
  });
});

describe("unknown routes", () => {
  it("answer 404 as JSON", async () => {
    const { app } = setup();
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("CORS", () => {
  it.each(["https://firstplayer.fun", "https://test.firstplayer.fun"])(
    "allows %s with credentials",
    async (origin) => {
      const { app } = setup();
      const res = await app.request("/health", { headers: { Origin: origin } });
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    },
  );

  it.each(["https://evil.example", "http://firstplayer.fun", "https://firstplayer.fun.evil.example"])(
    "does not allow %s",
    async (origin) => {
      const { app } = setup();
      const res = await app.request("/health", { headers: { Origin: origin } });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    },
  );

  it("answers preflight requests from an allowed origin", async () => {
    const { app } = setup();
    const res = await app.request("/favorites/x", {
      method: "OPTIONS",
      headers: {
        Origin: "https://firstplayer.fun",
        "Access-Control-Request-Method": "PUT",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toContain("PUT");
  });
});

describe("rate limit per IP", () => {
  it("answers 429 with Retry-After past the limit, per IP", async () => {
    const { app } = setup({ rateLimit: { limit: 2, windowMs: 60_000 } });
    const from = (ip: string) => ({ headers: { "X-Forwarded-For": ip } });

    expect((await app.request("/health", from("1.1.1.1"))).status).toBe(200);
    expect((await app.request("/health", from("1.1.1.1"))).status).toBe(200);
    const limited = await app.request("/health", from("1.1.1.1"));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    expect((await app.request("/health", from("2.2.2.2"))).status).toBe(200);
  });

  it("resets when the window has passed", async () => {
    let t = 0;
    const { app } = setup({ rateLimit: { limit: 1, windowMs: 1000, now: () => t } });
    const opts = { headers: { "X-Forwarded-For": "1.1.1.1" } };

    expect((await app.request("/health", opts)).status).toBe(200);
    expect((await app.request("/health", opts)).status).toBe(429);
    t = 1000;
    expect((await app.request("/health", opts)).status).toBe(200);
  });

  it("uses the last X-Forwarded-For entry, so a spoofed first entry doesn't help", async () => {
    const { app } = setup({ rateLimit: { limit: 1, windowMs: 60_000 } });
    const spoofed = (fake: string) => ({
      headers: { "X-Forwarded-For": `${fake}, 1.1.1.1` },
    });

    expect((await app.request("/health", spoofed("9.9.9.1"))).status).toBe(200);
    expect((await app.request("/health", spoofed("9.9.9.2"))).status).toBe(429);
  });
});

describe("request log", () => {
  it("logs method, path, status and duration, and no IP, headers or query", async () => {
    const { app, lines } = setup();
    await app.request("/health?email=someone%40example.com&token=secret", {
      headers: { "X-Forwarded-For": "203.0.113.7", Cookie: "session=abc" },
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({ method: "GET", path: "/health", status: 200, ms: expect.any(Number) });
    const text = JSON.stringify(lines);
    for (const secret of ["203.0.113.7", "example.com", "secret", "session"]) {
      expect(text).not.toContain(secret);
    }
  });
});
