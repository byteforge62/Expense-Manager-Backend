# Backend Folder Structure

```
Expense-Manager-Backend/
├── app.js                     Express app: middleware, routers, 404, error handler
├── server.js                  Process entry: env, Mongo, indexes, cache, jobs, listen
├── docs/                      This documentation
├── scripts/                   Operational and one-off CLI scripts
├── tests/                     Jest + Supertest suites and test setup
├── benchmarks/                Committed benchmark output (latest.json)
├── uploads/                   Local purchase receipt images (gitignored)
├── Dockerfile                 node:20, npm install, npm start, port 3001
├── jest.config.js             node environment + tests/setup.js
├── eslint.config.mjs          Flat ESLint config
└── package.json               Scripts and dependencies
```

## `src/`

### Entry-adjacent

| Path | Responsibility |
| --- | --- |
| `config/validateEnv.js` | Fails fast on missing secrets, weak secrets, bad `CLIENT_URL` |
| `config/corsOrigins.js` | Builds the CORS/CSRF allowlist from `CLIENT_URL` + `CORS_ORIGINS` |
| `config/s3.js` | Shared S3 client for profile images |

### HTTP layer

| Path | Responsibility |
| --- | --- |
| `routes/` | One router per classic resource, mounted in `app.js` |
| `controllers/` | Request/response handling; calls services |
| `middleware/` | `auth` (JWT + roles), `csrf`, `validate` (Zod), `idempotency`, `upload` (Multer + signature check), `error`, `request-context` |
| `validations/` | Zod schemas: `user`, `financial`, `common` (id param), `query` (list filters) |
| `utils/` | `response.js` (`sendSuccess`, `sendError`, `asyncHandler`), `list-query.js` |

### Domain

| Path | Responsibility |
| --- | --- |
| `services/` | Business logic for users, categories, expenses, income, transactions, budgets, bills, recurring, reports, AI, demo data, welcome notification |
| `models/` | Mongoose schemas for the classic resources and platform state |
| `modules/<name>/` | Self-contained domain: routes + service + validation + models (+ engines, caches) |
| `errors/AppError.js` | `AppError` and typed subclasses (`NotFoundError`, `ConflictError`, `UnauthorizedError`, `ValidationError`) |

### Modules

| Module | Contents |
| --- | --- |
| `automation/` | Job bodies: recurring processor, bill reminders, budget monitor, intelligence refresh, retention, analytics handlers |
| `bank-accounts/` | Saved import accounts (last 4 digits only), routes, validation, model |
| `bank-statements/` | CSV/PDF parser services and bank profiles, encrypted password vault, two-step parse/confirm, imported rows list/filters/account assignment |
| `mail-import/` | Read-only Gmail OAuth, attachment download/parse, imported marks, daily statement mail sweep + notification |
| `split-groups/` | Groups, invite codes, shared expenses, settlements, debt-simplification engine, models |
| `financial-forecasting/` | `domain/` (engine, calendar, constants), `services/`, `financial-forecast.cache.js`, routes, validation |
| `financial-intelligence/` | `engines/` (metrics, health, anomaly, behavioural, recommendation), `rules/`, `repositories/`, `services/`, cache, routes, validation, `README.md` |
| `investments/` | Portfolio service, market data, ledger, models, routes, validation |
| `notifications/` | Notification service, routes, event handlers |
| `purchase-intelligence/` | Product watchlist, affordability engine, URL resolver, model, routes |
| `purchases/` | Purchase service, image service, cache, model, routes, validation |
| `realtime/` | SSE stream service and token route |
| `store-connections/` | Store catalogue, connection service, fetch service, model, routes |
| `summaries/` | Daily/monthly/category summaries, cache, reconciliation job body, routes |

### Infrastructure

| Path | Responsibility |
| --- | --- |
| `infrastructure/bootstrap.js` | Composition root for background work; runtime status |
| `infrastructure/cache.js` | L1 memory + optional Redis L2, TTLs, prefix invalidation, stats |
| `infrastructure/memory-cache.js` | Bounded in-process TTL cache |
| `infrastructure/logger.js` | Structured JSON logger with request scope |
| `infrastructure/audit.service.js` | Audit records for sensitive actions |
| `infrastructure/email/` | Mailer, welcome template, logo asset |
| `infrastructure/events/` | Event bus, event names, handler registration, outbox dispatcher, processed-event dedupe |
| `infrastructure/jobs/` | Job definitions, runner with locks, scheduler |
| `infrastructure/work-queue.js` | Bounded concurrency helper for batch work |
| `infrastructure/health-pings.js` | In-memory ring of recent `GET /health` pings for `/api/ops/pings` |

### API documentation

`src/docs/swagger.js` builds the OpenAPI document; `src/docs/paths/*.js` are loaded by a
glob, and `src/docs/schemas/*.js` supply component schemas. Served at `/api-docs` when
enabled.

## `scripts/`

| Script | Purpose |
| --- | --- |
| `seed-demo-data.js` | Create the two development demo accounts and sample ledger |
| `seed-production-demo.js` | Guarded single-demo-account production seeder (`ALLOW_PRODUCTION_DEMO_SEED=true`) |
| `backfill-derived-data.js` | Rebuild summaries, budget utilisation, intelligence; `--indexes-only` variant |
| `fetch-store-orders.js` | Pull orders for linked store accounts |
| `normalize-investment-symbols.js` | Normalise stored investment symbols |
| `benchmark-api.js` | Throughput/latency benchmark against a test database |
| `keep-warm.sh` | Ping `/health` every 5 minutes for the keep-warm workflow (can also be run by hand with `BACKEND_URL=...`)

`.github/workflows/keep-warm.yml` runs `keep-warm.sh` on a schedule, every 10 minutes as a
backup, and on workflow changes. Each run loops for up to 5h50m, prints every ping, and queues
the next run through `workflow_dispatch` before it exits so the free backend stays awake.
A newer run cancels the old one. Override the target with the repository variable
`BACKEND_URL`.

## `tests/`

Jest suites plus `setup.js`, which:

- loads `.env.e2e`;
- requires `MONGO_URI_E2E`, `JWT_SECRET`, `REFRESH_SECRET`;
- refuses to run unless the database name matches `test|e2e|ci`;
- clears documents (keeping indexes) before and after the suite.

## Naming notes

- Classic resources follow one convention: `controllers/<name>.controller.js`,
  `routes/<name>.routes.js`, `services/<name>.service.js`, `models/<Name>Model.js`.
- `models/*Model.js` files each export one Mongoose model.
- Module folders follow `*.routes.js`, `*.service.js`, `*.validation.js`, `*.cache.js`.
