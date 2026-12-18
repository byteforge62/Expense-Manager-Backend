# Configuration Reference

Loaded with `dotenv` from `.env`. `NODE_ENV=e2e` additionally loads `.env.e2e` with
override. `validateEnv()` runs before anything else and refuses to start when a required
value is missing, a secret is shorter than 32 characters, or `CLIENT_URL` cannot be used
to build absolute links.

## Required

| Variable | Default | Meaning |
| --- | --- | --- |
| `JWT_SECRET` | — | Access-token signing secret, ≥ 32 chars |
| `REFRESH_SECRET` | — | Refresh-token signing secret, ≥ 32 chars, distinct from `JWT_SECRET` |
| `MONGO_URI` | — | Production/development database (`NODE_ENV` other than test/e2e) |
| `MONGO_URI_TEST` | — | Database used when `NODE_ENV=test` |
| `MONGO_URI_E2E` | — | Database used when `NODE_ENV=e2e` (also read by tests and scripts) |
| `CLIENT_URL` | `http://localhost:5173` outside production | Frontend origin for reset links, CORS and CSRF. Required in production |

## Server and platform

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3001` (`3002` in e2e) | HTTP port |
| `NODE_ENV` | `development` | `production` enables secure cross-site cookies, disables demo seeding and API docs |
| `TRUST_PROXY` | `1` in production, else `0` | Reverse-proxy hops honoured for `X-Forwarded-For` |
| `API_PUBLIC_URL` | — | Public base URL shown in Swagger |
| `ENABLE_API_DOCS` | unset | `true` serves `/api-docs` in production |
| `LOG_LEVEL` | `info` | Logger threshold |
| `SLOW_REQUEST_MS` | `500` | Slow-request warning threshold |
| `API_RATE_LIMIT` | `1000` | Requests per 15 min for the baseline limiter |
| `MONGO_SERVER_SELECTION_MS` | `10000` | Mongo driver timeout |
| `CORS_ORIGINS` | empty | Extra allowed browser origins, comma-separated |

## Client and CORS

`CLIENT_URL` is the primary frontend origin. `CORS_ORIGINS` adds previews, custom
domains or a second frontend. In development the local Vite origins are allowed
automatically; in production the allowlist is exactly `CLIENT_URL` plus `CORS_ORIGINS`,
and the same set is used for the CSRF origin check.

## Email

| Variable | Default | Meaning |
| --- | --- | --- |
| `BREVO_API_KEY` | unset | Brevo HTTP API key — selects the HTTPS transport |
| `MAIL_FROM` | `BREVO_USER` | Verified sender, `Name <addr>` or bare address |
| `BREVO_USER` | unset | SMTP login / sender fallback |
| `BREVO_SMTP_KEY` | unset | SMTP key (preferred over `BREVO_PASS`) |
| `BREVO_PASS` | unset | Legacy SMTP password |
| `BREVO_SENDER_EMAIL` | unset | Last-resort sender address |
| `SMTP_HOST` | `smtp-relay.brevo.com` | SMTP relay |
| `SMTP_PORT` | `587` | SMTP port |
| `EMAIL_TIMEOUT_MS` | `10000` | Outbound request timeout |
| `PASSWORD_RESET_TOKEN_TTL_MINUTES` | `30` | Reset link lifetime |
| `PASSWORD_RESET_RATE_LIMIT` | `10` | Reset requests per 15 min per IP |
| `PASSWORD_RESET_RESPONSE_FLOOR_MS` | `250` | Minimum response time (anti-enumeration) |
| `EMAIL_DEV_RESET_LINK` | `true` | Development only: return the reset link when mail fails |

Details in [07-email.md](07-email.md).

## Cache

| Variable | Default | Meaning |
| --- | --- | --- |
| `REDIS_URL` | unset | Enables the Redis L2 cache |
| `REDIS_KEY_PREFIX` | `fintrack:cache:` | Namespace for every key |
| `REDIS_CACHE_DISABLED` | `false` | Force L1-only even when `REDIS_URL` is set |
| `CACHE_DEFAULT_TTL_MS` | `30000` | Default TTL |
| `AI_CACHE_TTL_MS` | `300000` | AI analyses |
| `REPORT_CACHE_TTL_MS` | `60000` | Report datasets |
| `SUMMARIES_CACHE_TTL_MS` | `30000` | Summary aggregates |
| `FORECAST_CACHE_TTL_MS` | `60000` | Forecast projections |
| `PURCHASE_SUMMARY_CACHE_TTL_MS` | `30000` | Purchase analytics |
| `FI_CACHE_TTL_MS` | `30000` | Intelligence overview |

Redis is never required: an absent or unreachable server leaves L1 active and `/ready`
reports `cache: "degraded"`.

## Background work

| Variable | Default | Meaning |
| --- | --- | --- |
| `JOBS_ENABLED` | `true` outside tests | Master switch for the scheduler |
| `JOB_<NAME>_ENABLED` | `true` | Disable one job, e.g. `JOB_BILLS_REMINDERS_ENABLED=false` |
| `JOB_TIMEOUT_MS` | `60000` | Default job timeout |
| `JOB_HISTORY_RETENTION_DAYS` | `30` | `jobruns` retention |
| `EVENT_HANDLER_TIMEOUT_MS` | `10000` | Per-handler budget |
| `EVENT_MAX_ATTEMPTS` | `5` | Outbox delivery attempts |
| `OUTBOX_INTERVAL_MS` | `5000` | Dispatcher poll interval |
| `OUTBOX_LEASE_MS` | `30000` | Lock duration per event |
| `OUTBOX_CONCURRENCY` | `5` | Parallel event processing |
| `OUTBOX_RETENTION_DAYS` | `7` | Processed-event retention |
| `BILL_REMINDER_DAYS` | `3` | Reminder look-ahead |
| `BUDGET_ALERT_THRESHOLDS` | `50,75,90,100` | Utilisation thresholds that notify |
| `NOTIFICATION_RETENTION_DAYS` | `90` | Notification retention |
| `SUMMARY_RECONCILE_LOOKBACK_DAYS` | `2` | Rebuild window |
| `SUMMARY_RECONCILE_MAX_USERS` | `200` | Users per reconciliation pass |
| `INTELLIGENCE_REFRESH_BATCH` | `10` | Users per intelligence refresh |
| `IDEMPOTENCY_TTL_MS` | `86400000` | Idempotency-key lifetime |
| `SSE_HEARTBEAT_MS` | `25000` | SSE keep-alive |
| `SSE_MAX_CONNECTIONS` | `5` | SSE connections per user |

## Limits and formatting

| Variable | Default | Meaning |
| --- | --- | --- |
| `LEGACY_LIST_MAX` | `2000` | Cap for legacy list endpoints |
| `REPORT_DETAIL_LIMIT` | `1000` | Rows analysed for the report (the PDF prints the latest 50)
| `STATEMENT_VAULT_SECRET` | unset | AES-256-GCM key for saved statement passwords; falls back to a key derived from `JWT_SECRET`
| `STATEMENT_PARSE_RATE_LIMIT` | `30` | Statement uploads per user per 15 min
| `STATEMENT_CONFIRM_RATE_LIMIT` | `60` | Statement confirmations per user per 15 min
| `PURCHASE_IMAGE_URL_TTL_SECONDS` | unset | Signed receipt-link lifetime |
| `INVESTMENT_MARKET_RATE_LIMIT` | `60` | Market requests per user per minute |
| `STORE_FETCH_WAIT_SECONDS` | unset | Store fetch timeout |
| `STORE_FETCH_RATE_LIMIT` | unset | Store fetch budget |

## Optional integrations

| Variable | Meaning |
| --- | --- |
| `GEMINI_API_KEY` | Google Gemini key for AI endpoints; without it they degrade to deterministic answers
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URL` | Gmail statement import OAuth client; without them the Gmail card reports it is not set up
| `BACKEND_URL` | Repository variable (not backend `.env`) used by the keep-warm workflow to pick the URL to ping
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_BUCKET_NAME` | S3 for profile images; uploads return 503 when missing |

## Development and scripts

| Variable | Meaning |
| --- | --- |
| `SEED_DEMO_DATA` | `false` skips demo workspace seeding at startup |
| `ALLOW_PRODUCTION_DEMO_SEED` | Required guard for `npm run seed:production-demo` |
| `DEMO_ACCOUNT_EMAIL`, `DEMO_CREDENTIALS_DIR`, `DEMO_SEED_DRY_RUN`, `DEMO_VERIFY_LOGIN_URL`, `REGENERATE_DEMO_PASSWORD` | Production seeder controls |
| `BENCH_DB_NAME` | Database name used by the benchmark script |
| `FINTRACK_API`, `FINTRACK_EMAIL`, `FINTRACK_PASSWORD` | Credentials for `npm run store:fetch` |
| `CHROME_PATH`, `FINTRACK_CHROME_PROFILE` | Optional browser automation for store fetches |

Script-only variables are intentionally absent from `.env.example`; they are documented
here and in each script's header.

## Environment matrix

| Value | Development | Test | e2e | Production |
| --- | --- | --- | --- | --- |
| Database variable | `MONGO_URI` | `MONGO_URI_TEST` | `MONGO_URI_E2E` | `MONGO_URI` |
| Demo seeding | yes | no | no | no |
| Jobs | on | off | off | on |
| API docs | on | on | on | off unless enabled |
| Cookies | `lax`, not secure | n/a | n/a | `none`, secure |
| Redis | if configured | disabled | if configured | if configured |
