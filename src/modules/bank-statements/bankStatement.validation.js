const { z } = require("zod");
const { objectIdSchema } = require("../../validations/common.validation");

// Bank statement contracts

const bankNameSchema = z
  .string()
  .trim()
  .min(2, "Select a bank")
  .max(80, "Bank name is too long");

const vaultPasswordSchema = z.object({
  bankName: bankNameSchema,
  password: z
    .string()
    .min(1, "Enter the statement password")
    .max(128, "Statement passwords are at most 128 characters"),
  // A short, non-secret label such as "First 4 letters + DDMM".
  passwordHint: z.string().trim().max(80).optional(),
});

const vaultQuerySchema = z.object({
  bankName: bankNameSchema.optional(),
});

const vaultBankParamSchema = z.object({
  bankName: z
    .string()
    .trim()
    .min(2, "Select a bank")
    .max(80, "Bank name is too long"),
});

const isoDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

const importsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
    // A saved account id, or "none" for rows still without an account.
    account: z.union([objectIdSchema, z.literal("none")]).optional(),
    type: z.enum(["DEBIT", "CREDIT"]).optional(),
    from: isoDaySchema.optional(),
    to: isoDaySchema.optional(),
    search: z.string().trim().max(80).optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: "The from date must not be after the to date",
    path: ["from"],
  });

const assignAccountSchema = z.object({
  accountID: objectIdSchema,
});

const confirmTransactionSchema = z.object({
  date: z.coerce.date(),
  type: z.enum(["DEBIT", "CREDIT"]),
  amount: z.coerce
    .number()
    .finite()
    .positive("Amount must be greater than 0")
    .max(1e9),
  description: z.string().trim().max(500).optional(),
  ref: z.string().trim().max(80).optional(),
  merchantOrPayee: z.string().trim().max(120).optional(),
  paymentMode: z.string().trim().max(32).optional(),
  category: z.string().trim().max(80).optional(),
  categoryID: objectIdSchema.optional(),
});

const confirmStatementSchema = z.object({
  bankName: bankNameSchema.default("Bank of Baroda"),
  fileName: z.string().trim().max(160).optional(),
  // The saved account the statement belongs to. Optional, so an import
  // without a saved account still works.
  bankAccountID: objectIdSchema.optional(),
  // The mail a Gmail import came from. The server writes the Imported mark
  // with the rows, so the page cannot lose it.
  sourceMail: z
    .object({
      messageId: z.string().trim().min(1).max(256),
      attachmentId: z.string().trim().min(1).max(4096),
      fileName: z.string().trim().max(200).optional(),
    })
    .optional(),
  // Kept well under the 100 kb JSON body limit so one review can always be
  // submitted; larger statements are confirmed in sequential batches.
  transactions: z
    .array(confirmTransactionSchema)
    .min(1, "Select at least one transaction")
    .max(200, "Confirm at most 200 transactions per request"),
});

module.exports = {
  bankNameSchema,
  vaultPasswordSchema,
  vaultQuerySchema,
  vaultBankParamSchema,
  importsQuerySchema,
  assignAccountSchema,
  confirmTransactionSchema,
  confirmStatementSchema,
};
