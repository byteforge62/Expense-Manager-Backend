const { asyncHandler, sendSuccess } = require("../../utils/response");

const service = require("./services/mailImport.service");
const { MailImportError } = require("./mailImport.errors");

// Mail import endpoints

/** Error bodies carry `code` so the page can explain the failure. */
const sendMailError = (res, req, error) =>
  res.status(error.statusCode || 502).json({
    success: false,
    message: error.message,
    code: error.code || "MAIL_IMPORT_FAILED",
    ...(error.details || {}),
    requestId: req.id,
  });

const replied = (error) => error instanceof MailImportError;

/** Where Google sends the browser back to. */
const frontendBaseUrl = () => {
  const base = String(
    process.env.CLIENT_URL ||
      (process.env.NODE_ENV === "production"
        ? ""
        : "http://localhost:5173"),
  ).trim();

  return base.replace(/\/+$/, "");
};

const redirectToImportPage = (res, params) => {
  const base = frontendBaseUrl();

  if (!base) {
    return res.status(500).json({
      success: false,
      message: "CLIENT_URL must be set to finish the Gmail connection.",
    });
  }

  return res.redirect(
    302,
    `${base}/private/import?${new URLSearchParams(params).toString()}`,
  );
};

const getStatus = asyncHandler(async (req, res) => {
  const status = await service.getStatus(req.user.id);

  return sendSuccess(res, 200, "Mail import status fetched successfully", status);
});

const getAuthUrl = async (req, res, next) => {
  try {
    const result = await service.createAuthUrl(req.user.id);

    return sendSuccess(res, 200, "Gmail sign-in link created", result);
  } catch (error) {
    if (replied(error)) return sendMailError(res, req, error);

    return next(error);
  }
};

/**
 * Google's redirect target. There is no Authorization header here, so the
 * signed `state` is the only identity. The browser then lands on the import
 * page with a status in the query string.
 */
const gmailCallback = async (req, res) => {
  try {
    const result = await service.completeConnection({
      state: req.query?.state,
      code: req.query?.code,
      error: req.query?.error,
    });

    return redirectToImportPage(res, {
      gmail: "connected",
      mailbox: result.email || "",
    });
  } catch (error) {
    return redirectToImportPage(res, {
      gmail: "error",
      code: error instanceof MailImportError ? error.code : "MAIL_IMPORT_FAILED",
    });
  }
};

const disconnect = async (req, res, next) => {
  try {
    const result = await service.disconnect(req.user.id);

    return sendSuccess(res, 200, "Gmail disconnected", result);
  } catch (error) {
    if (replied(error)) return sendMailError(res, req, error);

    return next(error);
  }
};

const getMessages = async (req, res, next) => {
  try {
    const result = await service.listStatementMails(req.user.id, {
      days: req.query?.days,
    });

    return sendSuccess(res, 200, "Statement mails fetched successfully", result);
  } catch (error) {
    if (replied(error)) return sendMailError(res, req, error);

    return next(error);
  }
};

const importMail = async (req, res, next) => {
  try {
    const result = await service.importAttachment(req.user.id, req.body);

    return sendSuccess(res, 200, "Mail attachment parsed successfully", result);
  } catch (error) {
    if (replied(error)) return sendMailError(res, req, error);
    if (error?.code && error?.statusCode) return sendMailError(res, req, error);

    return next(error);
  }
};

const markImported = asyncHandler(async (req, res) => {
  const result = await service.markMailImported(req.user.id, req.body);

  return sendSuccess(res, 200, "Mail marked as imported", result);
});

module.exports = {
  getStatus,
  getAuthUrl,
  gmailCallback,
  disconnect,
  getMessages,
  importMail,
  markImported,
};
