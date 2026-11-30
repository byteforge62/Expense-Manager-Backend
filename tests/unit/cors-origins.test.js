const resolveAllowedOrigins = require("../../src/config/corsOrigins");

/**
 * The allowlist decides which browser origins may call the API with
 * credentials. These tests pin two properties that are easy to regress:
 * loopback is a development convenience and never auto-allowed in production,
 * and only `CORS_ORIGINS` — never `CLIENT_URL` — is split into a list.
 *
 * Expectations are spelled out rather than read from the module, so deleting a
 * dev origin from the source cannot keep the test green.
 */

const DEV_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://localhost:5174",
];

const env = (overrides = {}) => ({
  NODE_ENV: "development",
  CLIENT_URL: "",
  CORS_ORIGINS: "",
  ...overrides,
});

describe("CORS allowlist", () => {
  test.each(["development", "test"])(
    "allows the loopback development ports in %s",
    (nodeEnv) => {
      expect(resolveAllowedOrigins(env({ NODE_ENV: nodeEnv }))).toEqual(
        DEV_ORIGINS,
      );
    },
  );

  test("reads CLIENT_URL and the comma-separated CORS_ORIGINS list", () => {
    const origins = resolveAllowedOrigins(
      env({
        CLIENT_URL: "  https://app.example.com/  ",
        CORS_ORIGINS:
          "https://preview-1.example.com, https://preview-2.example.com/",
      }),
    );

    expect(origins).toEqual([
      "https://preview-1.example.com",
      "https://preview-2.example.com",
      "https://app.example.com",
      ...DEV_ORIGINS,
    ]);
  });

  test("rejects loopback in production when no origin is configured", () => {
    expect(resolveAllowedOrigins(env({ NODE_ENV: "production" }))).toEqual([]);
  });

  test("keeps loopback out of the production allowlist", () => {
    const origins = resolveAllowedOrigins(
      env({
        NODE_ENV: "production",
        CLIENT_URL: "https://app.example.com",
        CORS_ORIGINS: "https://preview.example.com",
      }),
    );

    expect(origins).toEqual([
      "https://preview.example.com",
      "https://app.example.com",
    ]);
  });

  test("treats CLIENT_URL as one origin, not a comma-separated list", () => {
    const origins = resolveAllowedOrigins(
      env({ CLIENT_URL: "https://app.example.com,https://evil.example.com" }),
    );

    expect(origins).toEqual([
      "https://app.example.com,https://evil.example.com",
      ...DEV_ORIGINS,
    ]);
  });

  test("de-duplicates an origin listed in both variables", () => {
    const origins = resolveAllowedOrigins(
      env({
        CLIENT_URL: "https://app.example.com",
        CORS_ORIGINS: "https://app.example.com",
      }),
    );

    expect(origins).toEqual(["https://app.example.com", ...DEV_ORIGINS]);
  });

  test("reads process.env by default", () => {
    const original = {
      NODE_ENV: process.env.NODE_ENV,
      CLIENT_URL: process.env.CLIENT_URL,
      CORS_ORIGINS: process.env.CORS_ORIGINS,
    };

    try {
      process.env.NODE_ENV = "production";
      process.env.CLIENT_URL = "https://app.example.com";
      delete process.env.CORS_ORIGINS;

      expect(resolveAllowedOrigins()).toEqual(["https://app.example.com"]);
    } finally {
      Object.entries(original).forEach(([key, value]) => {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      });
    }
  });
});
