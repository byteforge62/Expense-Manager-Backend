# Testing and Operations

## 1. Test stack

| Piece | Configuration |
| --- | --- |
| Runner | Jest 30, `testEnvironment: "node"` |
| HTTP assertions | Supertest against the exported `app` (no real `listen`) |
| Setup | `tests/setup.js`, loaded with `setupFilesAfterEach` |
| Execution | `--runInBand` (one worker; suites share one database) |
| Env | `NODE_ENV=test` via `cross-env` |

`tests/setup.js` is strict on purpose:

1. Loads `.env.e2e`.
2. Requires `MONGO_URI_E2E`, `JWT_SECRET`, `REFRESH_SECRET` — a missing CI secret becomes
   one explicit failure, not a cascade of 401s.
3. Refuses to run unless the connected database name matches `test|e2e|ci`.
4. Deletes documents (keeping collections and indexes) before and after the run.
5. Builds indexes before any test inserts, so uniqueness tests cannot race index creation.

## 2. Commands

```bash
npm test                                   # all suites
npm run test:coverage                      # with coverage
npx jest tests/expense.create.test.js      # one file
npx jest -t "rejects a negative amount"    # one test
```

Redis is disabled under `NODE_ENV=test`, so cache tests exercise the in-memory layer
without a server. `JOBS_ENABLED` is false under test, so no timers start.

## 3. Suites

| Group | Files |
| --- | --- |
| Auth and session | `auth.flow`, `refresh-token`, `auth.rate-limit`, `password-change`, `password-reset.request`, `password-reset.issuance`, `password-reset.consume`, `password-reset.rollback`, `password-reset.sessions`, `password-reset.rate-limit` |
| Authorization | `ownership.authorization`, `user.authorization`, `expense.auth`, `purchase-intelligence.auth`, `realtime-token` |
| Expenses | `expense.create`, `expense.update`, `expense.delete` |
| Platform | `health`, `api-platform`, `app-cors-wiring`, `csrf.middleware` |
| Finance modules | `financial-intelligence`, `investment.api`, `investment.market-rate-limit`, `purchase.records`, `purchase-image-access`, `store-connections`, `report` |
| Report engine | `tests/unit/report.engine` style probes (analysis + PDF); `tests/report.test.js` covers the API surface |
| AI | `ai.service`, `ai.validation` (unit-level behaviour and schema checks) |
| Validation | `category.validation` |
| Unit (`tests/unit/`) | `memory-cache`, `cors-origins`, `auth-cookie-options`, `events-and-idempotency`, `pagination-and-list-query`, `dashboard-overview-invalidation`, `summaries-and-notifications`, `automation-signals`, recurring engine (`recurring-engine.service`, `recurring-engine-enddate`), financial intelligence (`financial-intelligence.engine`, `-cache`, `-route`, `-repository`, `financial-data.service`, `recommendation-rule.engine`), forecasting (`financial-forecast.engine`), investments (`investment.ledger`, `investment.ledger.service`, `investment-portfolio.service`, `investment-plan.service`, `investment.validation`, `market-data.service`), purchase intelligence (`purchase-intelligence.service`, `product-url.service`, `purchase.validation`, `affordability.engine`) |
| Integration (`tests/integration/`) | `financial-forecast.auth`, `financial-forecast.data-integrity`, `recurring-index.integration`, `bank-accounts`, `bank-statement.api`, `bank-statement.imports`, `mail-import.api`, `mail-import.connection`, `mail-import.confirm-mark`, `mail-sweep`, `split-groups.api` |
| Import/split units | `bank-statement-banks`, `bank-statement-parser`, `bank-statement-vault`, `gmail-oauth`, `mail-sweep-job`, `debt-simplifier` |

32 top-level suites, plus the unit and integration subfolders. The full suite needs a MongoDB test database; for pure probes without Mongo, call `report.engine.js` functions (`analyzeReportData`, `writePdfReport`) directly.

## 4. CI

`.github/workflows/ci.yml`:

- Node 22, `npm ci`.
- Starts MongoDB as a single-node replica set (`rs0`), which the reset flow needs for
  transactions.
- Maps repository secrets: `MONGO_URI_TEST` → `MONGO_URI_E2E`, plus `JWT_SECRET` and
  `REFRESH_SECRET`.
- Runs `npm run test:coverage` and keeps `test-output.log`.
- Runs ESLint.

`.github/workflows/keep-warm.yml` keeps a free Render instance awake. GitHub starts
scheduled workflows late (often only two or three times a day, with gaps of up to ~17
hours), so a schedule alone cannot keep the service up. Each run stays alive for 5h50m
and pings `/health` every 5 minutes; before it exits it queues the next run through
`workflow_dispatch` (using the workflow's `GITHUB_TOKEN` with `actions: write`), so the
pings continue without a long gap. The schedule stays as a backup, a newer run cancels
the old loop, and a failed ping does not end the loop. The loop is
`scripts/keep-warm.sh`; every ping goes to the job log and the run summary. Run it by
hand with `BACKEND_URL=https://your-backend bash scripts/keep-warm.sh`.

## 5. Health and readiness

| Endpoint | Use |
| --- | --- |
| `GET /health` | Liveness only: `{ "status": "ok" }`. Never touches Mongo. `/api/health` returns the same body behind the frontend proxy. |
| `GET /ready` | Readiness: `{ status, checks: { database, cache, email }, requestId }`; `503` while Mongo is down |
| `GET /api/ops/runtime` | Instance id, database state, scheduler jobs, outbox stats, realtime stats, cache stats |
| `GET /api/ops/jobs` | Recent job runs and errors |
| `GET /api/ops/pings` | Recent `GET /health` pings (in memory, newest first, `limit` ≤ 200); shown in the admin "Health pings" page |
| `GET /api/ops/events` | Failed outbox events with attempts |

Use `/health` for liveness probes and `/ready` for load-balancer readiness. `/api/ops/*`
is unauthenticated operational metadata; restrict it at the network layer on a public
deployment.

## 6. Logging

`src/infrastructure/logger.js` writes structured records:

```json
{ "level": "info", "event": "server.listening", "port": 3001, "time": "…" }
```

- Every request has `req.id`, also returned as `X-Request-Id` and inside error bodies.
- `request-context.middleware.js` attaches a request-scoped logger (`req.log`).
- `SLOW_REQUEST_MS` (default 500) marks slow requests.
- 5xx errors log the stack server-side; the client receives `Internal server error`.
- Tokens, reset links, recipients and provider payloads are never logged.

`LOG_LEVEL` controls verbosity.

## 7. Deployment

### Render (current production shape)

| Setting | Value |
| --- | --- |
| Build | `npm ci` |
| Start | `npm start` |
| Health check | `/health` |
| Env | `NODE_ENV=production`, `MONGO_URI`, `JWT_SECRET`, `REFRESH_SECRET`, `CLIENT_URL`, email keys, optional `REDIS_URL`, `TRUST_PROXY=1` |

Free instances block outbound SMTP ports 25/465/587 — configure `BREVO_API_KEY` so mail
uses HTTPS ([07-email.md](07-email.md)).

### Docker

`Dockerfile`: `node:20` → `npm install` → `npm start`, exposing `3001`. Provide the
environment at run time; `.env` is not baked into the image.

### Startup sequence

Mongo connection → index creation → cache init → development demo seed → background
infrastructure → listen. A failed Mongo connection exits the process; Redis, email,
Gemini and S3 never block startup.

### Shutdown

SIGTERM/SIGINT stops the outbox and scheduler, closes SSE clients and the cache, closes
the server and the Mongo connection, then exits. A 15 s timer forces exit if a close
hangs. This is why a redeploy does not leave half-finished recurring work.

## 8. Operational scripts

| Script | When to use |
| --- | --- |
| `npm run seed:demo` | Local/demo workspace |
| `npm run seed:production-demo` | Creating the demo account in production. Requires `ALLOW_PRODUCTION_DEMO_SEED=true`, refuses to touch existing records, idempotent on rerun, supports `DEMO_SEED_DRY_RUN=true` |
| `npm run backfill` | Rebuild summaries, budget utilisation and intelligence after a deploy or data fix |
| `npm run indexes:ensure` | Create missing indexes without a full backfill |
| `npm run store:fetch` | Import orders for linked stores |
| `npm run investments:symbols` | Normalise stored symbols after a catalogue change |
| `npm run bench` | Measure API latency/throughput against a test database |

The production seeder writes credentials to `.demo-credentials/` (gitignored) and is never
invoked automatically at startup.

## 9. Routine maintenance

| Cadence | Task |
| --- | --- |
| Every deploy | Watch `/ready` and the first minute of logs for `database.connection_failed`, `cache.redis_unavailable` |
| Daily | Confirm `summaries.reconcile` and retention jobs ran (`/api/ops/jobs`) |
| Weekly | Review `/api/ops/events` for failed outbox events |
| Monthly | Check Mongo indexes match models (`npm run indexes:ensure`), review cache hit stats |
| After a schema change | Run `npm run backfill`, then verify one user's dashboard against the raw records |

## 10. Troubleshooting

| Symptom | Likely cause | Action |
| --- | --- | --- |
| `Missing required environment variables` at boot | `.env` incomplete | Fill `MONGO_URI`, `JWT_SECRET`, `REFRESH_SECRET`, `CLIENT_URL` |
| `CLIENT_URL must be set in production` | Production without a frontend origin | Set it to the exact frontend URL |
| Login works, refresh loops | Cookie blocked (cross-site, not `Secure`) | Ensure `NODE_ENV=production`, HTTPS, and a first-party `/api` proxy |
| `403 Request origin not allowed` | Mutation from an origin not in the allowlist | Add it to `CORS_ORIGINS` or fix the proxy header |
| `429` on login | Login limiter | Wait 15 min or raise `API_RATE_LIMIT`-style budgets deliberately |
| Reset mail never arrives | SMTP blocked or sender unverified | Set `BREVO_API_KEY` and a verified `MAIL_FROM`; check `/ready` → `checks.email` |
| `password_reset.transactions_unsupported` | Standalone `mongod` | Use a replica set or Atlas |
| `/ready` 503 | Mongo disconnected | Check `MONGO_URI`, network rules, Atlas IP allowlist |
| Derived numbers stale | Backfill not run after a change | `npm run backfill` |
| Duplicate records | Client did not send `Idempotency-Key` | Update the client; inspect `idempotencykeys` |
