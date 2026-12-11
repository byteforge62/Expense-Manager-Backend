const { MailImportError } = require("../mailImport.errors");

// Gmail read-only access over plain HTTPS.
//
// No Google SDK is added: every call is a fetch to a documented endpoint, so
// the module stays small and every network call can be replaced in a test.
// Only `gmail.readonly` is requested, plus the mailbox profile so the UI can
// show which account is linked.

const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

const MAX_MESSAGES = 10;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const readConfig = () => {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const redirectUri = String(process.env.GOOGLE_OAUTH_REDIRECT_URL || "").trim();

  return { clientId, clientSecret, redirectUri };
};

/** True when the deployment holds Google OAuth credentials. */
const isConfigured = () => {
  const { clientId, clientSecret, redirectUri } = readConfig();

  return Boolean(clientId && clientSecret && redirectUri);
};

const requireConfig = () => {
  const config = readConfig();

  if (!config.clientId || !config.clientSecret || !config.redirectUri) {
    throw new MailImportError(
      "Gmail sign-in is not set up on this server yet.",
      {
        statusCode: 503,
        code: "GMAIL_NOT_CONFIGURED",
        missing: [
          !config.clientId && "GOOGLE_CLIENT_ID",
          !config.clientSecret && "GOOGLE_CLIENT_SECRET",
          !config.redirectUri && "GOOGLE_OAUTH_REDIRECT_URL",
        ].filter(Boolean),
      },
    );
  }

  return config;
};

/** The consent screen URL. `state` carries the signed user id back to us. */
const buildAuthUrl = (state) => {
  const { clientId, redirectUri } = requireConfig();

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_READONLY_SCOPE,
    access_type: "offline",
    // `consent` makes Google return a refresh token on every reconnect.
    prompt: "consent",
    include_granted_scopes: "true",
    state: String(state || ""),
  });

  return `${AUTH_ENDPOINT}?${params.toString()}`;
};

const postToken = async (params, fetchImpl) => {
  const response = await fetchImpl(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const reason = String(payload?.error || "").slice(0, 40);
    const reconnect = reason === "invalid_grant";

    throw new MailImportError(
      reconnect
        ? "Google no longer allows access to this mailbox. Connect Gmail again."
        : "Google sign-in failed. Try to connect Gmail again.",
      {
        statusCode: reconnect ? 409 : 502,
        code: reconnect ? "GMAIL_RECONNECT_REQUIRED" : "GMAIL_AUTH_FAILED",
        reason,
      },
    );
  }

  return payload;
};

/** Swaps the one-time code for tokens. A refresh token is required. */
const exchangeCode = async (code, fetchImpl = globalThis.fetch) => {
  const { clientId, clientSecret, redirectUri } = requireConfig();

  const payload = await postToken(
    {
      code: String(code || ""),
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    },
    fetchImpl,
  );

  if (!payload.refresh_token) {
    throw new MailImportError(
      "Google did not return a long-lived token. Remove FinTrack from your Google account and connect again.",
      { statusCode: 409, code: "GMAIL_RECONNECT_REQUIRED" },
    );
  }

  return {
    refreshToken: payload.refresh_token,
    accessToken: payload.access_token,
    scope: String(payload.scope || ""),
  };
};

/** A fresh access token; it is never stored. */
const refreshAccessToken = async (refreshToken, fetchImpl = globalThis.fetch) => {
  const { clientId, clientSecret } = requireConfig();

  const payload = await postToken(
    {
      refresh_token: String(refreshToken || ""),
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    },
    fetchImpl,
  );

  if (!payload.access_token) {
    throw new MailImportError("Google did not return an access token.", {
      statusCode: 502,
      code: "GMAIL_AUTH_FAILED",
    });
  }

  return payload.access_token;
};

/**
 * Removes FinTrack from the mailbox at Google. Revoking the refresh token drops
 * the whole grant, so no copy of the token can read mail again. An
 * `invalid_token` answer means the grant is already gone, which is the result
 * the caller wants.
 */
const revokeToken = async (refreshToken, fetchImpl = globalThis.fetch) => {
  const token = String(refreshToken || "").trim();

  if (!token) {
    return { revoked: true };
  }

  const response = await fetchImpl(REVOKE_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });

  if (response.ok) {
    return { revoked: true };
  }

  const payload = await response.json().catch(() => ({}));
  const reason = String(payload?.error || "").slice(0, 40);

  if (reason === "invalid_token") {
    return { revoked: true };
  }

  throw new MailImportError(
    "Google did not confirm that access was removed. Try again.",
    { statusCode: 502, code: "GMAIL_REVOKE_FAILED", reason },
  );
};

const callGmail = async (url, accessToken, fetchImpl) => {
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (response.status === 401 || response.status === 403) {
    throw new MailImportError(
      "Google refused this mailbox request. Connect Gmail again.",
      { statusCode: 409, code: "GMAIL_RECONNECT_REQUIRED" },
    );
  }

  if (!response.ok) {
    throw new MailImportError("Google did not answer the mailbox request.", {
      statusCode: 502,
      code: "GMAIL_FETCH_FAILED",
      upstreamStatus: response.status,
    });
  }

  return response.json();
};

const fetchMailboxEmail = async (accessToken, fetchImpl = globalThis.fetch) => {
  const profile = await callGmail(
    `${GMAIL_BASE}/profile`,
    accessToken,
    fetchImpl,
  );

  return String(profile?.emailAddress || "").slice(0, 254);
};

/**
 * Statement mail search. `filename:pdf` keeps the list small and every result
 * is still checked for a real PDF part before it reaches the user.
 */
const buildSearchQuery = (days = 30) => {
  const requested = Number(days);
  const window = Math.min(
    Math.max(Number.isFinite(requested) ? requested : 30, 1),
    90,
  );

  return [
    "has:attachment",
    "filename:pdf",
    "-in:spam",
    "-in:trash",
    `newer_than:${window}d`,
    "(subject:statement OR subject:e-statement OR subject:\"account statement\" OR subject:\"bank statement\")",
  ].join(" ");
};

const listMessageIds = async (
  accessToken,
  { days = 30, fetchImpl = globalThis.fetch } = {},
) => {
  const params = new URLSearchParams({
    q: buildSearchQuery(days),
    maxResults: String(MAX_MESSAGES),
  });

  const payload = await callGmail(
    `${GMAIL_BASE}/messages?${params.toString()}`,
    accessToken,
    fetchImpl,
  );

  return (payload?.messages || [])
    .map((message) => String(message?.id || ""))
    .filter(Boolean)
    .slice(0, MAX_MESSAGES);
};

const getMessage = async (
  accessToken,
  messageId,
  fetchImpl = globalThis.fetch,
) =>
  callGmail(
    `${GMAIL_BASE}/messages/${encodeURIComponent(messageId)}?format=full`,
    accessToken,
    fetchImpl,
  );

const readHeader = (payload, name) => {
  const wanted = String(name || "").toLowerCase();
  const headers = Array.isArray(payload?.headers) ? payload.headers : [];
  const match = headers.find(
    (header) => String(header?.name || "").toLowerCase() === wanted,
  );

  return String(match?.value || "").trim();
};

/** "Rahul Sharma <alerts@bank.com>" -> { fromName, fromEmail }. */
const parseSender = (value) => {
  const text = String(value || "").trim();
  const match = text.match(/^(.*?)\s*<([^>]+)>$/);

  if (!match) {
    return { fromName: "", fromEmail: text.slice(0, 254) };
  }

  return {
    fromName: match[1].replace(/^"|"$/g, "").trim().slice(0, 120),
    fromEmail: match[2].trim().slice(0, 254),
  };
};

const isPdfPart = (part) => {
  const mimeType = String(part?.mimeType || "").toLowerCase();
  const filename = String(part?.filename || "").toLowerCase();

  return mimeType === "application/pdf" || filename.endsWith(".pdf");
};

const collectPdfAttachments = (payload) => {
  const found = [];
  const queue = Array.isArray(payload?.parts) ? [...payload.parts] : [];

  while (queue.length > 0) {
    const part = queue.shift();

    if (!part) continue;

    if (Array.isArray(part.parts) && part.parts.length > 0) {
      queue.push(...part.parts);
      continue;
    }

    const attachmentId = String(part.body?.attachmentId || "");

    if (attachmentId && isPdfPart(part)) {
      found.push({
        attachmentId,
        fileName: String(part.filename || "statement.pdf").slice(0, 160),
        size: Number(part.body?.size) || 0,
      });
    }
  }

  return found;
};

/** The list row the page shows for one mail. */
const summarizeMessage = (message) => {
  const payload = message?.payload || {};
  const sender = parseSender(readHeader(payload, "from"));
  const internalDate = Number(message?.internalDate);

  return {
    messageId: String(message?.id || ""),
    subject: readHeader(payload, "subject").slice(0, 200) || "(no subject)",
    ...sender,
    date: Number.isFinite(internalDate)
      ? new Date(internalDate).toISOString()
      : null,
    attachments: collectPdfAttachments(payload),
  };
};

const decodeBase64Url = (value) =>
  Buffer.from(String(value || ""), "base64url");

const downloadAttachment = async (
  accessToken,
  { messageId, attachmentId },
  fetchImpl = globalThis.fetch,
) => {
  const payload = await callGmail(
    `${GMAIL_BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    accessToken,
    fetchImpl,
  );

  const buffer = decodeBase64Url(payload?.data);

  if (buffer.length === 0) {
    throw new MailImportError("That attachment is empty.", {
      statusCode: 422,
      code: "GMAIL_ATTACHMENT_EMPTY",
    });
  }

  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new MailImportError(
      "That attachment is larger than the 5 MB limit. Download it and upload it in parts.",
      { statusCode: 413, code: "STATEMENT_TOO_LARGE" },
    );
  }

  return buffer;
};

module.exports = {
  GMAIL_READONLY_SCOPE,
  MAX_MESSAGES,
  MAX_ATTACHMENT_BYTES,
  isConfigured,
  buildAuthUrl,
  exchangeCode,
  refreshAccessToken,
  revokeToken,
  fetchMailboxEmail,
  buildSearchQuery,
  listMessageIds,
  getMessage,
  readHeader,
  parseSender,
  collectPdfAttachments,
  summarizeMessage,
  decodeBase64Url,
  downloadAttachment,
};
