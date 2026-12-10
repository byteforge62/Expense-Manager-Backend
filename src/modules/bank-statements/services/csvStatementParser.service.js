const { Readable } = require("stream");
const csv = require("csv-parser");

const {
  parseStatementDate,
  parseAmount,
  parseAmountWithDirection,
  toIsoDate,
} = require("./transactionNormalizer.service");

// CSV statement parser
//
// Header names differ per bank and per export year. Every header is reduced to
// letters and digits, then matched against the aliases below, so
// "Withdrawal Amount (Dr)" and "Withdrawals" land in the same column.
//
// Two layouts are supported:
//   1. Split columns: Withdrawal (Dr) and Deposit (Cr).
//   2. One amount column plus a Dr/Cr indicator, as Axis, ICICI and Kotak
//      exports use ("500.00 Dr", "1,200.00 Cr").

const HEADER_ALIASES = {
  date: [
    "date", "txndate", "transactiondate", "valuedate", "postingdate",
    "txndatetime", "bookingdate", "dateof transaction", "tradate", "trandate",
  ],
  narration: [
    "narration", "description", "particulars", "transactiondetails",
    "details", "remarks", "transactionremarks", "narrative", "chequeparticulars",
  ],
  ref: [
    "chqrefno", "chqref", "chqno", "chequeno", "chequenumber", "refno",
    "referenceno", "referencenumber", "ref", "instrumentno", "transactionid",
    "refnochequeno", "refnochequenumber",
  ],
  debit: [
    "withdrawal", "withdrawals", "withdrawalamount", "withdrawalamountdr",
    "withdrawalamountinr", "withdrawalamtdr", "withdrawaldr", "debit",
    "debitamount", "dr", "withdrawalamt", "amountdebit", "paidout",
    "amountdebited", "payments",
  ],
  credit: [
    "deposit", "deposits", "depositamount", "depositamountcr",
    "depositamountinr", "depositamtcr", "depositcr", "credit",
    "creditamount", "cr", "depositamt", "amountcredit", "paidin",
    "amountcredited", "receipts",
  ],
  amount: [
    "amount", "transactionamount", "txnamount", "amt", "amountinr",
    "amountrs", "value",
  ],
  indicator: [
    "type", "drcr", "crdr", "transactiontype", "debitcredit",
    "drcrindicator", "drcrflag", "indicator", "crdrflag",
  ],
  balance: [
    "balance", "closingbalance", "runningbalance", "balanceamount",
    "availablebalance", "closingbal", "balanceinr", "bal",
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

/** Reads the Dr/Cr column some banks ship instead of two amount columns. */
const indicatorDirection = (value) => {
  const text = String(value ?? "").trim().toUpperCase();

  if (!text) return null;
  if (/^(CR|C|CREDIT|DEPOSIT|DEP)$/.test(text)) return "CREDIT";
  if (/^(DR|D|DEBIT|WITHDRAWAL|WDL)$/.test(text)) return "DEBIT";
  if (/\bCR\b|CREDIT/.test(text)) return "CREDIT";
  if (/\bDR\b|DEBIT/.test(text)) return "DEBIT";

  return null;
};

const balanceDirection = (balance, previousBalance) => {
  if (!Number.isFinite(balance) || !Number.isFinite(previousBalance)) return null;
  if (balance > previousBalance + 0.005) return "CREDIT";
  if (balance < previousBalance - 0.005) return "DEBIT";

  return null;
};

/** Turns CSV objects into the same row shape the PDF parser produces. */
const parseCsvStatement = async (buffer) => {
  const rawRows = await parseCsvBuffer(buffer);
  const rows = [];
  let previousBalance = null;

  for (const raw of rawRows) {
    if (!rowHasAnyValue(raw)) continue;

    const narration = String(raw.narration ?? "").replace(/\s+/g, " ").trim();
    const date = parseStatementDate(raw.date);

    if (!date) {
      // A wrapped narration line carries text but no date and no money.
      const hasMoney =
        parseAmount(raw.debit) !== 0 ||
        parseAmount(raw.credit) !== 0 ||
        parseAmount(raw.amount) !== 0;

      if (!hasMoney && narration && rows.length > 0) {
        rows[rows.length - 1].narration = `${rows[rows.length - 1].narration} ${narration}`
          .replace(/\s+/g, " ")
          .trim();
      }

      continue;
    }

    let debit = Math.abs(parseAmount(raw.debit));
    let credit = Math.abs(parseAmount(raw.credit));
    const balance = parseAmount(raw.balance);

    if (debit === 0 && credit === 0 && raw.amount !== undefined) {
      const { amount, direction } = parseAmountWithDirection(raw.amount);
      const resolved =
        direction ||
        indicatorDirection(raw.indicator) ||
        balanceDirection(balance, previousBalance) ||
        "DEBIT";

      if (resolved === "CREDIT") credit = amount;
      else debit = amount;
    }

    // Rows without money movement (opening balance, headers, footers).
    if (debit === 0 && credit === 0) continue;

    if (Number.isFinite(balance) && balance !== 0) {
      previousBalance = balance;
    }

    rows.push({
      date,
      isoDate: toIsoDate(date),
      narration: narration || String(raw.ref ?? "").trim(),
      ref: String(raw.ref ?? "").trim(),
      debit,
      credit,
      balance,
    });
  }

  return {
    rows,
    source: "csv",
    textSample: String(buffer || "").slice(0, 3000),
  };
};

module.exports = {
  parseCsvStatement,
  parseCsvBuffer,
  normalizeHeader,
  mapHeaders,
  indicatorDirection,
  HEADER_ALIASES,
};
