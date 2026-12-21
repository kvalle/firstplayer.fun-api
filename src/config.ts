export type Config = {
  port: number;
  databasePath: string;
  allowedOrigins: string[];
  rateLimitPerMinute: number;
  email: EmailConfig;
  auth: AuthConfig;
};

export type AuthConfig = {
  /** Public URL of the API. Sign-in Links point here. */
  baseUrl: string;
  /** Signs session cookies. At least 32 characters. */
  secret: string;
  /** Session cookie domain, e.g. "firstplayer.fun". Unset means host-only (local). */
  cookieDomain: string | undefined;
};

export type EmailConfig =
  | { provider: "fake" }
  | { provider: "scaleway"; from: string; secretKey: string; projectId: string };

const DEFAULT_ORIGINS = ["https://firstplayer.fun", "https://test.firstplayer.fun"];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: positiveInt(env.PORT, 3000, "PORT"),
    databasePath: env.DATABASE_PATH ?? "./data/api.sqlite",
    allowedOrigins: env.ALLOWED_ORIGINS
      ? env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
      : DEFAULT_ORIGINS,
    rateLimitPerMinute: positiveInt(env.RATE_LIMIT_PER_MINUTE, 120, "RATE_LIMIT_PER_MINUTE"),
    email: emailConfig(env),
    auth: authConfig(env),
  };
}

const DEV_SECRET = "dev-only-secret-not-for-production-use";

function authConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const baseUrl = env.API_BASE_URL || "https://api.firstplayer.fun";
  const secure = baseUrl.startsWith("https://");
  // A real secret is required whenever we run on https, so production can't
  // start with the dev secret by mistake.
  const secret = env.AUTH_SECRET || (secure ? required(env, "AUTH_SECRET") : DEV_SECRET);
  if (secret.length < 32) throw new Error("AUTH_SECRET must be at least 32 characters");
  return {
    baseUrl,
    secret,
    cookieDomain: env.COOKIE_DOMAIN || (secure ? "firstplayer.fun" : undefined),
  };
}

function emailConfig(env: NodeJS.ProcessEnv): EmailConfig {
  const provider = env.EMAIL_PROVIDER || "fake";
  if (provider === "fake") return { provider };
  if (provider === "scaleway") {
    return {
      provider,
      from: required(env, "EMAIL_FROM"),
      secretKey: required(env, "SCALEWAY_SECRET_KEY"),
      projectId: required(env, "SCALEWAY_PROJECT_ID"),
    };
  }
  throw new Error(`EMAIL_PROVIDER must be "fake" or "scaleway", got "${provider}"`);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return n;
}
