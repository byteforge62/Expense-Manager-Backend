const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// One encrypted bank statement password per user and bank. Only the cipher
// text, its IV and its auth tag are stored: the plaintext never reaches disk.
const StatementVaultSchema = new Schema(
  {
    userID: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    bankName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    // A human label such as "First 4 letters + DDMM". Never the password.
    passwordHint: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    encryptedPassword: {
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
  },
  { timestamps: true },
);

StatementVaultSchema.index(
  { userID: 1, bankName: 1 },
  { unique: true, name: "unique_statement_vault_per_bank" },
);

// A serialised vault record can never carry its sensitive columns, even if a
// future handler forgets to project them away.
StatementVaultSchema.set("toJSON", {
  transform: (_doc, ret) => {
    delete ret.encryptedPassword;
    delete ret.iv;
    delete ret.authTag;
    return ret;
  },
});

module.exports = mongoose.model("statementvault", StatementVaultSchema);
