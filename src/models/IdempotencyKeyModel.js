const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// Idempotency ledger for financial mutations
const IdempotencyKeySchema = new Schema(
  {
    userID: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    key: {
      type: String,
      required: true,
    },
    method: {
      type: String,
      required: true,
    },
    path: {
      type: String,
      required: true,
    },
    requestHash: {
      type: String,
    },
    status: {
      type: String,
      enum: ["in_progress", "completed"],
      default: "in_progress",
    },
    statusCode: {
      type: Number,
    },
    responseBody: {
      type: Schema.Types.Mixed,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

IdempotencyKeySchema.index(
  { userID: 1, key: 1 },
  { unique: true, name: "unique_idempotency_key" },
);
IdempotencyKeySchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "idempotency_ttl" },
);

module.exports = mongoose.model("idempotency_key", IdempotencyKeySchema);
