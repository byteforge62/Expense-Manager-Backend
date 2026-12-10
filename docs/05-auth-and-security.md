# Authentication and Security

## 1. Token model

| Token | Payload | TTL | Secret | Storage |
| --- | --- | --- | --- | --- |
| Access | `{ id, role }` | 1 hour | `JWT_SECRET` | Response body + `accessToken` cookie |
| Refresh | `{ id, jti }` | 7 days | `REFRESH_SECRET` | `refreshToken` cookie (httpOnly) |

- The access token is returned in `data.accessToken` **and** set as an httpOnly cookie, so
  both Axios (Bearer header) and browser-native streaming (cookie) work.
- Only a SHA-256 hash of each refresh token is stored in `refreshtokens`; a database leak
  does not yield usable sessions.
- Refresh is **rotating**: `refreshToken()` verifies the JWT, deletes the stored record
  matching the presented token hash, and inserts a new one. Replaying an old refresh token
  fails.
- Logout revokes the presented refresh token and clears both cookies.

## 2. Cookies

`getCookieOptions()` in `UserController`:

```js
{
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
}
```

`accessToken` lasts 1 hour, `refreshToken` 7 days. `SameSite=None; Secure` is required
because the Vercel frontend and Render backend are different sites; in development the
Vite proxy makes everything same-origin, so `lax` is correct there.

## 3. Request authentication

`requireAuth` (`src/middleware/auth.middleware.js`):

1. Reads `Authorization: Bearer …`, falling back to the `accessToken` cookie.
2. Verifies the JWT with `JWT_SECRET`.
3. Rejects realtime stream tokens (`typ === "realtime_stream"` or `aud === "realtime"`).
4. Reloads the user by id, selecting `_id role is_active purchasePreferences`.
5. Rejects missing or inactive users.
6. Sets `req.user = { id, role, purchasePreferences }`.

The reload is why deactivating a user takes effect immediately, before their access token
expires. `requireRole("Admin")` guards admin endpoints; `requireSelfOrAdmin` (in
`user.routes`) guards `/user/:id` reads, updates, password changes and avatar uploads.

Ownership for finance resources is enforced in the services: every query filters by
`userID`/`userId`, and a document belonging to another user is reported as `404` rather
than `403` so ids cannot be probed.

## 4. CSRF

`createCsrfProtection(allowedOrigins)` runs on `/api` before the routers:

- Safe methods (`GET`, `HEAD`, `OPTIONS`) pass.
- If neither auth cookie is present, the request passes (Bearer-only clients are not
  cookie-authenticated, so they are not CSRF-reachable).
- Otherwise `Origin` must be present and in the allowlist, else `403`.

The allowlist comes from `CLIENT_URL` plus `CORS_ORIGINS`; development additionally allows
the local frontend origins.

## 5. Password handling

- Hashing: bcrypt, cost 10 (`signupUser`, `changePassword`, `resetPassword`).
- Signup: `signupSchema` enforces the password policy before hashing.
- Change password: current password required, new password must differ, then every other
  refresh token is deleted (`otherSessionsRevoked` in the response).
- Login failures always answer `Invalid email or password`, whether the account is missing,
  the password is wrong, or the account is deactivated.

## 6. Password reset

1. `POST /user/forgotpassword` looks up an active user. Whether or not one exists, the
   response is identical and the endpoint waits at least
   `PASSWORD_RESET_RESPONSE_FLOOR_MS` (default 250 ms) so timing does not reveal it.
2. A 32-byte random token (base64url) is generated; only its SHA-256 hash is stored, with
   a 30-minute TTL (`PASSWORD_RESET_TOKEN_TTL_MINUTES`).
3. A unique index on `user` plus an upsert guarantees exactly one live link per account;
   a concurrent-insert race retries as an update.
4. The email is sent **after** the token record exists, so a mailed link always resolves.
5. `POST /user/resetpassword` claims the token with a single atomic
   `findOneAndUpdate({ usedAt: null, expiresAt: { $gt: now } })` inside a transaction,
   replaces the password, deletes the reset token and revokes every session.
6. A standalone `mongod` (no transactions) logs
   `password_reset.transactions_unsupported` instead of silently degrading.

In development only (`NODE_ENV=development`, `EMAIL_DEV_RESET_LINK !== "false"`) a mail
failure returns `devResetUrl` so local recovery still works. Production never returns it.

## 7. Rate limits

| Scope | Window | Limit | Env |
| --- | --- | --- | --- |
| `/api` (baseline) | 15 min | 1000 | `API_RATE_LIMIT` |
| `/api/user` (signup etc.) | 15 min | 20 | — |
| `/api/user/login` | 15 min | 10 | — |
| Forgot/reset password | 15 min | 10 | `PASSWORD_RESET_RATE_LIMIT` |
| `/api/ai` | 15 min | 20 | — |
| Market data (per user) | 1 min | 60 | `INVESTMENT_MARKET_RATE_LIMIT` |

`TRUST_PROXY` controls whether `X-Forwarded-For` is honoured (default 1 hop in
production). Trusting it blindly would let a direct client forge a fresh bucket per
request and defeat the login limiter.

## 8. Transport and input hardening

| Control | Where |
| --- | --- |
| Security headers | `helmet()` |
| CORS allowlist + credentials | `cors` with `resolveAllowedOrigins()` |
| Mongo operator injection | `express-mongo-sanitize` strips `$` and `.` |
| Body size | `express.json({ limit: "100kb" })` |
| Schema validation | Zod via `validate({ body, query, params })` |
| Upload size | Multer `LIMIT_FILE_SIZE` 5 MB |
| Upload type | MIME allowlist **and** magic-byte signature check |
| Unknown API paths | JSON 404, no stack or HTML error page |
| Error output | 5xx messages replaced with `Internal server error`; details logged with the request id |
| Secrets in logs | Tokens, reset links, recipients and provider payloads are never logged |

## 9. Object storage

Profile images are written to S3 under `profiles/<uuid>.<ext>` after validating the file
type. Replacing an image deletes the previous object; a failed delete is logged and does
not block the upload. Purchase receipts are stored separately and served only through a
signed, expiring link bound to the owner (`GET /api/purchases/images/:file`).

## 10. Realtime tokens

`POST /api/realtime/token` issues a short-lived token scoped to
`/api/realtime/stream`. `requireAuth` explicitly rejects it, so a leaked stream token
cannot read expenses, change a password or call any other endpoint. SSE connections are
capped by `SSE_MAX_CONNECTIONS` and heartbeated every `SSE_HEARTBEAT_MS`.

## 11. Production checklist

- `JWT_SECRET` and `REFRESH_SECRET`: ≥ 32 random characters, distinct, rotated
  independently of mail and Gemini credentials.
- `CLIENT_URL` must exactly match the deployed frontend origin (it drives reset links,
  CORS and CSRF).
- `TRUST_PROXY=1` behind Render/Vercel; `0` when the API is reached directly.
- Redis and email credentials are optional but should be set for a complete deployment.
- `/api/ops/*` is unauthenticated by design; restrict it at the edge if the API is public.
- Keep `ENABLE_API_DOCS` unset in production unless you intend to publish the schema.
