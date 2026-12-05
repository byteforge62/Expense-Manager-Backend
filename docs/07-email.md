# Email

`src/infrastructure/email/mailer.js` sends two transactional messages:

| Message | Trigger | Notes |
| --- | --- | --- |
| Welcome | Account creation | Branded HTML + plain text, logo attached inline |
| Password reset | `POST /user/forgotpassword` | Branded HTML + plain text, inline logo, 30 min single-use link |

Everything else in the product is an **in-app** notification. The only outbound mail is
these two, and both respect the account email consent flags.

## 1. Transports

Two transports, one interface:

| Mode | When | How |
| --- | --- | --- |
| `api` | `BREVO_API_KEY` is set | `POST https://api.brevo.com/v3/smtp/email` over HTTPS (port 443) with the `api-key` header |
| `smtp` | No API key, but `BREVO_USER` + a key/password are set | Nodemailer → `SMTP_HOST`:`SMTP_PORT` (default `smtp-relay.brevo.com:587`) |
| `disabled` | Neither is configured | `send*` throws `EMAIL_NOT_CONFIGURED` (503) |

The HTTPS API is preferred because most managed hosts block outbound SMTP. Render's
**free** web services block ports 25, 465 and 587; a connection there times out before
Brevo sees the message, which looks like bad credentials but is a network block. Port 443
is never blocked. Paid instances allow 465/587, but the API path remains the simplest.

## 2. Configuration

| Variable | Used by | Meaning |
| --- | --- | --- |
| `BREVO_API_KEY` | api | Brevo **API key** (SMTP & API → API keys). Not the SMTP key. |
| `MAIL_FROM` | both | Verified sender: `FinTrack <no-reply@domain>` or a bare address |
| `BREVO_USER` | smtp + sender fallback | SMTP login; also the default sender when `MAIL_FROM` is unset |
| `BREVO_SMTP_KEY` | smtp | Dedicated SMTP key (preferred over `BREVO_PASS`) |
| `BREVO_PASS` | smtp | Legacy SMTP password |
| `SMTP_HOST` / `SMTP_PORT` | smtp | Defaults `smtp-relay.brevo.com` / `587` |
| `BREVO_SENDER_EMAIL` | both | Last-resort sender address |
| `EMAIL_TIMEOUT_MS` | api | Request timeout, default 10 000 ms |

A Brevo API key will connect over SMTP but fail authentication — that is a common
misconfiguration. Use the SMTP key for SMTP, the API key for the HTTPS API.

`GET /ready` reports `checks.email` as `api`, `smtp`, `disabled` or `misconfigured`
(API key present but no sender address). It never returns a credential or an address.

## 3. Behaviour on failure

- **Signup never fails because of email.** The welcome note is queued with `setImmediate`
  after the account exists; failures log `email.welcome_failed` with `userID`,
  `errorName` and `errorCode` only.
- **Reset requests always answer generically.** The token is written first, then the mail
  is attempted. A failure logs `password_reset.email_failed` and, in development only,
  returns a one-time `devResetUrl`.
- **Production does not wait for delivery.** The response is sent as soon as the token is
  stored, and the send continues in the background. A slow or blocked provider therefore
  cannot hold the request open until the host gateway answers 503/504.
- **Every delivery has a hard deadline.** `EMAIL_TIMEOUT_MS` bounds the HTTPS request and
  is also passed to Nodemailer as `connectionTimeout` / `greetingTimeout` /
  `socketTimeout`; a hung transport rejects with `EMAIL_TIMEOUT` instead of waiting ~2
  minutes.
- **Startup logs the active transport.** `email.transport_selected` shows `api`, `smtp`,
  `disabled` or `misconfigured`, and a production deployment running on SMTP logs
  `email.smtp_in_production` with the blocked-port hint.
- Error codes surfaced in logs:

| Code | Cause |
| --- | --- |
| `EMAIL_NOT_CONFIGURED` | No transport or no sender |
| `EMAIL_TIMEOUT` | HTTPS request exceeded `EMAIL_TIMEOUT_MS` |
| `EMAIL_UNREACHABLE` | DNS/TLS/connection failure |
| `BREVO_API_401` / `_400` / `_4xx` | Provider rejected the sender, key or payload |
| Nodemailer codes (`EENVELOPE`, `EAUTH`, …) | SMTP rejection |

Recipients, links and tokens are never logged.

## 4. Templates

`templates/welcome.template.js`:

- table-based layout and inline CSS (email-client safe);
- single raster logo attached inline — `cid:fintrack-mark.png`, which matches the
  attachment name so Brevo's HTTP API renders it and Nodemailer uses the same CID;
- plain-text alternative for clients that request one;
- escaped first name, dashboard/settings/login links built from `CLIENT_URL`;
- no remote images, so nothing is blocked by default.

The reset email lives in `templates/reset-password.template.js` and contains the absolute
link `${getClientBaseUrl()}/reset-password/<token>`.

## 5. Adding a message

1. Build the content (template module for anything longer than a paragraph).
2. Call `deliver({ to, toName, subject, text, html, attachments })` — never instantiate a
   transport directly.
3. Keep the log line free of recipient, link and token.
4. Gate it on the user's notification preferences if it is not strictly transactional.
5. Add the failure mode to the table above.

## 6. Deliverability notes

- `MAIL_FROM` must be a **verified sender** in Brevo, otherwise the provider rejects the
  message (`BREVO_API_400`) even though authentication succeeded.
- Configure SPF and DKIM for the sending domain; without them Gmail and Outlook often file
  transactional mail as spam.
- Test from the deployed environment, not only locally: the failure mode that matters
  (blocked SMTP ports) only exists on the host.
