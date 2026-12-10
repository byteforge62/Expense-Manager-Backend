const path = require("path");

const { StatementError } = require("../bankStatement.errors");
const { parsePdfStatement } = require("./pdfStatementParser.service");
const { parseCsvStatement } = require("./csvStatementParser.service");

// Statement format detection and dispatch
//
// The declared MIME type is only a hint: browsers send text/plain or
// application/octet-stream for a .csv often enough that the bytes decide.

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");

const isPdfBuffer = (buffer) =>
  Buffer.isBuffer(buffer) &&
  buffer.length >= PDF_MAGIC.length &&
  buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);

/** Strict UTF-8 text check: no NUL bytes and no replacement characters. */
const isPlainTextBuffer = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  if (buffer.includes(0)) return false;

  const text = buffer.toString("utf8");

  if (text.includes("\uFFFD")) return false;

  return /[\w]/.test(text) && (text.includes(",") || text.includes("\n") || text.includes("\t"));
};

const detectStatementKind = ({ buffer, mimetype = "", fileName = "" }) => {
  if (isPdfBuffer(buffer)) return "pdf";

  if (isPlainTextBuffer(buffer)) return "csv";

  if (String(mimetype).toLowerCase() === "application/pdf") return "pdf";
  if (path.extname(String(fileName)).toLowerCase() === ".pdf") return "pdf";

  return null;
};

const isPdfFile = ({ buffer, mimetype = "", fileName = "" }) =>
  detectStatementKind({ buffer, mimetype, fileName }) === "pdf";

const isCsvFile = ({ buffer, mimetype = "", fileName = "" }) =>
  detectStatementKind({ buffer, mimetype, fileName }) === "csv";

/**
 * Parses an uploaded statement. `password` unlocks an encrypted PDF; CSVs
 * ignore it.
 */
const parseStatementBuffer = async ({ buffer, kind, password = "" }) => {
  if (kind === "csv") {
    try {
      return await parseCsvStatement(buffer);
    } catch {
      throw new StatementError("This CSV statement could not be read.", {
        statusCode: 422,
        code: "CSV_PARSE_FAILED",
      });
    }
  }

  if (kind === "pdf") {
    return parsePdfStatement(buffer, { password });
  }

  throw new StatementError(
    "Upload a CSV or PDF bank statement. CSV must be UTF-8 text and PDF must be a real PDF file.",
    { statusCode: 415, code: "UNSUPPORTED_STATEMENT_FILE" },
  );
};

module.exports = {
  detectStatementKind,
  isPdfFile,
  isCsvFile,
  parseStatementBuffer,
  isPlainTextBuffer,
  isPdfBuffer,
};
