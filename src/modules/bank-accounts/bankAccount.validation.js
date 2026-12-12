const { z } = require("zod");

// Bank account contracts. Only the last four digits are accepted.

const createAccountSchema = z.object({
  bankName: z
    .string()
    .trim()
    .min(2, "Select a bank")
    .max(80, "Bank name is too long"),
  last4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Enter the last 4 digits of the account"),
  label: z.string().trim().max(60).optional(),
});

module.exports = {
  createAccountSchema,
};
