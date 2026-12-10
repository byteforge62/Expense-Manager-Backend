const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// A shared expense group. `netBalance` is a cached figure kept in step with
// the expenses and settlements inside the same transaction; the read path
// always recomputes it from the source documents.

const SplitGroupMemberSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    name: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 200,
      default: "",
    },
    netBalance: {
      type: Number,
      default: 0,
    },
  },
  { _id: false },
);

const SplitGroupSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 300,
      default: "",
    },
    currency: {
      type: String,
      default: "INR",
      enum: ["INR"],
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    members: {
      type: [SplitGroupMemberSchema],
      default: [],
    },
    inviteCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true },
);

SplitGroupSchema.index({ inviteCode: 1 }, { unique: true, name: "unique_split_invite_code" });
SplitGroupSchema.index({ "members.userId": 1 }, { name: "split_group_member" });
SplitGroupSchema.index({ createdBy: 1, createdAt: -1 }, { name: "split_group_owner" });

module.exports = mongoose.model("splitgroup", SplitGroupSchema);
