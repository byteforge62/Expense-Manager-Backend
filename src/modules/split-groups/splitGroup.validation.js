const { z } = require("zod");

// Request validation for the split group API.

const objectId = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Must be a valid id");

const createGroupSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(80),
  description: z.string().trim().max(300).optional().default(""),
});

const inviteCodeParamSchema = z.object({
  inviteCode: z.string().trim().min(4).max(16),
});

const groupIdParamSchema = z.object({
  groupId: objectId,
});

const expenseIdParamSchema = z.object({
  groupId: objectId,
  expenseId: objectId,
});

const splitShareSchema = z.object({
  userId: objectId,
  owedAmount: z.number().nonnegative().optional(),
  percentage: z.number().min(0).max(100).optional(),
});

const addExpenseSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(120),
    category: z.string().trim().max(60).optional().default("General"),
    totalAmount: z.number().positive("Total must be greater than zero"),
    paidBy: objectId,
    splitType: z.enum(["EQUAL", "EXACT", "PERCENTAGE"]),
    splits: z.array(splitShareSchema).optional().default([]),
    date: z.coerce.date().optional(),
    notes: z.string().trim().max(500).optional().default(""),
    syncToPersonal: z.boolean().optional().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.splitType === "EQUAL") {
      return;
    }

    if (value.splits.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["splits"],
        message: "Splits are required for this split type",
      });
      return;
    }

    if (value.splitType === "EXACT") {
      const sum = value.splits.reduce(
        (total, split) => total + Number(split.owedAmount || 0),
        0,
      );

      if (Math.abs(sum - value.totalAmount) > 0.01) {
        ctx.addIssue({
          code: "custom",
          path: ["splits"],
          message: "Exact splits must add up to the total amount",
        });
      }
    }

    if (value.splitType === "PERCENTAGE") {
      const sum = value.splits.reduce(
        (total, split) => total + Number(split.percentage || 0),
        0,
      );

      if (Math.abs(sum - 100) > 0.01) {
        ctx.addIssue({
          code: "custom",
          path: ["splits"],
          message: "Percentages must add up to 100",
        });
      }
    }
  });

const settleSchema = z.object({
  fromUserId: objectId,
  toUserId: objectId,
  amount: z.number().positive("Amount must be greater than zero"),
  paymentMode: z.enum(["UPI", "Cash", "Bank Transfer"]).optional().default("UPI"),
  settledAt: z.coerce.date().optional(),
});

module.exports = {
  createGroupSchema,
  inviteCodeParamSchema,
  groupIdParamSchema,
  expenseIdParamSchema,
  addExpenseSchema,
  settleSchema,
};
