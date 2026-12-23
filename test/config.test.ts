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
      signInLimits: { perEmailPerHour: 3, perIpPerHour: 10, globalPerHour: 100, globalPerDay: 250 },
      email: { provider: "fake", logLinks: false },
      auth: { baseUrl: "https://api.firstplayer.fun", secret: SECRET },
    });
  });

  it("reads a comma-separated origin list", () => {
    const config = loadConfig({ ...base, ALLOWED_ORIGINS: "http://localhost:5173, https://firstplayer.fun" });
    expect(config.allowedOrigins).toEqual(["http://localhost:5173", "https://firstplayer.fun"]);
  });

  it("reads the Sign-in Link limits", () => {
    const config = loadConfig({
      ...base,
      SIGN_IN_LIMIT_PER_EMAIL_PER_HOUR: "1",
      SIGN_IN_LIMIT_PER_IP_PER_HOUR: "2",
      SIGN_IN_LIMIT_PER_HOUR: "3",
      SIGN_IN_LIMIT_PER_DAY: "4",
    });
    expect(config.signInLimits).toEqual({ perEmailPerHour: 1, perIpPerHour: 2, globalPerHour: 3, globalPerDay: 4 });
    expect(() => loadConfig({ ...base, SIGN_IN_LIMIT_PER_DAY: "0" })).toThrow(/SIGN_IN_LIMIT_PER_DAY/);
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

  it("uses a dev secret on plain http", () => {
    const config = loadConfig({ API_BASE_URL: "http://localhost:3000" });
    expect(config.auth.baseUrl).toBe("http://localhost:3000");
    expect(config.auth.secret.length).toBeGreaterThanOrEqual(32);
  });

  it("has no email allowlist by default (prod)", () => {
    expect(loadConfig(base).emailAllowlist).toBeUndefined();
  });

  it("reads a comma-separated email allowlist, ignoring empty entries", () => {
    const config = loadConfig({ ...base, EMAIL_ALLOWLIST: " a@example.com, ,b@example.com,", EMAIL_ALLOWLIST_REQUIRED: "true" });
    expect(config.emailAllowlist).toEqual(["a@example.com", "b@example.com"]);
  });

  it.each([undefined, "", " , ,"])("refuses to start when the allowlist is required but is %j", (list) => {
    expect(() => loadConfig({ ...base, EMAIL_ALLOWLIST_REQUIRED: "true", EMAIL_ALLOWLIST: list })).toThrow(
      /EMAIL_ALLOWLIST/,
    );
  });

  it("rejects allowlist entries that are not email addresses", () => {
    expect(() => loadConfig({ ...base, EMAIL_ALLOWLIST: "a@example.com,tester.example.com" })).toThrow(
      /EMAIL_ALLOWLIST/,
    );
  });
});
