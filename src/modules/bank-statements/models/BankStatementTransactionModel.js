const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// Ledger of imported statement rows. The deterministic importHash is the
// idempotency guard: the same date, direction, amount and reference can only
// ever exist once per user, whatever statement it arrived in.
const BankStatementTransactionSchema = new Schema(
  {
    userID: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    importHash: {
      type: String,
      required: true,
    },
    bankName: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    type: {
      type: String,
      enum: ["DEBIT", "CREDIT"],
      required: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    isoDate: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      maxlength: 500,
    },
    merchantOrPayee: {
      type: String,
      maxlength: 120,
    },
    paymentMode: {
      type: String,
      maxlength: 32,
    },
    categoryName: {
      type: String,
      maxlength: 80,
    },
    // The FinTrack records this row produced, kept for traceability.
    expenseID: { type: Schema.Types.ObjectId, ref: "expense" },
    incomeID: { type: Schema.Types.ObjectId, ref: "income" },
    sourceFileName: { type: String, maxlength: 160 },
  },
  { timestamps: true },
);

// Partial unique index: historic rows written before hashes existed must not
// block inserts, but every row written from now on is unique per user.
BankStatementTransactionSchema.index(
  { userID: 1, importHash: 1 },
  {
    unique: true,
    partialFilterExpression: { importHash: { $type: "string" } },
    name: "unique_statement_import_hash",
  },
);

BankStatementTransactionSchema.index(
  { userID: 1, isoDate: -1 },
  { name: "statement_import_user_date" },
);

module.exports = mongoose.model(
  "bankstatementtransaction",
  BankStatementTransactionSchema,
);
