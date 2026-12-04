// Origins allowed to call the API with credentials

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
