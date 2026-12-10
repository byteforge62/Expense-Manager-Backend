const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// A payment between two members that reduces what one owes the other.

const SettlementSchema = new Schema(
  {
    groupId: {
      type: Schema.Types.ObjectId,
      ref: "splitgroup",
      required: true,
    },
    fromUserId: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    toUserId: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    paymentMode: {
      type: String,
      enum: ["UPI", "Cash", "Bank Transfer"],
      default: "UPI",
    },
    settledAt: {
      type: Date,
      default: Date.now,
    },
    recordedBy: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  { timestamps: true },
);

SettlementSchema.index(
  { groupId: 1, settledAt: -1 },
  { name: "settlement_group_date" },
);

module.exports = mongoose.model("settlement", SettlementSchema);
