const { asyncHandler, sendSuccess } = require("../../utils/response");

const service = require("./bankStatement.service");
const vault = require("./services/statementVault.service");
const { StatementError } = require("./bankStatement.errors");

// Bank statement endpoints

/** Error bodies carry `code` so the client can prompt for a password. */
const sendStatementError = (res, req, error) =>
  res.status(error.statusCode || 422).json({
    success: false,
    message: error.message,
    code: error.code || "STATEMENT_REQUEST_FAILED",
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
    });

    return sendSuccess(res, 200, "Statement parsed successfully", result);
  } catch (error) {
    if (error instanceof StatementError) {
      return sendStatementError(res, req, error);
    }

    return next(error);
  }
};

const confirmStatement = asyncHandler(async (req, res) => {
  const result = await service.confirmStatement(req.user.id, req.body, {
    requestId: req.id,
  });

  return sendSuccess(res, 200, "Statement import completed", result);
});

const getVault = asyncHandler(async (req, res) => {
  const status = await service.getVault(
    req.user.id,
    req.query?.bankName || vault.DEFAULT_BANK,
  );

  return sendSuccess(res, 200, "Statement vault fetched successfully", status);
});

const saveVault = asyncHandler(async (req, res) => {
  const status = await service.saveVault(
    req.user.id,
    req.body.bankName,
    req.body.password,
  );

  return sendSuccess(res, 200, "Statement password saved", {
    hasSavedPassword: status.hasSavedPassword,
    bankName: status.bankName,
    updatedAt: status.updatedAt,
  });
});

const deleteVault = asyncHandler(async (req, res) => {
  const result = await service.deleteVault(
    req.user.id,
    req.query?.bankName || vault.DEFAULT_BANK,
  );

  return sendSuccess(res, 200, "Saved statement password removed", {
    hasSavedPassword: false,
    deleted: result.deleted,
  });
});

module.exports = {
  parseStatement,
  confirmStatement,
  getVault,
  saveVault,
  deleteVault,
};
