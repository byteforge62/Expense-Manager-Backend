# Caching, Events and Jobs

## 1. Cache

`src/infrastructure/cache.js` is a two-level cache with a single API.

| Level | Store | Scope | Behaviour |
| --- | --- | --- | --- |
| L1 | `memory-cache.js` | One process | Synchronous, bounded, TTL per entry |
| L2 | Redis (optional) | All instances | JSON values, `PX` TTL, namespaced keys |

Enabled L2 requires `REDIS_URL`, `NODE_ENV !== "test"` and `REDIS_CACHE_DISABLED !== "true"`.

### API

| Function | Behaviour |
| --- | --- |
| `getOrSet(key, ttl, loader)` | L1 → Redis → loader; concurrent callers share one load; failures are never cached |
| `get` / `set` / `del` | L1 immediate, Redis in the background |
| `delByPrefix(prefix)` | Removes L1 matches and Redis keys by `SCAN` |
| `safeInvalidate(prefix)` | Never throws; a failed invalidation costs one stale read |
| `clear()` | Drops the whole namespace |
| `init()` / `close()` | Connect before serving; quit on shutdown |
| `getStats()` | L1 stats plus `redis: { enabled, configured, ready, keyPrefix }` |

### Rules

- Every entry has a TTL.
- Keys are namespaced with `REDIS_KEY_PREFIX` (default `fintrack:cache:`).
- User-scoped keys embed the user id, so one account can never read another's entry.
- Only **derived, rebuildable** data is cached. Authoritative lists (expenses, income,
  transactions) are read from MongoDB.
- Redis failure is invisible to callers: commands fail fast (`disableOfflineQueue`) and
  the L1 value answers. A 60 s cooldown prevents a reconnect storm.

### What is cached

| Area | TTL variable | Default |
| --- | --- | --- |
| AI analyses | `AI_CACHE_TTL_MS` | 5 min |
| Report datasets | `REPORT_CACHE_TTL_MS` | 1 min |
| Daily/monthly/category summaries | `SUMMARIES_CACHE_TTL_MS` | 30 s |
| Forecast projections | `FORECAST_CACHE_TTL_MS` | 1 min |
| Purchase analytics | `PURCHASE_SUMMARY_CACHE_TTL_MS` | 30 s |
| Financial-intelligence overview | `FI_CACHE_TTL_MS` | 30 s |
| Notification preferences | fixed 60 s | — |
| Market quotes | in-module, ~1 min | — |

## 2. Event bus and outbox

Events are facts about completed work, defined in
`src/infrastructure/events/event-names.js`:

```
expense.created / expense.updated / expense.deleted
income.created / income.deleted
budget.threshold_reached / budget.period_ended
bill.due_soon / bill.overdue / bill.settled
recurring_transaction.processed / recurring_transaction.failed
financial_summary.updated
financial_intelligence.generated
notification.created
```

Producers call `events.emit(name, payload, { source })`. Delivery is **at-least-once**:
the event is persisted to `outboxevents` and the dispatcher delivers it to registered
consumers, retrying with backoff up to `EVENT_MAX_ATTEMPTS`. `processedevents` records
`(eventId, consumer)` so a redelivery does not run a consumer twice.

`registerHandlers()` (called once from `bootstrap.js`) registers:

| Consumer | Responsibility |
| --- | --- |
| `summary.handlers` | Rebuild financial summaries on financial writes |
| `notification.handlers` | Create in-app notifications for budget/bill/recurring events |
| `analytics.handlers` | Derived analytics updates |
| `financial-intelligence.cache` | Invalidate the intelligence overview |
| `financial-forecast.cache` | Invalidate forecast projections |
| `ai.cache` | Invalidate AI analyses |
| `report.cache` | Invalidate report datasets |
| `realtime.service` | Push events to connected SSE clients |

Outbox tuning: `OUTBOX_INTERVAL_MS` (5 s), `OUTBOX_LEASE_MS` (30 s),
`OUTBOX_CONCURRENCY` (5), `OUTBOX_RETENTION_DAYS` (7), `EVENT_HANDLER_TIMEOUT_MS` (10 s).

Handlers must be idempotent; the bus guarantees retries, not exactly-once delivery.

## 3. Write idempotency

`middleware/idempotency.middleware.js` protects financial mutations.

- Opt-in: only requests with `Idempotency-Key` are affected.
- Key format `[A-Za-z0-9._:-]{8,128}`.
- The request hash covers method, path and body. Reusing a key with a different body is
  `422`.
- A completed key replays the stored status and body with `Idempotency-Replayed: true`.
- A key currently in progress is `409`.
- A `5xx` response deletes the key so the client can retry; a client disconnect also
  releases it.
- The completion record is written **before** the response is flushed, so an immediate
  retry cannot observe `in_progress` after a success.
- Keys expire after `IDEMPOTENCY_TTL_MS` (24 h).

Applied to: expenses, income, transactions, budgets, bills, purchases, investments.

## 4. Scheduled jobs

`bootstrap.js` builds the catalogue from `jobs/job-definitions.js` and starts a scheduler
unless `JOBS_ENABLED=false` (default off in tests). Each run takes a distributed lock in
`joblocks`, records a `jobruns` document, and is retried on failure.

| Job | Interval | Initial delay | Timeout | Purpose |
| --- | --- | --- | --- | --- |
| `recurring.process` | 10 min | 20 s | 120 s | Generate due recurring income/expenses |
| `bills.reminders` | 1 h | 45 s | 120 s | Notify for bills due within `BILL_REMINDER_DAYS` and overdue bills |
| `budgets.monitor` | 15 min | 60 s | 120 s | Recompute utilisation, emit threshold alerts once per level |
| `intelligence.refresh` | 15 min | 90 s | 180 s | Rebuild dirty financial-intelligence state |
| `summaries.reconcile` | 6 h | — | 300 s | Rebuild summaries for the lookback window |
| `mail.statements.daily` | 24 h | 2 min | 300 s | Read each linked Gmail mailbox and notify once per new statement mail |
| `notifications.retention` | 6 h | — | 60 s | Purge expired/old notifications |
| `operations.retention` | 6 h | — | 60 s | Purge old job runs, outbox and processed events |

Calendar jobs use a UTC-date idempotency key (`summaries.reconcile:2026-12-04`), so a
restart or a second instance cannot run them twice for the same day.

Disable one job with `JOB_<NAME>_ENABLED=false`, e.g.
`JOB_BILLS_REMINDERS_ENABLED=false`. Disable everything with `JOBS_ENABLED=false`.

### Recurring engine guarantees

- Each generated record stores `recurringId` + `recurringOccurrenceDate`, protected by a
  unique partial index, so retries cannot duplicate an occurrence.
- Monthly schedules keep an anchor day; months without that day use the last valid day.
- A schedule whose next occurrence passes `endDate` is deactivated instead of generating
  forever.

## 5. Realtime

`modules/realtime/realtime.service.js` owns SSE clients.

- `POST /api/realtime/token` issues a short-lived, stream-scoped token.
- `GET /api/realtime/stream` opens the stream; the token is not accepted as an API
  credential.
- Heartbeat every `SSE_HEARTBEAT_MS` (25 s); at most `SSE_MAX_CONNECTIONS` (5) per user.
- `notification.created` and other registered events are forwarded to the owning user.
- `closeAll()` runs during shutdown so connections end cleanly.

## 6. Operating the pipeline

| Symptom | Where to look |
| --- | --- |
| Stale derived numbers | `GET /api/ops/runtime` → cache and scheduler stats; trigger `POST /api/summaries/reconcile` or `npm run backfill` |
| Alerts missing | `GET /api/ops/jobs` for the last run; check `budgetutilizations.highestThresholdReached` |
| Duplicate financial record | Confirm the client sent `Idempotency-Key`; check `idempotencykeys` |
| Failed events | `GET /api/ops/events` lists outbox failures with attempts and last error |
| Redis down | `/ready` reports `cache: "degraded"`; the API keeps serving from L1 |
