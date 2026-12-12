const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// One row per statement PDF that the user saved from a mail. The mail list
// reads it to mark a mail "Imported", so the user can see what is already in
// the ledger. Nothing is stored about the mail body.
const MailImportSchema = new Schema(
  {
    userID: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ["gmail"],
      required: true,
      default: "gmail",
    },
    messageId: {
      type: String,
      required: true,
      maxlength: 256,
    },
    attachmentId: {
      type: String,
      required: true,
      maxlength: 4096,
    },
    fileName: {
      type: String,
      trim: true,
      maxlength: 200,
      default: "",
    },
    rowCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    importedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true },
);

MailImportSchema.index(
  { userID: 1, provider: 1, messageId: 1, attachmentId: 1 },
  { unique: true, name: "unique_mail_import_per_attachment" },
);

module.exports = mongoose.model("mailimport", MailImportSchema);
