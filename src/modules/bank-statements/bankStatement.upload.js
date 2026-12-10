const multer = require("multer");

const parser = require("./services/statementParser.service");

// Upload pipeline for statements. Files stay in memory: the buffer is parsed
// and dropped, nothing is written to disk or object storage.

const MAX_FILE_BYTES = 5 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/octet-stream",
]);

const statementUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: 1,
  },
});

/**
 * Enforces the MIME allow-list and then checks the bytes. The magic bytes
 * decide the parser; the declared type must not contradict them.
 */
const validateStatementFile = (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({
      success: false,
      message: "Select a CSV or PDF bank statement to upload.",
      code: "STATEMENT_FILE_REQUIRED",
      requestId: req.id,
    });
  }

  const mimetype = String(req.file.mimetype || "").toLowerCase();
  const fileName = String(req.file.originalname || "");

  if (mimetype && !ALLOWED_MIME_TYPES.has(mimetype)) {
    return res.status(415).json({
      success: false,
      message: "Upload a CSV or PDF bank statement.",
      code: "UNSUPPORTED_STATEMENT_FILE",
      requestId: req.id,
    });
  }

  const kind = parser.detectStatementKind({
    buffer: req.file.buffer,
    mimetype,
    fileName,
  });

  if (!kind) {
    return res.status(415).json({
      success: false,
      message:
        "This file is not a CSV or PDF statement. CSV must be UTF-8 text and PDF must start with %PDF-.",
      code: "UNSUPPORTED_STATEMENT_FILE",
      requestId: req.id,
    });
  }

  if (mimetype === "application/pdf" && kind !== "pdf") {
    return res.status(415).json({
      success: false,
      message: "The uploaded PDF is damaged or is not a PDF file.",
      code: "UNSUPPORTED_STATEMENT_FILE",
      requestId: req.id,
    });
  }

  if (
    ["text/csv", "application/csv", "text/plain"].includes(mimetype) &&
    kind !== "csv"
  ) {
    return res.status(415).json({
      success: false,
      message: "The uploaded CSV is not readable text.",
      code: "UNSUPPORTED_STATEMENT_FILE",
      requestId: req.id,
    });
  }

  req.statementKind = kind;

  return next();
};

module.exports = {
  statementUpload,
  validateStatementFile,
  MAX_FILE_BYTES,
  ALLOWED_MIME_TYPES,
};
