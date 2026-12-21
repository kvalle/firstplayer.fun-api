import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const SECRET = "s".repeat(32);
const base = { AUTH_SECRET: SECRET };

describe("loadConfig", () => {
  it("has production defaults", () => {
    expect(loadConfig(base)).toEqual({
      port: 3000,
      databasePath: "./data/api.sqlite",
      allowedOrigins: ["https://firstplayer.fun", "https://test.firstplayer.fun"],
      rateLimitPerMinute: 120,
      email: { provider: "fake" },
      auth: { baseUrl: "https://api.firstplayer.fun", secret: SECRET, cookieDomain: "firstplayer.fun" },
    });
  });

  it("reads a comma-separated origin list", () => {
    const config = loadConfig({ ...base, ALLOWED_ORIGINS: "http://localhost:5173, https://firstplayer.fun" });
    expect(config.allowedOrigins).toEqual(["http://localhost:5173", "https://firstplayer.fun"]);
  });

  it("rejects invalid numbers", () => {
    expect(() => loadConfig({ ...base, PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ ...base, RATE_LIMIT_PER_MINUTE: "0" })).toThrow(/RATE_LIMIT_PER_MINUTE/);
  });

  it("reads the Scaleway email settings", () => {
    const config = loadConfig({
      ...base,
      EMAIL_PROVIDER: "scaleway",
      EMAIL_FROM: "no-reply@firstplayer.fun",
      SCALEWAY_SECRET_KEY: "secret",
      SCALEWAY_PROJECT_ID: "project",
    });
    expect(config.email).toEqual({
      provider: "scaleway",
      from: "no-reply@firstplayer.fun",
      secretKey: "secret",
      projectId: "project",
    });
  });

  it("rejects incomplete or unknown email settings", () => {
    expect(() => loadConfig({ ...base, EMAIL_PROVIDER: "scaleway" })).toThrow(/EMAIL_FROM/);
    expect(() => loadConfig({ ...base, EMAIL_PROVIDER: "smtp" })).toThrow(/EMAIL_PROVIDER/);
  });

  it("requires a real AUTH_SECRET on https", () => {
    expect(() => loadConfig({})).toThrow(/AUTH_SECRET/);
    expect(() => loadConfig({ AUTH_SECRET: "short" })).toThrow(/32/);
  });

  it("uses a dev secret and a host-only cookie on plain http", () => {
    const config = loadConfig({ API_BASE_URL: "http://localhost:3000" });
    expect(config.auth.baseUrl).toBe("http://localhost:3000");
    expect(config.auth.secret.length).toBeGreaterThanOrEqual(32);
    expect(config.auth.cookieDomain).toBeUndefined();
  });
});
