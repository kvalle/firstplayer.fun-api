import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

describe("loadConfig", () => {
  it("has production defaults", () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      databasePath: "./data/api.sqlite",
      allowedOrigins: ["https://firstplayer.fun", "https://test.firstplayer.fun"],
      rateLimitPerMinute: 120,
      email: { provider: "fake" },
    });
  });

  it("reads a comma-separated origin list", () => {
    const config = loadConfig({ ALLOWED_ORIGINS: "http://localhost:5173, https://firstplayer.fun" });
    expect(config.allowedOrigins).toEqual(["http://localhost:5173", "https://firstplayer.fun"]);
  });

  it("rejects invalid numbers", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ RATE_LIMIT_PER_MINUTE: "0" })).toThrow(/RATE_LIMIT_PER_MINUTE/);
  });

  it("reads the Scaleway email settings", () => {
    const config = loadConfig({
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
    expect(() => loadConfig({ EMAIL_PROVIDER: "scaleway" })).toThrow(/EMAIL_FROM/);
    expect(() => loadConfig({ EMAIL_PROVIDER: "smtp" })).toThrow(/EMAIL_PROVIDER/);
  });
});
