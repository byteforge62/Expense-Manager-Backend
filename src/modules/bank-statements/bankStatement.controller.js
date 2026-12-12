const { asyncHandler, sendSuccess } = require("../../utils/response");

const service = require("./bankStatement.service");
const vault = require("./services/statementVault.service");
const { StatementError } = require("./bankStatement.errors");

// Bank statement endpoints

/** Error bodies carry `code` and the bank hint so the client can prompt. */
const sendStatementError = (res, req, error) =>
  res.status(error.statusCode || 422).json({
    success: false,
    message: error.message,
    code: error.code || "STATEMENT_REQUEST_FAILED",
    ...(error.details || {}),
    requestId: req.id,
  });

const parseStatement = async (req, res, next) => {
  const bankName = String(req.body?.bankName || vault.DEFAULT_BANK).trim();

  try {
    const result = await service.previewStatement(req.user.id, {
      file: req.file,
      bankName,
      password: req.body?.password,
      useSavedPassword: req.body?.useSavedPassword === "true",
      savePassword: req.body?.savePassword === "true",
      firstName: req.body?.firstName,
      dob: req.body?.dob,
      last4AccountOrMobile: req.body?.last4AccountOrMobile,
    });

    return sendSuccess(res, 200, "Statement parsed successfully", result);
  } catch (error) {
    if (error instanceof StatementError) {
      return sendStatementError(res, req, error);
    }

    return next(error);
  }
};

/** Saved statement rows, newest first, with a total per saved account. */
const listImportedRows = asyncHandler(async (req, res) => {
  const result = await service.listImportedRows(req.user.id, req.query);

  return sendSuccess(res, 200, "Imported statement rows fetched successfully", result);
});

/** Names one saved account on the saved rows that have none. */
const assignStatementAccount = asyncHandler(async (req, res) => {
  const result = await service.assignAccountToUnassignedRows(
    req.user.id,
    req.body.accountID,
    req.query,
  );

  return sendSuccess(res, 200, "Account set on the imported rows", result);
});

/** Names one saved account on one saved row. */
const assignRowAccount = asyncHandler(async (req, res) => {
  const result = await service.assignAccountToRow(
    req.user.id,
    req.params.id,
    req.body.accountID,
  );

  return sendSuccess(res, 200, "Account set on the imported row", result);
});

const confirmStatement = asyncHandler(async (req, res) => {
  const result = await service.confirmStatement(req.user.id, req.body, {
    requestId: req.id,
  });

  return sendSuccess(res, 200, "Statement import completed", result);
});

/** Every saved bank vault for this user. Never a password. */
const getVault = asyncHandler(async (req, res) => {
  const entries = await service.getVault(req.user.id);

  return sendSuccess(res, 200, "Statement vault fetched successfully", entries);
});

const saveVault = asyncHandler(async (req, res) => {
  const entry = await service.saveVault(
    req.user.id,
    req.body.bankName,
    req.body.password,
    req.body.passwordHint,
  );

  return sendSuccess(res, 200, "Statement password saved", {
    bankName: entry.bankName,
    passwordHint: entry.passwordHint,
    updatedAt: entry.updatedAt,
  });
});

const deleteVault = asyncHandler(async (req, res) => {
  const bankName = req.params?.bankName || req.query?.bankName || vault.DEFAULT_BANK;
  const result = await service.deleteVault(req.user.id, bankName);

  return sendSuccess(res, 200, "Saved statement password removed", {
    bankName: result.bankName,
    deleted: result.deleted,
  });
});

module.exports = {
  parseStatement,
  listImportedRows,
  assignStatementAccount,
  assignRowAccount,
  confirmStatement,
  getVault,
  saveVault,
  deleteVault,
};
