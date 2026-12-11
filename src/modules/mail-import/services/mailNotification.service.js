const MailConnectionModel = require("../models/MailConnectionModel");
const vault = require("../../bank-statements/services/statementVault.service");
const notificationService = require("../../notifications/notification.service");
const logger = require("../../../infrastructure/logger");
const gmail = require("./gmailOAuth.service");

// Daily statement mail sweep
//
// The page can read the mailbox on demand, but the user should hear about a
// new statement without opening it. This job walks every linked mailbox,
// lists recent statement mails, and writes one in-app notification per mail.
//
// A notification carries a dedupe key built from the Gmail message id, so the
// same mail never notifies twice, and a restart cannot repeat it. Nothing is
// imported: the user still reviews and confirms the rows.

const SWEEP_DAYS = 2;
const BATCH_SIZE = 100;
const MAX_BATCHES = 20;

const readRefreshToken = (connection) => {
  try {
    return vault.decryptPassword({
      encryptedPassword: connection.encryptedRefreshToken,
      iv: connection.iv,
      authTag: connection.authTag,
    });
  } catch {
    // A rotated vault secret makes an old row unreadable. That is a reconnect,
    // not a reason to stop the sweep.
    return "";
  }
};

const findConnections = async (afterId, limit = BATCH_SIZE) => {
  const filter = { provider: "gmail" };

  if (afterId) {
    filter._id = { $gt: afterId };
  }

  return MailConnectionModel.find(filter)
    .select("userID email connectedAt +encryptedRefreshToken +iv +authTag")
    .sort({ _id: 1 })
    .limit(limit)
    .lean();
};

const arrivedAfterConnect = (mail, connectedAt) => {
  if (!connectedAt || !mail.date) {
    return true;
  }

  return new Date(mail.date).getTime() >= new Date(connectedAt).getTime();
};

const notifyMail = async (connection, mail) => {
  const attachment = mail.attachments[0];
  const sender = mail.fromName || mail.fromEmail || "A sender";

  return notificationService.createNotification({
    userID: connection.userID,
    // The `statement` prefix makes the bell deep-link to the import page.
    type: "statement.mail",
    category: "system",
    priority: "medium",
    title: "New bank statement mail",
    message: `${sender} sent "${mail.subject}". Open Import Statement to review ${attachment.fileName}.`,
    data: {
      source: "gmail",
      messageId: mail.messageId,
      fromEmail: mail.fromEmail,
      fileName: attachment.fileName,
    },
    dedupeKey: `statement_mail:${mail.messageId}`,
  });
};

const sweepConnection = async (connection, { days }) => {
  const refreshToken = readRefreshToken(connection);

  if (!refreshToken) {
    return { failed: true, reason: "unreadable_token" };
  }

  const accessToken = await gmail.refreshAccessToken(refreshToken);
  const ids = await gmail.listMessageIds(accessToken, { days });

  const messages = await Promise.all(
    ids.map((id) =>
      gmail.getMessage(accessToken, id).catch((error) => {
        logger.warn("mail_sweep.message_read_failed", { error });
        return null;
      }),
    ),
  );

  const mails = messages
    .filter(Boolean)
    .map(gmail.summarizeMessage)
    .filter((mail) => mail.attachments.length > 0)
    .filter((mail) => arrivedAfterConnect(mail, connection.connectedAt));

  let notified = 0;
  let skipped = 0;

  for (const mail of mails) {
    const result = await notifyMail(connection, mail);

    if (result.created) {
      notified += 1;
    } else {
      skipped += 1;
    }
  }

  await MailConnectionModel.updateOne(
    { _id: connection._id },
    { $set: { lastFetchedAt: new Date() } },
  );

  return { mails: mails.length, notified, skipped };
};

/**
 * One pass over every linked mailbox. A mailbox that fails (revoked grant,
 * Google error) is counted and skipped: it must not stop the other users.
 */
const runDailyStatementMailCheck = async () => {
  const startedAt = Date.now();
  const days = SWEEP_DAYS;

  let mailboxes = 0;
  let mailsFound = 0;
  let notified = 0;
  let skipped = 0;
  let failures = 0;
  let lastId = null;

  for (let batchIndex = 0; batchIndex < MAX_BATCHES; batchIndex += 1) {
    const batch = await findConnections(lastId);

    if (batch.length === 0) {
      break;
    }

    lastId = batch[batch.length - 1]._id;

    for (const connection of batch) {
      mailboxes += 1;

      try {
        const result = await sweepConnection(connection, { days });

        if (result.failed) {
          failures += 1;
          logger.warn("mail_sweep.connection_failed", {
            reason: result.reason,
            userID: String(connection.userID),
          });
          continue;
        }

        mailsFound += result.mails;
        notified += result.notified;
        skipped += result.skipped;
      } catch (error) {
        failures += 1;

        // A revoked grant makes the row useless. Remove it so the page offers
        // Connect Gmail again, and keep sweeping the other mailboxes.
        if (error?.code === "GMAIL_RECONNECT_REQUIRED") {
          await MailConnectionModel.deleteOne({ _id: connection._id }).catch(
            (deleteError) =>
              logger.warn("mail_sweep.connection_delete_failed", {
                userID: String(connection.userID),
                error: deleteError,
              }),
          );
        }

        logger.error("mail_sweep.connection_failed", {
          userID: String(connection.userID),
          error,
        });
      }
    }

    if (batch.length < BATCH_SIZE) {
      break;
    }
  }

  return {
    mailboxes,
    mailsFound,
    notified,
    skipped,
    failures,
    durationMs: Date.now() - startedAt,
  };
};

module.exports = {
  SWEEP_DAYS,
  runDailyStatementMailCheck,
};
