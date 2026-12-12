const routes = require("express").Router();
const rateLimit = require("express-rate-limit");

const { requireAuth } = require("../../middleware/auth.middleware");
const validate = require("../../middleware/validate.middleware");
const { idParamSchema } = require("../../validations/common.validation");
const idempotency = require("../../middleware/idempotency.middleware");
const {
  statementUpload,
  validateStatementFile,
} = require("./bankStatement.upload");
const controller = require("./bankStatement.controller");
const {
  vaultPasswordSchema,
  vaultQuerySchema,
  vaultBankParamSchema,
  importsQuerySchema,
  assignAccountSchema,
  confirmStatementSchema,
} = require("./bankStatement.validation");

// Bank statement import: encrypted password vault, upload, two-step import.
//
// The module is mounted on its own path and shares nothing mutable with the
// ledger modules: parsing is read-only, and confirming writes through the
// existing Expense and Income services.

const userKey = (req) =>
  req.user?.id ? `user:${req.user.id}` : rateLimit.ipKeyGenerator(req.ip);

/** Parsing is CPU-bound, so it gets its own per-user budget. */
const parseLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.STATEMENT_PARSE_RATE_LIMIT) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userKey,
  message: {
    success: false,
    message: "Too many statement uploads. Wait a few minutes and try again.",
  },
});

const confirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.STATEMENT_CONFIRM_RATE_LIMIT) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userKey,
  message: {
    success: false,
    message: "Too many import confirmations. Wait a few minutes and try again.",
  },
});

routes.use(requireAuth);

routes.get("/vault", validate({ query: vaultQuerySchema }), controller.getVault);
routes.put(
  "/vault",
  validate({ body: vaultPasswordSchema }),
  controller.saveVault,
);
routes.delete(
  "/vault/:bankName",
  validate({ params: vaultBankParamSchema }),
  controller.deleteVault,
);
routes.delete(
  "/vault",
  validate({ query: vaultQuerySchema }),
  controller.deleteVault,
);

routes.get(
  "/imports",
  validate({ query: importsQuerySchema }),
  controller.listImportedRows,
);

routes.patch(
  "/imports/account",
  validate({ query: importsQuerySchema, body: assignAccountSchema }),
  controller.assignStatementAccount,
);

routes.patch(
  "/imports/:id/account",
  validate({ params: idParamSchema, body: assignAccountSchema }),
  controller.assignRowAccount,
);

routes.post(
  "/parse",
  parseLimiter,
  statementUpload.single("file"),
  validateStatementFile,
  controller.parseStatement,
);

routes.post(
  "/confirm",
  confirmLimiter,
  validate({ body: confirmStatementSchema }),
  idempotency(),
  controller.confirmStatement,
);

module.exports = routes;
