const { z } = require("zod");
const { idParamSchema } = require("../../validations/common.validation");

const goalFields = {
  name: z.string().trim().min(1, "Enter a goal name").max(100),
  type: z.enum(["SAVINGS", "EMERGENCY_FUND", "OTHER"]).optional(),
  targetAmount: z.coerce
    .number()
    .finite()
    .positive("Target amount must be greater than zero")
    .max(1e12),
  savedAmount: z.coerce
    .number()
    .finite()
    .min(0, "Saved amount cannot be negative")
    .max(1e12)
    .optional(),
  targetDate: z.coerce.date().optional(),
  notes: z.string().trim().max(500).optional(),
};

const createGoalSchema = z.object(goalFields).strict();

const updateGoalSchema = z
  .object({
    ...goalFields,
    name: goalFields.name.optional(),
    targetAmount: goalFields.targetAmount.optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one field is required",
  );

const goalIdParamSchema = idParamSchema;

module.exports = {
  createGoalSchema,
  updateGoalSchema,
  goalIdParamSchema,
};
