/**
 * End-to-end check of the CORS middleware wiring.
 *
 * `tests/unit/cors-origins.test.js` pins the resolver in isolation; this suite
 * proves `app.js` actually hands its result to `cors()`. A resolver that is
 * correct but not wired (or wired with a reflect-any-origin option) would pass
 * the unit tests and fail here.
 *
 * The environment is set before `app.js` is required because the allowlist is
 * resolved once, at require time.
 */

process.env.NODE_ENV = "production";
process.env.CLIENT_URL = "https://app.example.com";
process.env.CORS_ORIGINS = "https://preview.example.com";

const app = require("../app");

const ALLOWED_ORIGINS = [
  "https://app.example.com",
  "https://preview.example.com",
];
const LOOPBACK_ORIGIN = "http://localhost:5173";

const originalEnv = {
  NODE_ENV: process.env.NODE_ENV,
  CLIENT_URL: process.env.CLIENT_URL,
  CORS_ORIGINS: process.env.CORS_ORIGINS,
};

describe("CORS middleware wiring", () => {
  let server;
  let baseUrl;

  beforeAll(async () => {
    server = await new Promise((resolve, reject) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
      listening.once("error", reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });

    Object.entries(originalEnv).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  });

  const healthFrom = (origin) =>
    fetch(`${baseUrl}/health`, { headers: { Origin: origin } });

  test.each(ALLOWED_ORIGINS)("allows the configured origin %s", async (origin) => {
    const res = await healthFrom(origin);

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });

  test("sends no allow-origin header to a loopback origin in production", async () => {
    const res = await healthFrom(LOOPBACK_ORIGIN);

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
