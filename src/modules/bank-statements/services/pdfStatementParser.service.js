const path = require("path");
const { pathToFileURL } = require("url");

const { StatementError } = require("../bankStatement.errors");
const {
  parseStatementDate,
  toIsoDate,
  parseAmount,
  extractReference,
  narrationHasDebitHint,
  narrationHasCreditHint,
} = require("./transactionNormalizer.service");

// PDF statement parser
//
// pdfjs-dist reads the text layer and keeps each glyph run's coordinates.
// Runs that share a baseline become one line, so a wrapped narration and a
// row split across columns are reconstructed before any amount is read.

const LINE_TOLERANCE = 2.5;
const MAX_ROWS = 5000;

// Two decimal places is the statement convention. Requiring them keeps
// reference numbers such as 123456789 out of the amount columns.
const AMOUNT_PATTERN = /-?\d{1,3}(?:,\d{3})*\.\d{1,2}|-?\d+\.\d{1,2}/g;

const TWO_DIGIT_AMOUNT = /^\d{1,2}\.\d{1,2}$/;

const DATE_AT_START =
  /^(\d{2}[/.-]\d{2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4})\b/;

const FOOTER_PATTERN =
  /end of statement|statement of account|computer generated|this is a system|page \d+ of|closing balance|opening balance|total\b|grand total|registered office|ifsc|micr|customer care|please examine/i;

// Many banks print a transaction date and a value date side by side. The
// second one is not part of the narration.
const LEADING_DATE =
  /^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4})\s*/i;

let pdfjsPromise = null;

const loadPdfjs = () => {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  }

  return pdfjsPromise;
};

/** Location of the standard font data shipped with pdfjs, when resolvable. */
const resolveStandardFontDataUrl = () => {
  try {
    const packageDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
    return pathToFileURL(path.join(packageDir, "standard_fonts") + path.sep).href;
  } catch {
    return undefined;
  }
};

/** Maps a pdfjs failure to the two password codes the client understands. */
const classifyPdfError = (error) => {
  const name = error?.name || "";
  const message = String(error?.message || "");

  if (name === "PasswordException" || /password/i.test(message)) {
    const needsPassword =
      error?.code === 1 || /no password|password required/i.test(message);

    return new StatementError(
      needsPassword
        ? "This PDF is password protected. Enter the statement password."
        : "The statement password is not correct.",
      {
        statusCode: 422,
        code: needsPassword ? "PDF_PASSWORD_REQUIRED" : "INVALID_PDF_PASSWORD",
      },
    );
  }

  if (name === "InvalidPDFException" || /invalid pdf/i.test(message)) {
    return new StatementError("This file is not a readable PDF statement.", {
      statusCode: 422,
      code: "INVALID_PDF_FILE",
    });
  }

  return new StatementError("This PDF statement could not be read.", {
    statusCode: 422,
    code: "PDF_PARSE_FAILED",
  });
};

/**
 * Opens the document, decrypting it with `password` when the PDF is locked.
 * No password is ever logged or attached to the thrown error.
 */
const openDocument = async (buffer, password) => {
  const pdfjs = await loadPdfjs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    ...(password ? { password } : {}),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: resolveStandardFontDataUrl(),
    verbosity: 0,
  });

  try {
    return { pdf: await loadingTask.promise, pdfjs };
  } catch (error) {
    throw classifyPdfError(error);
  }
};

/** Groups text runs into visual lines, top to bottom. */
const extractLines = async (page) => {
  const content = await page.getTextContent();
  const buckets = [];

  for (const item of content.items) {
    const text = typeof item.str === "string" ? item.str : "";

    if (!text.trim()) continue;

    const x = item.transform?.[4] ?? 0;
    const y = item.transform?.[5] ?? 0;
    const bucket = buckets.find((row) => Math.abs(row.y - y) <= LINE_TOLERANCE);

    if (bucket) {
      bucket.parts.push({ x, text });
    } else {
      buckets.push({ y, parts: [{ x, text }] });
    }
  }

  return buckets
    .sort((a, b) => b.y - a.y)
    .map((bucket) =>
      bucket.parts
        .sort((a, b) => a.x - b.x)
        .map((part) => part.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
};

const readTrailingAmounts = (text, startIndex) => {
  const matches = [];
  const pattern = new RegExp(AMOUNT_PATTERN.source, "g");
  let match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index < startIndex) continue;

    const raw = match[0];
    const value = parseAmount(raw);

    // "05.04" inside a date or a short decimal in the narration is not money.
    if (TWO_DIGIT_AMOUNT.test(raw) && Math.abs(value) < 10) continue;

    matches.push({ value: Math.abs(value), index: match.index, raw });
  }

  if (matches.length === 0) return { amounts: [], lastIndex: text.length };

  // Only the tail of the line belongs to the money columns.
  const tail = matches.slice(-3);

  return {
    amounts: tail.map((entry) => entry.value),
    lastIndex: tail[tail.length - 1].index + tail[tail.length - 1].raw.length,
  };
};

const stripAmounts = (text, startIndex) => {
  const matches = [];
  const pattern = new RegExp(AMOUNT_PATTERN.source, "g");
  let match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index < startIndex) continue;

    const value = parseAmount(match[0]);

    if (TWO_DIGIT_AMOUNT.test(match[0]) && Math.abs(value) < 10) continue;

    matches.push(match);
  }

  const moneyMatches = matches.slice(-3);
  let result = text;

  for (const entry of moneyMatches.reverse()) {
    result = `${result.slice(0, entry.index)} ${result.slice(entry.index + entry[0].length)}`;
  }

  return result.replace(/\s+/g, " ").trim();
};

const resolveDirection = (numbers, text) => {
  const [withdrawal, deposit, balance] = numbers;

  if (withdrawal > 0 && deposit === 0) {
    return { type: "DEBIT", amount: withdrawal, balance };
  }

  if (deposit > 0 && withdrawal === 0) {
    return { type: "CREDIT", amount: deposit, balance };
  }

  if (withdrawal > 0 && deposit > 0) {
    // Both columns filled: the larger one is the movement, the other a tax or
    // rounding line. Prefer the direction hinted by the narration.
    if (narrationHasCreditHint(text) && !narrationHasDebitHint(text)) {
      return { type: "CREDIT", amount: deposit, balance };
    }

    return { type: "DEBIT", amount: withdrawal, balance };
  }

  return null;
};

/** Turns visual lines into statement rows. */
const parsePdfLines = (lines) => {
  const rows = [];
  let previousBalance = null;

  for (const line of lines) {
    const dateMatch = DATE_AT_START.exec(line);

    if (!dateMatch) {
      const last = rows[rows.length - 1];

      if (
        last &&
        /[A-Za-z]{2}/.test(line) &&
        !FOOTER_PATTERN.test(line) &&
        !/^[*=\-_]{3,}$/.test(line)
      ) {
        last.narration = `${last.narration} ${line}`.trim();
      }

      continue;
    }

    const dateText = dateMatch[1];
    const date = parseStatementDate(dateText);

    if (!date) continue;

    const startIndex = dateMatch[0].length;
    const { amounts, lastIndex } = readTrailingAmounts(line, startIndex);

    if (amounts.length === 0) continue;

    const textAfterDate = line.slice(startIndex);
    const narration = stripAmounts(line.slice(startIndex, lastIndex), 0)
      .replace(/^[\s|,-]+/, "")
      .replace(LEADING_DATE, "")
      .trim();

    let movement = null;

    if (amounts.length >= 3) {
      movement = resolveDirection(amounts.slice(-3), textAfterDate);
    } else if (amounts.length === 1) {
      // A statement without a balance column leaves one trailing amount.
      movement = {
        type:
          narrationHasCreditHint(textAfterDate) &&
          !narrationHasDebitHint(textAfterDate)
            ? "CREDIT"
            : "DEBIT",
        amount: amounts[0],
        balance: null,
      };
    } else if (amounts.length === 2) {
      const [amount, balance] = amounts;
      const balanceMovedDown =
        previousBalance !== null && balance < previousBalance - 0.005;
      const balanceMovedUp =
        previousBalance !== null && balance > previousBalance + 0.005;

      if (narrationHasCreditHint(textAfterDate) && !narrationHasDebitHint(textAfterDate)) {
        movement = { type: "CREDIT", amount, balance };
      } else if (narrationHasDebitHint(textAfterDate)) {
        movement = { type: "DEBIT", amount, balance };
      } else if (balanceMovedUp && !balanceMovedDown) {
        movement = { type: "CREDIT", amount, balance };
      } else {
        movement = { type: "DEBIT", amount, balance };
      }
    }

    if (!movement || !Number.isFinite(movement.amount) || movement.amount <= 0) {
      continue;
    }

    if (Number.isFinite(movement.balance)) {
      previousBalance = movement.balance;
    }

    rows.push({
      date,
      isoDate: toIsoDate(date),
      narration,
      ref: extractReference(narration),
      debit: movement.type === "DEBIT" ? movement.amount : 0,
      credit: movement.type === "CREDIT" ? movement.amount : 0,
      balance: Number.isFinite(movement.balance) ? movement.balance : null,
    });

    if (rows.length > MAX_ROWS) {
      throw new StatementError(
        "This statement has too many rows for one import. Split the PDF and try again.",
        { statusCode: 422, code: "STATEMENT_TOO_LARGE" },
      );
    }
  }

  return rows;
};

const parsePdfStatement = async (buffer, { password = "" } = {}) => {
  const { pdf } = await openDocument(buffer, password);
  const lines = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    lines.push(...(await extractLines(page)));
  }

  const rows = parsePdfLines(lines);

  return {
    rows,
    source: "pdf",
    pageCount: pdf.numPages,
    // Used only to recognise the bank; never returned to the client.
    textSample: lines.slice(0, 60).join("\n").slice(0, 6000),
  };
};

module.exports = {
  parsePdfStatement,
  parsePdfLines,
  classifyPdfError,
};
