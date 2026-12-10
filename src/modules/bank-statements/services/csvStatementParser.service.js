const { Readable } = require("stream");
const csv = require("csv-parser");

const {
  parseStatementDate,
  parseAmount,
  toIsoDate,
} = require("./transactionNormalizer.service");

// CSV statement parser
//
// Header names differ per bank and per export year. Every header is reduced to
// letters and digits, then matched against the aliases below, so
// "Withdrawal Amount (Dr)" and "Withdrawals" land in the same column.

const HEADER_ALIASES = {
  date: [
    "date", "txndate", "transactiondate", "valuedate", "postingdate",
    "txndatetime", "bookingdate", "dateof transaction", "tradate",
  ],
  narration: [
    "narration", "description", "particulars", "transactiondetails",
    "details", "remarks", "transactionremarks", "narrative", "chequeparticulars",
  ],
  ref: [
    "chqrefno", "chqref", "chequeno", "chequenumber", "refno", "referenceno",
    "referencenumber", "ref", "instrumentno", "transactionid",
  ],
  debit: [
    "withdrawal", "withdrawals", "withdrawalamount", "withdrawalamountdr",
    "withdrawalamountinr", "withdrawalamtdr", "debit", "debitamount", "dr",
    "withdrawalamt", "amountdebit", "paidout", "amountdebited", "payments",
  ],
  credit: [
    "deposit", "deposits", "depositamount", "depositamountcr",
    "depositamountinr", "depositamtcr", "credit", "creditamount", "cr",
    "depositamt", "amountcredit", "paidin", "amountcredited", "receipts",
  ],
  balance: [
    "balance", "closingbalance", "runningbalance", "balanceamount",
    "availablebalance", "closingbal",
  ],
};

const normalizeHeader = (header) =>
  String(header ?? "")
    .replace(/^\uFEFF/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const buildAliasMap = () => {
  const map = new Map();

  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    for (const alias of aliases) {
      map.set(normalizeHeader(alias), field);
    }
  }

  return map;
};

const ALIAS_MAP = buildAliasMap();

/** Maps one header. Duplicate columns keep only the first match. */
const mapHeaders = ({ header }) => ALIAS_MAP.get(normalizeHeader(header)) || header;

const parseCsvBuffer = (buffer) =>
  new Promise((resolve, reject) => {
    const rows = [];
    const source = String(buffer || "").replace(/^\uFEFF/, "");

    const seenFields = new Set();
    const mapUniqueHeaders = ({ header }) => {
      const field = ALIAS_MAP.get(normalizeHeader(header));

      if (!field) return header;

      // A statement often carries both "Txn Date" and "Value Date". The
      // first column wins; the second is kept out of the parsed object.
      if (seenFields.has(field)) return `ignored_${header}`;

      seenFields.add(field);

      return field;
    };

    Readable.from([source])
      .pipe(
        csv({
          mapHeaders: mapUniqueHeaders,
          mapValues: ({ value }) => (typeof value === "string" ? value.trim() : value),
          relaxColumnCount: true,
          skipLines: 0,
        }),
      )
      .on("data", (row) => rows.push(row))
      .on("end", () => resolve(rows))
      .on("error", reject);
  });

const rowHasAnyValue = (row) =>
  Object.values(row || {}).some((value) => String(value ?? "").trim() !== "");

/** Turns CSV objects into the same row shape the PDF parser produces. */
const parseCsvStatement = async (buffer) => {
  const rawRows = await parseCsvBuffer(buffer);
  const rows = [];

  for (const raw of rawRows) {
    if (!rowHasAnyValue(raw)) continue;

    const date = parseStatementDate(raw.date);

    if (!date) continue;

    const debit = Math.abs(parseAmount(raw.debit));
    const credit = Math.abs(parseAmount(raw.credit));

    // Rows without money movement (opening balance, headers, footers).
    if (debit === 0 && credit === 0) continue;

    const narration = String(raw.narration ?? "").replace(/\s+/g, " ").trim();

    rows.push({
      date,
      isoDate: toIsoDate(date),
      narration: narration || String(raw.ref ?? "").trim(),
      ref: String(raw.ref ?? "").trim(),
      debit,
      credit,
      balance: parseAmount(raw.balance),
    });
  }

  return { rows, source: "csv" };
};

module.exports = {
  parseCsvStatement,
  parseCsvBuffer,
  normalizeHeader,
  mapHeaders,
  HEADER_ALIASES,
};
