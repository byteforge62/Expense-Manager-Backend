const { z } = require("zod");

// Mail import contracts

const daysSchema = z.coerce
  .number()
  .int("Use a whole number of days")
  .min(1, "Search at least 1 day back")
  .max(90, "Search at most 90 days back")
  .default(30);

const messagesQuerySchema = z.object({
  days: daysSchema.optional(),
});

const importSchema = z.object({
  messageId: z.string().trim().min(1, "Choose a mail").max(64),
  // Gmail attachment ids are base64url strings that run far past 256
  // characters, so the cap is generous but still bounded.
  attachmentId: z.string().trim().min(1, "Choose an attachment").max(4096),
  bankName: z.string().trim().min(2, "Select a bank").max(80).default("Bank of Baroda"),
  password: z.string().max(128).optional(),
  useSavedPassword: z.coerce.boolean().optional(),
  savePassword: z.coerce.boolean().optional(),
  firstName: z.string().trim().max(80).optional(),
  dob: z.string().trim().max(20).optional(),
  last4AccountOrMobile: z.string().trim().max(20).optional(),
});

const markImportedSchema = z.object({
  messageId: z.string().trim().min(1, "Choose a mail").max(256),
  attachmentId: z.string().trim().min(1, "Choose an attachment").max(4096),
  fileName: z.string().trim().max(200).optional(),
  rowCount: z.coerce.number().int().min(0).max(100000).optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().trim().min(1).optional(),
  state: z.string().trim().min(1).optional(),
  error: z.string().trim().max(120).optional(),
});

module.exports = {
  daysSchema,
  messagesQuerySchema,
  importSchema,
  markImportedSchema,
  callbackQuerySchema,
};
