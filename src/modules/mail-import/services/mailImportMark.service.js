const MailImportModel = require("../models/MailImportModel");

// The Imported mark for a mail attachment.
//
// It lives in its own module because the statement confirm path writes it: the
// mark must be saved with the rows, not by a second request from the page. A
// closed tab or a lost response can then never leave a saved statement
// unmarked.

const PROVIDER = "gmail";

/**
 * Remembers that the user saved this attachment. Idempotent: saving the same
 * rows again only moves the timestamp.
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

module.exports = {
  PROVIDER,
  markMailImported,
};
