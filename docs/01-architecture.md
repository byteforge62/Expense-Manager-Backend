# Backend Architecture

## 1. Layering

```
app.js                 Express composition (middleware, routes, 404, error handler)
server.js              Process lifecycle (env, Mongo, indexes, cache, jobs, listen)
src/routes/            URL → middleware → controller
src/Controllers/       HTTP concerns: read req, call service, send response
src/services/          Business rules for the core finance domains
src/models/            Mongoose schemas and indexes
src/modules/<domain>/  Self-contained domains with their own routes/services/engines
src/middleware/        auth, validation, CSRF, idempotency, upload, errors
src/infrastructure/    cache, logger, events, jobs, email, audit, bootstrap
src/config/            env validation, CORS allowlist, S3 client
src/validations/       Zod schemas
src/utiles/            response helpers, list-query parsing
```

Two styles coexist deliberately:

- **Classic vertical slice** (`routes` → `Controllers` → `services` → `models`) for the
  original finance resources: users, categories, expenses, income, transactions,
  budgets, bills, recurring, reports, logs.
- **Domain modules** (`src/modules/<name>/`) for features added later: purchases,
  store connections, purchase intelligence, investments, forecasting, financial
  intelligence, notifications, summaries, realtime, automation. Each owns its routes,
  service, validation, models and caches.

## 2. Application composition (`app.js`)

Order matters; this is the actual chain:

1. `dotenv.config()` so every later import sees the environment.
2. `helmet()`, CORS with the resolved allowlist, `OPTIONS *` preflight.
3. `requestContext` — assigns `req.id` and a request-scoped logger.
4. `express.json({ limit: "100kb" })`, `cookieParser()`.
5. CSRF origin check for `/api` mutations that carry auth cookies.
6. `mongoSanitize()` — strips `$`/`.` operators from user input.
7. Route-specific rate limiters (`/api/ai`, `/api/user`, login, password reset).
8. Global API limiter (`API_RATE_LIMIT`, default 1000 per 15 min).
9. `/health` (liveness) and `/ready` (database + cache + email transport).
10. `/api-docs` when `NODE_ENV !== "production"` or `ENABLE_API_DOCS=true`.
11. Feature routers.
12. `/api` catch-all → JSON 404.
13. Central error handler.

`/ready` reports `checks: { database, cache, email }` and answers `503` while Mongo is
down. Redis being unavailable shows `cache: "degraded"` but still returns `200`.

## 3. Process lifecycle (`server.js`)

```
dotenv → (e2e: .env.e2e) → validateEnv()
      → mongoose.connect(MONGO_URI | MONGO_URI_TEST | MONGO_URI_E2E)
      → createIndexes() for every registered model (additive, never drops)
      → cache.init()                      (Redis optional, never fatal)
      → seedDemoWorkspaceOnStartup()      (development only, non-blocking on failure)
      → startInfrastructure()             (event handlers, outbox, scheduler)
      → app.listen(PORT)
```

`PORT` defaults to 3001 (3002 in `e2e`). `MONGO_SERVER_SELECTION_MS` defaults to 10 s.

Shutdown (SIGTERM/SIGINT/uncaught exception) runs once:

1. `stopInfrastructure()` — stop the outbox, stop the scheduler, close SSE clients,
   close the cache.
2. Close the HTTP server, then the Mongo connection.
3. A 15 s force-exit timer guards a hung close.

`unhandledRejection` is logged without exiting; `uncaughtException` logs and shuts down.

## 4. Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant E as Express
  participant V as validate()
  participant A as requireAuth
  participant I as idempotency()
  participant S as Service
  participant D as MongoDB

  C->>E: HTTP request
  E->>E: helmet, cors, request id, json, csrf
  E->>V: Zod parse (body/query/params)
  V-->>E: 400 with field errors
  E->>A: verify JWT, reload user
  A-->>E: 401 when invalid/inactive
  E->>I: replay check (mutations with a key)
  I->>S: controller call
  S->>D: query / write
  S-->>E: result
  E-->>C: { success, message, data }
```

## 5. Response contracts

Success (`src/utiles/response.js`):

```json
{ "success": true, "message": "…", "data": { }, "meta": { } }
```

`meta` is optional and additive (pagination, cursors, totals).

Errors (`src/middleware/error.middleware.js`):

```json
{ "success": false, "message": "…", "errors": [{ "field": "amount", "message": "Required" }], "requestId": "…" }
```

Translations applied centrally:

| Cause | Status | Message |
| --- | --- | --- |
| `ZodError` | 400 | `Validation failed` + per-field `errors` |
| Mongoose `CastError` | 400 | `Invalid value for <path>` |
| Mongoose `ValidationError` | 400 | `Validation failed` |
| `MulterError` (size) | 413 | `Uploaded file exceeds the 5 MB limit` |
| Wrong image type | 400 | `Only JPEG, PNG, and WebP images are allowed` |
| Duplicate key (`11000`) | 409 | `A record with the same value already exists` |
| JWT error | 401 | `Invalid or expired token` |
| Malformed JSON | 400 | `Malformed JSON body` |
| Body over 100 kb | 413 | `Request body too large` |
| `AppError` | as set | as set |
| Anything else | 500 | `Internal server error` (details logged with `requestId`) |

Internal details (stacks, Mongo messages, provider responses) never reach the client.

## 6. Cross-cutting infrastructure

| Concern | Entry point |
| --- | --- |
| Cache (L1/L2) | `src/infrastructure/cache.js` |
| Event bus + handlers | `src/infrastructure/events/` |
| Outbox dispatcher | `src/infrastructure/events/outbox-dispatcher.js` |
| Job scheduler + locks | `src/infrastructure/jobs/` |
| Email | `src/infrastructure/email/mailer.js` |
| Audit trail | `src/infrastructure/audit.service.js` |
| Logger | `src/infrastructure/logger.js` (structured, request-scoped) |
| Composition root | `src/infrastructure/bootstrap.js` |

Details in [06-caching-events-and-jobs.md](06-caching-events-and-jobs.md).

## 7. Design rules

1. Routes never touch models; services do.
2. Every user-scoped query filters by `req.user.id` or `userID`; ownership checks live in
   the service, not the controller.
3. Financial writes go through `idempotency()` so a retried request cannot duplicate a
   record.
4. Derived reads (summaries, analytics, intelligence, forecasts) are cached with a TTL and
   invalidated by events; never cache authoritative lists.
5. Optional dependencies (Redis, SMTP/HTTPS email, Gemini, S3) degrade to a working
   fallback instead of failing the request.
