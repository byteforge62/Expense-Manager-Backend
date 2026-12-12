const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// A bank account the user imports statements for. Only the last four digits
// are stored, so the full number never reaches the database or the browser.
const BankAccountSchema = new Schema(
  {
    userID: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    bankName: {
      type: String,
      trim: true,
      required: true,
      maxlength: 80,
    },
    last4: {
      type: String,
      trim: true,
      required: true,
      match: /^\d{4}$/,
    },
    label: {
      type: String,
      trim: true,
      maxlength: 60,
      default: "",
    },
  },
  { timestamps: true },
);

BankAccountSchema.index(
  { userID: 1, bankName: 1, last4: 1 },
  { unique: true, name: "unique_bank_account_per_user" },
);

module.exports = mongoose.model("bankaccount", BankAccountSchema);
