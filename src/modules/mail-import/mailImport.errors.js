const { AppError } = require("../../errors/AppError");

// Mail import failures carry a stable machine code. None of them use 401: the
// client answers a 401 with a token refresh and then a logout, and a Google
// problem must not sign the user out of FinTrack.
class MailImportError extends AppError {
  constructor(
    message,
    { statusCode = 502, code = "MAIL_IMPORT_FAILED", ...details } = {},
  ) {
    super(message, statusCode);
    this.name = "MailImportError";
    this.code = code;
    // Non-secret fields the client can show: provider, reason.
    this.details = details;
  }
}

module.exports = { MailImportError };
