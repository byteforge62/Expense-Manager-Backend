const mongoose = require("mongoose");
const { Schema } = mongoose;

// A saved savings target owned by one user.
const goalSchema = new Schema(
  {
    userID: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    name: {
      type: String,
      trim: true,
      required: true,
      maxlength: 100,
    },
    type: {
      type: String,
      enum: ["SAVINGS", "EMERGENCY_FUND", "OTHER"],
      default: "SAVINGS",
    },
    targetAmount: {
      type: Number,
      required: true,
      min: 0.01,
    },
    savedAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    targetDate: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 500,
    },
  },
  { timestamps: true },
);

goalSchema.index({ userID: 1, createdAt: -1 });

module.exports = mongoose.model("Goal", goalSchema);
