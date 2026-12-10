const { AppError } = require("../../errors/AppError");

// Statement failures carry a stable machine code so the client can prompt for
// a password instead of parsing an English sentence.
class StatementError extends AppError {
  constructor(
    message,
    { statusCode = 422, code = "STATEMENT_PARSE_FAILED", ...details } = {},
  ) {
    super(message, statusCode);
    this.name = "StatementError";
    this.code = code;
    // Extra, non-secret fields the client needs: bankName, pattern hint,
    // reason. Never a password.
    this.details = details;
  }
}

module.exports = { StatementError };
