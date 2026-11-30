/**
 * Origins allowed to call the API with credentials.
 *
 * `CLIENT_URL` is the canonical frontend origin (it also builds password-reset
 * links), so a deployment only needs to set that one variable. It is a single
 * absolute URL — `validateEnv` parses it as one — and is never split on commas.
 * `CORS_ORIGINS` adds further origins — a Vercel preview deploy, a custom
 * domain — as a comma-separated list. No environment's domain is hardcoded in
 * source.
 *
 * Loopback origins are a development convenience only. In production the
 * allowlist is exactly what `CLIENT_URL` and `CORS_ORIGINS` name, so a
 * production API never answers a browser on localhost.
 */

const DEFAULT_DEV_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://localhost:5174",
];

const normalizeOrigin = (value) =>
  String(value || "")
    .trim()
    .replace(/\/+$/, "");

const resolveAllowedOrigins = (env = process.env) => {
  // Only `CORS_ORIGINS` is a list; `CLIENT_URL` is one origin on purpose so a
  // stray comma there can never corrupt password-reset links.
  const configured = [
    ...(env.CORS_ORIGINS || "").split(","),
    env.CLIENT_URL || "",
  ]
    .map(normalizeOrigin)
    .filter(Boolean);

  const devOrigins = env.NODE_ENV === "production" ? [] : DEFAULT_DEV_ORIGINS;

  return [...new Set([...configured, ...devOrigins])];
};

module.exports = resolveAllowedOrigins;
