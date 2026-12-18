# Data Models

MongoDB collections registered through Mongoose. Every schema uses `{ timestamps: true }`
unless stated otherwise, so `createdAt` / `updatedAt` exist everywhere.

Indexes are created at startup with `createIndexes()` (additive; never drops).

## Core

### `users` — `UserModel.js`

| Field | Type | Notes |
| --- | --- | --- |
| `name` | String | required |
| `email` | String | required, **unique** |
| `password` | String | bcrypt hash, never selected in responses |
| `age` | Number | optional |
| `role` | String | `"Admin"` \| `"User"`, default `User` |
| `is_active` | Boolean | default `true`; inactive users cannot log in |
| `profilePic` | String | S3 URL |
| `bio` | String | optional |
| `notificationPreferences` | Object | `inApp`, `budgetAlerts`, `billReminders`, `recurringActivity`, `anomalies`, `recommendations`, `email`, `accountEmails` (all Boolean, default `true`), `minimumPriority` (`low`/`medium`/`high`/`critical`, default `low`) |
| `purchasePreferences.linkedStoresOnly` | Boolean | default `false`; hides manual purchases from analytics and lists when true |

### `categories` — `CategoryModel.js`

`name` (String), `type` (String, e.g. Income/Expense).

### `expenses` — `ExpenseModel.js`

`userID` → users, `categoryID` → categories, `amount`, `date`, `description`,
`recurringId` → recurring, `recurringOccurrenceDate`.

Unique partial index on `(userID, recurringId, recurringOccurrenceDate)` so a recurring
schedule can generate each occurrence at most once.

### `income` — `IncomeModel.js`

`userID`, `amount`, `source`, `date`, `recurringId` (`select: false`),
`recurringOccurrenceDate` (`select: false`).

Indexes: `(userID, recurringId, recurringOccurrenceDate)` unique partial,
`(userID, date)`, `(userID, date, _id)` as `income_user_date_cursor`,
`(updatedAt, userID)` as `income_updated_recent`.

### `transaction` — `TransactionModel.js`

`userID`, `type` (`Income`/`Expense`), `amount`, `date`, `description`.

Indexes: `(userID, date)`, `(userID, type)`, `(userID, date, _id)` as
`transaction_user_date_cursor`, `(userID, type, date)` as `transaction_user_type_date`.

### `budgets` — `BudgetModel.js`

`userID`, `categoryID`, `amount`, `description` (≤ 500 chars), `start_date`, `end_date`.

Indexes: `(userID, categoryID)`, `(userID, start_date)`, `(end_date)` as
`budget_end_date` (the monitor scans open periods).

### `bills` — `BillModel.js`

`userID`, `name`, `dueDate`, `amount` (min 0), `status` (`pending`/`paid`),
`settledExpenseId` → expenses, `settledAt`.

Indexes: `(userID, dueDate)`, `(userID, status, dueDate)` as `bill_user_status_due`,
`(status, dueDate)` as `bill_status_due` (cross-user reminder scan),
`(userID, status)`, and a unique partial index on `settledExpenseId` so one expense can
settle at most one bill.

### `recurring` — `RecurringModel.js`

`title`, `amount`, `category`, `type` (`INCOME`/`EXPENSE`/`UNCLASSIFIED`), `frequency`
(`daily`/`weekly`/`monthly`/`yearly`), `nextDate`, `recurrenceAnchorDay` (1–31),
`recurrenceAnchorMonth` (0–11), `userId`, `isActive`, `endDate`.

Indexes: `(userId, nextDate)`, `(userId, isActive)`, `(type, isActive, nextDate)`.

## Session and security

### `refreshtokens`

`user` → users, `tokenHash` (SHA-256 of the JWT), `expiresAt`. Only the hash is stored;
refresh rotates by deleting the presented record and inserting a new one.

### `passwordresettokens`

`user` → users, `tokenHash`, `expiresAt`, `usedAt`. A unique index on `user` guarantees
at most one live reset link per account.

### `idempotencykeys`

`userID`, `key`, `method`, `path`, `requestHash`, `status` (`in_progress`/`completed`),
`statusCode`, `responseBody`, `expiresAt` (`IDEMPOTENCY_TTL_MS`, default 24 h).
Unique on `(userID, key)`.

## Derived and cached state

### `financialsummaries`

`userID`, `periodType`, `periodStart`, `totalIncome`, `totalExpense`, `net`,
`incomeCount`, `expenseCount`, `version`, `rebuiltAt`; plus a per-category breakdown
(`categoryID`, `amount`, `count`). Unique on `(userID, periodType, periodStart)`.

### `budgetutilizations`

`userID`, `budgetID`, `categoryID`, `periodStart`, `periodEnd`, `limit`, `spent`,
`utilization`, `highestThresholdReached`, `computedAt`. Drives budget alerts; prevents
re-alerting below a threshold already crossed.

### `allinsights`

`userID`, `type`, `content` — the AI insight history shown on the dashboard.

### `financialintelligencestates`

`userID`, `generatedAt`, `periodStart`, `periodEnd`, `healthScore`, `confidenceLevel`,
`recommendations`, `rules`, `anomalyCount`; plus a dirty-state document
(`userID`, `dirtyAt`, `pendingEvents`, `lastEvaluatedAt`) used by the refresh job.

### `notifications`

`userID`, `type`, `category`, `priority`, `title`, `message`, `data`, `dedupeKey`,
`readAt`, `expiresAt`. Indexes include a unique partial index on `(userID, dedupeKey)`
and TTL-style cleanup by `expiresAt` via the retention job.

## Operations

### `outboxevents`

`eventId`, `name`, `payload`, `status`, `attempts`, `lastError`, `availableAt`,
`lockedUntil`, `processedAt`, `dedupeKey` (unique partial).

### `processedevents`

`eventId`, `consumer`, `userID`, `processedAt` — per-consumer dedupe so a redelivered
event does not run twice.

### `jobruns`

`name`, `trigger`, `status`, `idempotencyKey`, `attempts`, `startedAt`, `finishedAt`,
`durationMs`, `error`, `meta`. Partial unique index on the calendar idempotency key.

### `joblocks`

`name`, `owner`, `acquiredAt`, `expiresAt` — one running instance per job across
processes.

### `systemlogs`

Audit/system entries written by `infrastructure/audit.service.js` and surfaced at
`GET /api/logs`.

## Modules

### `purchases`

`userID`, `name`, `description`, `category`, `merchant`, `sourceWebsite`, `productUrl`,
`imageUrl`, `unitPrice`, `quantity`, `totalAmount`, `currency`, `purchaseDate`, `orderId`,
`paymentMethod`, `warrantyUntil`, `notes`, `status`, `linkedExpenseId`, `origin`
(manual/store), `storeConnectionId`. Unique partial indexes protect store-import dedupe.

### `storeconnections`

`userID`, `provider`, `accountLabel`, `status`, `lastError`, `lastSyncedAt`,
`lastImportCount`, `lastFetchedAt`, `lastFetchCount`, `totalImported`.

### `purchaseproducts` (watchlist)

`userID`, `name`, `category`, `brand`, `model`, `productUrl`, `imageUrl`, `status`,
`currentPrice`, `targetPrice`, `currency`, `listings`, `priceHistory`, `purchasePrice`,
`purchaseDate`, `paymentMethod`, `notes`, `lastAnalysis` (`availableCash`, `purchasePrice`,
`result`, `analyzedAt`).

### `investments`

`userID`, `kind`, `symbol`, `name`, `exchange`, `units`, `avgCost`, `investedAt`, `notes`.

### `investmenttransactions`

`userID`, `investmentID`, `type`, `units`, `price`, `tradedAt`, `notes` — the ledger that
recomputes `avgCost` and `units`.

## Import, split groups and platform state

### `bankaccounts`

`userID`, `bankName` (≤ 80), `last4` (4 digits, never the full number), `label` (≤ 60).
Unique index `(userID, bankName, last4)`.

### `bankstatementtransactions`

`userID`, `importHash`, `bankName`, `type` (`DEBIT`/`CREDIT`), `amount`, `isoDate`,
`description`, `ref`, `merchantOrPayee`, `paymentMode`, `categoryName`, `bankAccountID`,
`expenseID`, `incomeID`, `sourceFileName`. Unique partial `(userID, importHash)` blocks
duplicate imports; list indexes `(userID, isoDate)` and
`(userID, bankAccountID, isoDate)`.

### `statementvaults`

`userID`, `bankName`, `passwordHint`, `encryptedPassword`, `iv`, `authTag` (AES-256-GCM,
secret fields `select: false` and stripped from JSON). Unique `(userID, bankName)`.

### `mailconnections`

`userID`, `provider` (`gmail`), `email`, `scopes`, `encryptedRefreshToken`, `iv`, `authTag`,
`connectedAt`, `lastFetchedAt`. Unique `(userID, provider)`; secret fields `select: false`.

### `mailimports`

`userID`, `provider`, `messageId`, `attachmentId`, `fileName`, `importedAt`. Unique
`(userID, provider, messageId, attachmentId)`. Only marks imported attachments; no mail body
is stored.

### `splitgroups`

`name`, `description`, `currency` (`INR`), `createdBy`, `members[]` (`userId`, `name`,
`email`, `netBalance`), `inviteCode` (unique), `isArchived`.

### `splitexpenses`

`groupId`, `title`, `category`, `totalAmount`, `paidBy`, `splitType`
(`EQUAL`/`EXACT`/`PERCENTAGE`), `splits[]` (`userId`, `owedAmount`, `percentage`), `date`,
`notes`, `createdBy`, `personalExpenseId`.

### `settlements`

`groupId`, `fromUserId`, `toUserId`, `amount`, `paymentMode` (`UPI`/`Cash`/`Bank Transfer`),
`settledAt`, `recordedBy`.

## Relationships

```mermaid
erDiagram
  users ||--o{ expenses : owns
  users ||--o{ income : owns
  users ||--o{ budgets : owns
  users ||--o{ bills : owns
  users ||--o{ recurring : owns
  users ||--o{ purchases : owns
  users ||--o{ investments : owns
  users ||--o{ notifications : receives
  categories ||--o{ expenses : classifies
  categories ||--o{ budgets : targets
  budgets ||--o{ budgetutilizations : measured_by
  recurring ||--o{ expenses : generates
  recurring ||--o{ income : generates
  bills ||--o{ expenses : settles_into
  investments ||--o{ investmenttransactions : ledger
  storeconnections ||--o{ purchases : imports
```

## Conventions

- Every user-owned document carries `userID`; queries must filter on it.
- Recurring-generated records carry a unique `(schedule, occurrence date)` pair so a job
  restart cannot duplicate them.
- Money is stored as `Number` in the user's currency; no currency conversion is applied
  server-side.
