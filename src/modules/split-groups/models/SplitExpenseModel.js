const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// One shared bill. `splits` holds each member's share; the sum of
// `owedAmount` always equals `totalAmount` after the service normalises it.

const SplitShareSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    owedAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    percentage: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
  },
  { _id: false },
);

const SplitExpenseSchema = new Schema(
  {
    groupId: {
      type: Schema.Types.ObjectId,
      ref: "splitgroup",
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    category: {
      type: String,
      trim: true,
      maxlength: 60,
      default: "General",
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    paidBy: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    splitType: {
      type: String,
      enum: ["EQUAL", "EXACT", "PERCENTAGE"],
      default: "EQUAL",
    },
    splits: {
      type: [SplitShareSchema],
      default: [],
    },
    date: {
      type: Date,
      default: Date.now,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    // Set when the payer asked to mirror their own share into the ledger.
    personalExpenseId: {
      type: Schema.Types.ObjectId,
      ref: "expense",
      default: null,
    },
  },
  { timestamps: true },
);

SplitExpenseSchema.index(
  { groupId: 1, date: -1, _id: -1 },
  { name: "split_expense_group_date" },
);

module.exports = mongoose.model("splitexpense", SplitExpenseSchema);
