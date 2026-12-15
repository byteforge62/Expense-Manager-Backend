# API Reference

Base URL: `http://localhost:3001` in development, `https://<backend>` in production.
All paths below are absolute. Every response is `{ success, message, data }`; errors add
`errors` and `requestId` (see [01-architecture.md](01-architecture.md#5-response-contracts)).

**Auth legend**

| Mark | Meaning |
| --- | --- |
| — | Public |
| 🔑 | Valid access token required (`Authorization: Bearer …` or the `accessToken` cookie) |
| 🛡 | Admin role required |
| 📝 | Accepts `Idempotency-Key` (8–128 chars of `[A-Za-z0-9._:-]`) |

## System

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/health` | — | Liveness: `{ "status": "ok" }` |
| GET | `/ready` | — | `checks: { database, cache, email }`; 503 while Mongo is down |
| GET | `/api-docs` | — | Swagger UI (non-production, or `ENABLE_API_DOCS=true`) |

## Users and session

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/user` | — | Signup: `{ name, email, password }` |
| POST | `/api/user/login` | — | Login: `{ email, password }` → `{ accessToken, refreshToken, user, welcome }`; sets httpOnly cookies |
| POST | `/api/user/refresh-token` | cookie | Rotate the refresh token, return a new access token |
| POST | `/api/user/logout` | cookie | Revoke the presented refresh token |
| POST | `/api/user/forgotpassword` | — | `{ email }`; always a generic response |
| POST | `/api/user/resetpassword` | — | `{ token, password }` |
| GET | `/api/users` | 🛡 | List all users (no passwords) |
| GET | `/api/user/:id` | 🔑 self/🛡 | Single user |
| PUT | `/api/user/:id` | 🔑 self/🛡 | Update `name`, `email`, `bio` |
| DELETE | `/api/user/:id` | 🛡 | Delete a user and their refresh tokens |
| PUT | `/api/user/:id/password` | 🔑 self/🛡 | `{ currentPassword, newPassword }`; revokes other sessions |
| POST | `/api/user/upload-profile/:id` | 🔑 self/🛡 | Multipart `profilePic` (JPEG/PNG/WebP, ≤ 5 MB, S3) |
| GET | `/api/adminreport` | 🛡 | Platform totals for the admin dashboard |

## Categories

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/categories` | 🛡 | Create `{ name, type }` |
| GET | `/api/categories` | 🔑 | List categories |
| GET | `/api/category/:id` | 🔑 | Single category |
| PUT | `/api/categories/:id` | 🛡 | Update |
| DELETE | `/api/categories/:id` | 🛡 | Delete |

## Expenses

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/expense` | 🔑 📝 | Create `{ amount, categoryID, date?, description? }` |
| GET | `/api/expenses` | 🛡 | Admin list with filters |
| GET | `/api/expenses/me` | 🔑 | The caller's expenses, paginated/filterable |
| GET | `/api/expenses/recent` | 🔑 | Recent expenses for the dashboard |
| GET | `/api/expense/:id` | 🔑 | Single expense (owner-scoped) |
| PUT | `/api/expense/:id` | 🔑 📝 | Update |
| DELETE | `/api/expense/:id` | 🔑 📝 | Delete |

## Income

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/income` | 🔑 📝 | Create `{ amount, source?, date? }` |
| GET | `/api/incomes` | 🛡 | Admin list |
| GET | `/api/incomes/me` | 🔑 | The caller's income |
| GET | `/api/income/:id` | 🔑 | Single income |
| DELETE | `/api/income/:id` | 🔑 📝 | Delete |

## Transactions (unified ledger)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/transaction` | 🔑 📝 | Create a ledger entry |
| GET | `/api/transactions` | 🔑 | Admin list |
| GET | `/api/transactions/me` | 🔑 | The caller's ledger, cursor pagination |
| GET | `/api/transaction/:id` | 🔑 | Single entry |
| DELETE | `/api/transaction/:id` | 🔑 📝 | Delete |

## Budgets

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/budget` | 🔑 📝 | `{ categoryID, amount, start_date, end_date, description? }` |
| GET | `/api/budgets` | 🔑 | All budgets (admin scope by role) |
| GET | `/api/budgets/me` | 🔑 | The caller's budgets |
| GET | `/api/budgets/utilization` | 🔑 | Spend against limit per budget |
| GET | `/api/budget/:id` | 🔑 | Single budget |
| DELETE | `/api/budget/:id` | 🔑 📝 | Delete |

## Bills

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/bill` | 🔑 📝 | `{ name, dueDate, amount }` |
| GET | `/api/bills` | 🛡 | Admin list |
| GET | `/api/bills/me` | 🔑 | The caller's bills |
| GET | `/api/bill/:id` | 🔑 | Single bill |
| PATCH | `/api/bill/:id/settle` | 🔑 📝 | Mark paid; creates the matching expense (`settledExpenseId`) |
| DELETE | `/api/bill/:id` | 🔑 📝 | Delete |

## Recurring schedules

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/recurring` | 🔑 | `{ title, amount, category, type, frequency, nextDate, endDate? }` |
| GET | `/api/recurring/me` | 🔑 | The caller's schedules |
| GET | `/api/recurring/upcoming` | 🔑 | Next occurrences |
| PUT | `/api/recurring/:id` | 🔑 | Update |
| PATCH | `/api/recurring/toggle/:id` | 🔑 | Activate/deactivate |
| DELETE | `/api/recurring/:id` | 🔑 | Delete |

## Reports

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/reports/me` | 🔑 | Generate a report for a period (query: range/format) |

## Summaries

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/summaries/daily` | 🔑 | Per-day income/expense totals |
| GET | `/api/summaries/monthly` | 🔑 | Per-month totals |
| GET | `/api/summaries/category` | 🔑 | Per-category totals |
| POST | `/api/summaries/reconcile` | 🔑 | Rebuild summaries for a range |

## Notifications

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/notifications` | 🔑 | Paged list (`page`, `limit`, `unread`, `category`, `priority`) |
| GET | `/api/notifications/unread-count` | 🔑 | Unread total |
| PATCH | `/api/notifications/read-all` | 🔑 | Mark every notification read |
| PATCH | `/api/notifications/:id/read` | 🔑 | Mark one read |
| DELETE | `/api/notifications/:id` | 🔑 | Delete one |
| GET | `/api/notifications/preferences` | 🔑 | Consent flags and minimum priority |
| PUT | `/api/notifications/preferences` | 🔑 | Update preferences |

## Realtime (SSE)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/realtime/token` | 🔑 | Short-lived stream token |
| GET | `/api/realtime/stream` | token | Server-sent events for notifications and data changes |

Stream tokens carry `typ: "realtime_stream"` / `aud: "realtime"` and are rejected by
`requireAuth`, so they cannot be used as ordinary API credentials.

## AI

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/ai/ask` | 🔑 | `{ question }` → assistant answer |
| GET | `/api/ai/insights` | 🔑 | Stored insights |
| GET | `/api/ai/expense-insights` | 🔑 | Spending observations |
| GET | `/api/ai/budget-plan` | 🔑 | Suggested budget |
| GET | `/api/ai/spending-risk` | 🔑 | Risk assessment |
| GET | `/api/ai/financial-forecast` | 🔑 | Projection narrative |
| GET | `/api/ai/saving-opportunities` | 🔑 | Savings candidates |
| GET | `/api/ai/financial-health` | 🔑 | Health score |

Rate limit: 20 requests / 15 min per IP on `/api/ai`.

## Financial intelligence

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/financial-intelligence/overview` | 🔑 | Health score, metrics, anomalies, behaviour, recommendations (`?refresh=true` allowed by schema) |

## Financial forecast

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/financial-forecast` | 🔑 | Projection from the body's horizon/assumptions |

## Purchases

Mounted at `/api/purchases`, authenticated at router level.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/me` | 🔑 | List purchases (filters, pagination) |
| GET | `/summary` | 🔑 | Spend analytics |
| GET | `/:id` | 🔑 | Single purchase with line items |
| POST | `/` | 🔑 📝 | Create |
| PUT | `/:id` | 🔑 📝 | Update |
| DELETE | `/:id` | 🔑 📝 | Delete |
| POST | `/upload-image` | 🔑 | Multipart receipt image (≤ 5 MB) |
| GET | `/images/:file` | signed link | Serve a receipt image |
| GET | `/preferences` | 🔑 | Purchase preferences |
| PUT | `/preferences` | 🔑 | `{ linkedStoresOnly }` |

## Store connections

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/store-connections` | 🔑 | Linked accounts |
| POST | `/api/store-connections` | 🔑 | Link a store |
| DELETE | `/api/store-connections/:id` | 🔑 | Unlink |
| POST | `/api/store-connections/:id/import` | 🔑 | Import orders into purchases |
| POST | `/api/store-connections/:id/fetch` | 🔑 | Fetch new orders now |

## Purchase intelligence (watchlist)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/purchase-intelligence` | 🔑 | Tracked products |
| POST | `/api/purchase-intelligence` | 🔑 | Add a product |
| POST | `/api/purchase-intelligence/resolve-url` | 🔑 | Extract product metadata from a URL |
| GET | `/api/purchase-intelligence/:id` | 🔑 | Single product with price history |
| PATCH | `/api/purchase-intelligence/:id` | 🔑 | Update target price/status |
| DELETE | `/api/purchase-intelligence/:id` | 🔑 | Remove |
| POST | `/api/purchase-intelligence/:id/analyze` | 🔑 | Affordability analysis |

## Investments

Mounted at `/api/investments`, `requireAuth` at router level.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/` | 🔑 | Portfolio with valuation |
| GET | `/market/overview` | 🔑 | Indices (cached ~1 min) |
| GET | `/market/search?q=` | 🔑 rate-limited | Asset search |
| GET | `/market/quote?kind=&symbol=` | 🔑 rate-limited | Quote (502 when upstream is unavailable) |
| POST | `/plan` | 🔑 | Goal planner |
| POST | `/` | 🔑 📝 | Create holding |
| PUT | `/:id` | 🔑 📝 | Update holding |
| DELETE | `/:id` | 🔑 📝 | Delete holding |
| GET | `/:id/transactions` | 🔑 | Holding ledger |
| POST | `/:id/transactions` | 🔑 📝 | Add ledger entry |
| DELETE | `/:id/transactions/:transactionId` | 🔑 📝 | Remove ledger entry |

Market endpoints share one budget per user (`INVESTMENT_MARKET_RATE_LIMIT`, default 60/min).

## Operations

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/ops/runtime` | — | Instance id, database state, scheduler, outbox, realtime, cache stats |
| GET | `/api/ops/jobs` | — | Recent job runs |
| GET | `/api/ops/pings` | — | Recent `GET /health` pings (`limit` ≤ 200, in memory) |
| GET | `/api/ops/events` | — | Failed outbox events |

These are intentionally unauthenticated for probes; they expose operational metadata, not
user data. Restrict them at the network layer if the API is public.

## Demo

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/demo/seed` | 🔑 | Seed sample data into the caller's workspace (disabled in production) |

## Logs

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/logs` | 🛡 | System log with filters |

## Cross-cutting headers

| Header | Direction | Meaning |
| --- | --- | --- |
| `Authorization: Bearer <jwt>` | request | Access token (alternative to the cookie) |
| `Idempotency-Key` | request | Replay protection on financial writes |
| `Idempotency-Replayed: true` | response | Body served from the stored result |
| `X-Request-Id` | response | Correlation id, also in error bodies |
| `Set-Cookie: accessToken`, `refreshToken` | response | httpOnly session cookies |
| `Origin` | request | Required on cookie-authenticated mutations |

## Status codes used

`200` ok · `201` created · `400` validation/malformed · `401` unauthenticated ·
`403` wrong role or untrusted origin · `404` missing or not owned · `409` duplicate or
key in progress · `413` body/upload too large · `422` idempotency key reused with a
different payload · `429` rate limited · `500` internal · `502` upstream (market data,
email provider) · `503` dependency unavailable.
