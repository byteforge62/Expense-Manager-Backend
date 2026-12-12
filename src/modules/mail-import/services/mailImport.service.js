const jwt = require("jsonwebtoken");

const vault = require("../../bank-statements/services/statementVault.service");
const statementService = require("../../bank-statements/bankStatement.service");
const MailConnectionModel = require("../models/MailConnectionModel");
const MailImportModel = require("../models/MailImportModel");
const gmail = require("./gmailOAuth.service");
const { MailImportError } = require("../mailImport.errors");
const logger = require("../../../infrastructure/logger");

// Gmail import: link a mailbox, list statement mails, parse one attachment.
//
// Parsing is the existing statement pipeline. The only new step is that the
// bytes come from a mail attachment instead of an upload, so a mail import
// produces exactly the same preview, duplicate flags and confirm step.

const PROVIDER = "gmail";
const STATE_PURPOSE = "gmail_connect";
const STATE_TTL = "10m";

const readSecret = () => {
  const secret = String(process.env.JWT_SECRET || "").trim();

  if (!secret) {
    throw new MailImportError("Server signing is not configured.", {
      statusCode: 500,
      code: "MAIL_STATE_SECRET_MISSING",
    });
  }

  return secret;
};

/** A short-lived, signed token that carries the user id to the callback. */
const signState = (userId) =>
  jwt.sign({ purpose: STATE_PURPOSE }, readSecret(), {
    subject: String(userId),
    expiresIn: STATE_TTL,
  });

const verifyState = (state) => {
  try {
    const payload = jwt.verify(String(state || ""), readSecret());

    if (payload?.purpose !== STATE_PURPOSE || !payload.sub) {
      throw new Error("wrong purpose");
    }

    return String(payload.sub);
  } catch {
    throw new MailImportError(
      "This sign-in link is old or not valid. Start the Gmail connection again.",
      { statusCode: 400, code: "GMAIL_INVALID_STATE" },
    );
  }
};

const publicStatus = (record) => ({
  provider: PROVIDER,
  configured: gmail.isConfigured(),
  connected: Boolean(record),
  email: record?.email || "",
  connectedAt: record?.connectedAt || null,
  lastFetchedAt: record?.lastFetchedAt || null,
});

const getStatus = async (userId) => {
  const record = await MailConnectionModel.findOne({
    userID: userId,
    provider: PROVIDER,
  })
    .select("email connectedAt lastFetchedAt")
    .lean();

  return publicStatus(record);
};

/** The consent URL for this user. Fails early when the server has no keys. */
const createAuthUrl = async (userId) => ({
  url: gmail.buildAuthUrl(signState(userId)),
});

/**
 * Stores the mailbox after the consent screen. Called from the redirect, so it
 * trusts only the signed state, never a header or a cookie.
 */
const completeConnection = async ({ state, code, error }) => {
  const userId = verifyState(state);

  if (error) {
    throw new MailImportError("Gmail access was not granted.", {
      statusCode: 409,
      code: "GMAIL_DENIED",
      reason: String(error).slice(0, 60),
    });
  }

  if (!code) {
    throw new MailImportError("Gmail did not return a sign-in code.", {
      statusCode: 400,
      code: "GMAIL_INVALID_STATE",
    });
  }

  const tokens = await gmail.exchangeCode(code);
  const email = await gmail
    .fetchMailboxEmail(tokens.accessToken)
    .catch(() => "");

  // The vault names its cipher text `encryptedPassword`. The mail row needs
  // `encryptedRefreshToken`, so the fields are mapped and never spread: a
  // spread would be stripped as an unknown path and leave no saved token.
  const sealed = vault.encryptPassword(tokens.refreshToken);

  await MailConnectionModel.findOneAndUpdate(
    { userID: userId, provider: PROVIDER },
    {
      $set: {
        encryptedRefreshToken: sealed.encryptedPassword,
        iv: sealed.iv,
        authTag: sealed.authTag,
        provider: PROVIDER,
        email,
        scopes: tokens.scope ? tokens.scope.split(" ").slice(0, 10) : [],
        connectedAt: new Date(),
        lastFetchedAt: null,
      },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  );

  return { userId, email };
};

/**
 * Removes the link. Google keeps the grant until the token itself is revoked,
 * so a plain row delete would leave FinTrack able to read the mailbox. The row
 * is deleted only after Google confirms, or after the token is known to be
 * unusable, so a failed revoke can be retried.
 */
const disconnect = async (userId, fetchImpl) => {
  const record = await MailConnectionModel.findOne({
    userID: userId,
    provider: PROVIDER,
  }).select("+encryptedRefreshToken +iv +authTag");

  if (!record) {
    return { disconnected: false, revoked: false };
  }

  const readRefreshToken = () => {
    try {
      return vault.decryptPassword({
        encryptedPassword: record.encryptedRefreshToken,
        iv: record.iv,
        authTag: record.authTag,
      });
    } catch {
      return "";
    }
  };

  const refreshToken = readRefreshToken();

  // An unreadable token cannot be used by anyone, so there is nothing left to
  // revoke at Google.
  if (refreshToken) {
    await gmail.revokeToken(refreshToken, fetchImpl);
  }

  const result = await MailConnectionModel.deleteOne({ _id: record._id });

  return { disconnected: result.deletedCount > 0, revoked: Boolean(refreshToken) };
};

/** Decrypts the saved refresh token and trades it for an access token. */
const loadAccessToken = async (userId, fetchImpl) => {
  const record = await MailConnectionModel.findOne({
    userID: userId,
    provider: PROVIDER,
  }).select("email +encryptedRefreshToken +iv +authTag");

  if (!record) {
    throw new MailImportError("Connect Gmail before reading statement mails.", {
      statusCode: 409,
      code: "GMAIL_NOT_CONNECTED",
    });
  }

  // A rotated secret makes an old row unreadable; that is a reconnect, not a
  // server error.
  const readRefreshToken = () => {
    try {
      return vault.decryptPassword({
        encryptedPassword: record.encryptedRefreshToken,
        iv: record.iv,
        authTag: record.authTag,
      });
    } catch {
      return "";
    }
  };

  const refreshToken = readRefreshToken();

  if (!refreshToken) {
    throw new MailImportError(
      "The saved Gmail access cannot be read. Connect Gmail again.",
      { statusCode: 409, code: "GMAIL_RECONNECT_REQUIRED" },
    );
  }

  const accessToken = await gmail.refreshAccessToken(refreshToken, fetchImpl);

  return { accessToken, record };
};

/**
 * Google said the grant is gone. The saved row is useless from now on, so it
 * is removed and the card offers Connect Gmail instead of a dead link.
 */
const dropDeadConnection = async (userId) => {
  try {
    await MailConnectionModel.deleteOne({ userID: userId, provider: PROVIDER });
  } catch (error) {
    // A failed cleanup must not hide the reconnect error the user needs.
    logger.warn("mail_import.connection_delete_failed", {
      userID: String(userId),
      error,
    });
  }
};

const withReconnectCleanup = async (userId, run) => {
  try {
    return await run();
  } catch (error) {
    if (error?.code === "GMAIL_RECONNECT_REQUIRED") {
      await dropDeadConnection(userId);
    }

    throw error;
  }
};

/** Statement mails with at least one PDF attachment. */
const collectStatementMails = async (userId, { days = 30 } = {}, fetchImpl) => {
  const { accessToken, record } = await loadAccessToken(userId, fetchImpl);

  const ids = await gmail.listMessageIds(accessToken, { days, fetchImpl });

  const messages = await Promise.all(
    ids.map((id) =>
      gmail.getMessage(accessToken, id, fetchImpl).catch(() => null),
    ),
  );

  const mails = messages
    .filter(Boolean)
    .map(gmail.summarizeMessage)
    .filter((mail) => mail.attachments.length > 0);

  const withImportMarks = await addImportMarks(userId, mails);

  await MailConnectionModel.updateOne(
    { _id: record._id },
    { $set: { lastFetchedAt: new Date() } },
  );

  return {
    days,
    mailbox: record.email || "",
    scanned: ids.length,
    mails: withImportMarks,
  };
};

const attachmentKey = (messageId, attachmentId) =>
  `${messageId}:${attachmentId}`;

/** Adds `imported` and `importedAt` to each attachment the user saved. */
const addImportMarks = async (userId, mails) => {
  const attachments = mails.flatMap((mail) =>
    mail.attachments.map((attachment) => ({
      messageId: mail.messageId,
      attachmentId: attachment.attachmentId,
    })),
  );

  if (attachments.length === 0) {
    return mails;
  }

  const records = await MailImportModel.find({
    userID: userId,
    provider: PROVIDER,
    $or: attachments.map(({ messageId, attachmentId }) => ({
      messageId,
      attachmentId,
    })),
  })
    .select("messageId attachmentId importedAt")
    .lean();

  const marks = new Map(
    records.map((record) => [
      attachmentKey(record.messageId, record.attachmentId),
      record.importedAt,
    ]),
  );

  return mails.map((mail) => ({
    ...mail,
    attachments: mail.attachments.map((attachment) => {
      const importedAt = marks.get(
        attachmentKey(mail.messageId, attachment.attachmentId),
      );

      return {
        ...attachment,
        imported: Boolean(importedAt),
        importedAt: importedAt ? new Date(importedAt).toISOString() : null,
      };
    }),
  }));
};

/**
 * Remembers that the user saved this attachment. It is idempotent: saving the
 * same rows again only moves the timestamp.
 */
const markMailImported = async (
  userId,
  { messageId, attachmentId, fileName = "", rowCount = 0 } = {},
) => {
  await MailImportModel.updateOne(
    { userID: userId, provider: PROVIDER, messageId, attachmentId },
    {
      $set: {
        fileName: String(fileName || ""),
        rowCount: Number(rowCount) || 0,
        importedAt: new Date(),
      },
    },
    { upsert: true },
  );

  return { imported: true };
};

/**
 * Downloads one attachment into memory and runs the existing parser on it.
 * Nothing is written to the ledger; the user still reviews and confirms.
 */
const parseMailAttachment = async (userId, payload) => {
  const { accessToken } = await loadAccessToken(userId);

  const buffer = await gmail.downloadAttachment(accessToken, {
    messageId: payload.messageId,
    attachmentId: payload.attachmentId,
  });

  const preview = await statementService.previewStatement(userId, {
    file: {
      buffer,
      originalname: "gmail-statement.pdf",
      mimetype: "application/pdf",
      size: buffer.length,
    },
    bankName: payload.bankName,
    password: payload.password,
    useSavedPassword: payload.useSavedPassword === true,
    savePassword: payload.savePassword === true,
    firstName: payload.firstName,
    dob: payload.dob,
    last4AccountOrMobile: payload.last4AccountOrMobile,
  });

  return { ...preview, source: "gmail" };
};

// Every read path clears a dead link, whichever Google call reported it.
const listStatementMails = (userId, options = {}, fetchImpl) =>
  withReconnectCleanup(userId, () =>
    collectStatementMails(userId, options, fetchImpl),
  );

const importAttachment = (userId, payload) =>
  withReconnectCleanup(userId, () => parseMailAttachment(userId, payload));

module.exports = {
  PROVIDER,
  signState,
  verifyState,
  getStatus,
  createAuthUrl,
  completeConnection,
  disconnect,
  listStatementMails,
  importAttachment,
  markMailImported,
};
