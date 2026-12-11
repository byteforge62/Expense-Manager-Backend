const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// One linked mailbox per user. The refresh token is stored like a statement
// password: AES-256-GCM cipher text only, never the token itself. The access
// token is short lived and is fetched again on each call, so it is never saved.
const MailConnectionSchema = new Schema(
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
    // The mailbox address Google reported. Shown in the UI to confirm the
    // account; never used to send mail.
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 254,
      default: "",
    },
    scopes: {
      type: [String],
      default: [],
    },
    encryptedRefreshToken: {
      type: String,
      required: true,
      select: false,
    },
    iv: {
      type: String,
      required: true,
      select: false,
    },
    authTag: {
      type: String,
      required: true,
      select: false,
    },
    connectedAt: {
      type: Date,
      default: Date.now,
    },
    lastFetchedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

MailConnectionSchema.index(
  { userID: 1, provider: 1 },
  { unique: true, name: "unique_mail_connection_per_provider" },
);

MailConnectionSchema.set("toJSON", {
  transform: (_doc, ret) => {
    delete ret.encryptedRefreshToken;
    delete ret.iv;
    delete ret.authTag;
    return ret;
  },
});

module.exports = mongoose.model("mailconnection", MailConnectionSchema);
