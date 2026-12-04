# FinTrack — Backend Documentation

The FinTrack API: an Express 4 + MongoDB service for authentication, personal finance
records, budgets, bills, recurring automation, purchases, investments, reporting,
forecasting, financial intelligence, notifications and realtime streams.

This folder documents the backend **only**. The frontend is documented in
[`Expense-Manager-Frontend/docs`](../../Expense-Manager-Frontend/docs/README.md); the
cross-cutting project docs remain in the repository root `docs/` folder.

> `docs/BACKEND_ARCHITECTURE.md` is the earlier single-file overview and is kept for
> history. The files below supersede it.

## Stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 20 (Docker image), CommonJS |
| HTTP | Express 4 |
| Database | MongoDB via Mongoose 8 |
| Validation | Zod 4 (`validate` middleware) |
| Auth | JWT access tokens + rotating refresh tokens in httpOnly cookies |
| Cache | In-process LRU-style cache (L1) + optional Redis (L2) |
| Email | Brevo HTTPS API (primary) or SMTP via Nodemailer |
| AI | Google Gemini through `@google/generative-ai`, with deterministic fallbacks |
| Files | AWS S3 for profile images; local disk for purchase receipts |
| Docs UI | `swagger-jsdoc` + `swagger-ui-express` at `/api-docs` when enabled |
| Tests | Jest 30 + Supertest against a dedicated MongoDB test database |

## Quick start

```bash
cd Expense-Manager-Backend
npm ci
cp .env.example .env      # fill JWT_SECRET, REFRESH_SECRET, MONGO_URI
npm run dev               # http://localhost:3001
```

Health checks:

```bash
curl http://localhost:3001/health   # {"status":"ok"}
curl http://localhost:3001/ready    # database, cache and email transport state
```

The API also seeds a development demo workspace on startup when `NODE_ENV` is not
production and `SEED_DEMO_DATA` is not `false`.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm start` / `npm run dev` | Run the API (dev uses `node --watch`) |
| `npm run start:e2e` | Run with `NODE_ENV=e2e` on port 3002 |
| `npm test` | Jest suites, `--runInBand`, `NODE_ENV=test` |
| `npm run test:coverage` | Coverage run |
| `npm run lint` | ESLint |
| `npm run seed:demo` | Seed the development demo workspace |
| `npm run seed:production-demo` | Guarded production demo account seeder |
| `npm run backfill` | Rebuild derived data (summaries, budgets, intelligence) |
| `npm run indexes:ensure` | Create missing indexes only |
| `npm run store:fetch` | Fetch orders for linked stores |
| `npm run investments:symbols` | Normalise investment symbols |
| `npm run bench` | API benchmark against a test database |

## Documentation index

| File | Covers |
| --- | --- |
| [01-architecture.md](01-architecture.md) | Layers, request lifecycle, startup/shutdown, error and response contracts |
| [02-folder-structure.md](02-folder-structure.md) | Every directory in `src/`, plus `scripts/` and `tests/` |
| [03-api-reference.md](03-api-reference.md) | All mounted routes, auth requirements and payload shapes |
| [04-data-models.md](04-data-models.md) | Collections, fields and indexes |
| [05-auth-and-security.md](05-auth-and-security.md) | Tokens, cookies, CSRF, rate limits, password reset, roles |
| [06-caching-events-and-jobs.md](06-caching-events-and-jobs.md) | Cache layers, invalidation, event bus, outbox, idempotency, scheduler |
| [07-email.md](07-email.md) | Transports, configuration, templates, failure behaviour |
| [08-configuration.md](08-configuration.md) | Complete environment-variable reference |
| [09-testing-and-operations.md](09-testing-and-operations.md) | Test setup, suites, health/readiness, logging, deployment, scripts |

## Conventions at a glance

- **Routes are thin.** They validate, call a controller, and the controller calls a
  service. Only services touch models for business rules.
- **One response shape.** `{ success, message, data }`, with `errors` on validation
  failures and `requestId` on errors.
- **Writes emit events.** Derived data (summaries, budgets, intelligence, caches) is
  rebuilt by handlers rather than inside the write path.
- **Everything derived is rebuildable.** Cache misses and handler failures cost a
  recomputation, never correctness.
- **Background work is optional.** `JOBS_ENABLED=false` serves the API without timers,
  which is what tests do.
