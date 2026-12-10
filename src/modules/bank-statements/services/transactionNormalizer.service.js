const crypto = require("crypto");

// Indian bank narration normalizer
//
// Statements describe the same payment in many shapes:
//   UPI/DR/123456789/ZOMATO/HDFC/4231
//   NEFT CR-HDFC0000123-SALARY APRIL
//   ATM WDL CASH BOB ATM MUMBAI
//   POS 4321XXXXXX1234 AMAZON PAY
// This module turns those strings into a payment mode, a payee, a category
// and a stable hash.

const PAYMENT_MODES = {
  GPAY: "GPay",
  PHONEPE: "PhonePe",
  PAYTM: "Paytm",
  CRED: "CRED",
  UPI: "UPI",
  IMPS: "IMPS",
  NEFT: "NEFT",
  RTGS: "RTGS",
  NACH: "NACH/ECS",
  ATM: "ATM Cash",
  CARD: "POS/Debit Card",
  CHEQUE: "Cheque",
  BANK_TRANSFER: "Bank Transfer",
};

const BANK_CODES = new Set([
  "HDFC", "ICICI", "SBIN", "UTIB", "KKBK", "YESB", "BARB", "CBIN", "PUNB",
  "IOBA", "IDFB", "AXIS", "MAHB", "FDRL", "SIBL", "UCBA", "BDBL", "ORBC",
]);

const NARRATION_KEYWORDS = new Set([
  "UPI", "DR", "CR", "IMPS", "NEFT", "RTGS", "ATM", "POS", "P2P", "P2A",
  "P2M", "BY", "TO", "FROM", "TRF", "TRANSFER", "PAYMENT", "PAY", "SENT",
  "RECEIVED", "REF", "REFNO", "TXN", "MB", "IB", "INB", "ACH", "SI", "ECS",
  "CLG", "CHQ", "MISC", "NA", "WDL", "DEP", "CASH", "ONLINE", "MOBILE",
  "MERCHANT", "PAYEE", "PAYER", "NACH", "CRED", "MANDATE", "AUTOPAY",
  "DEBIT", "CREDIT", "CHEQUE", "CLEARING", "REMARKS", "NARRATION",
]);

const BRAND_CASING = {
  ZOMATO: "Zomato",
  SWIGGY: "Swiggy",
  AMAZON: "Amazon",
  FLIPKART: "Flipkart",
  MYNTRA: "Myntra",
  PAYTM: "Paytm",
  PHONEPE: "PhonePe",
  GPAY: "GPay",
  UBER: "Uber",
  OLA: "Ola",
  IRCTC: "IRCTC",
  JIO: "Jio",
  AIRTEL: "Airtel",
  BESCOM: "BESCOM",
  NETFLIX: "Netflix",
  SPOTIFY: "Spotify",
  ZEPTO: "Zepto",
  BLINKIT: "Blinkit",
  BIGBASKET: "BigBasket",
  DOMINOS: "Domino's",
  KFC: "KFC",
  MCDONALDS: "McDonald's",
};

const CATEGORY_FOOD =
  /ZOMATO|SWIGGY|DOMINOS|PIZZA|KFC|BURGER|RESTAURANT|CAFE|COFFEE|FOOD|EATERY|BAKERY|HOTEL|MCDONALD|DUNKIN|BLINKIT|ZEPTO|BIGBASKET|INSTAMART|GROFERS|SWEET|CANTEEN/;
const CATEGORY_SHOPPING =
  /AMAZON|FLIPKART|MYNTRA|AJIO|MEESHO|NYKAA|TATACLIQ|SNAPDEAL|DECATHLON|IKEA|CROMA|RELIANCE DIGITAL|SHOP|STORE|MALL|LIFESTYLE|WESTSIDE|PANTALOON/;
const CATEGORY_BILLS =
  /AIRTEL|JIO|VODAFONE|VI POSTPAID|BESCOM|ELECTRICITY|WATER BILL|GAS BILL|BROADBAND|RECHARGE|TATA SKY|DTH|INSURANCE|LIC |PREMIUM|POSTPAID|UTILITY|BILLPAY|BILL PAY|FASTAG|CHALLAN|MUNICIPAL/;
const CATEGORY_TRANSFERS =
  /NEFT|IMPS|RTGS|TRANSFER|SELF|TRF|P2A|P2M|CASH WDL|CASH DEP|ATM|CHQ|CHEQUE/;
const CATEGORY_INCOME =
  /SALARY|PAYROLL|INTEREST|REFUND|CASHBACK|REVERSAL|DIVIDEND|REIMBURSEMENT/;

const DEMO = /(^|[^A-Za-z])(CR|CREDIT)([^A-Za-z]|$)/i;
const DEBIT_HINT = /(^|[^A-Za-z])(DR|DEBIT|WDL|WITHDRAWAL)([^A-Za-z]|$)/i;

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

/** Detects the payment rail named in a narration. */
const detectPaymentMode = (narration) => {
  const text = String(narration || "");

  if (/G\s?PAY|GOOGLE\s?PAY|\bTEZ\b/i.test(text)) return PAYMENT_MODES.GPAY;
  if (/PHONE\s?PE/i.test(text)) return PAYMENT_MODES.PHONEPE;
  if (/PAYTM/i.test(text)) return PAYMENT_MODES.PAYTM;
  if (/\bCRED\b/i.test(text)) return PAYMENT_MODES.CRED;
  if (/\bUPI\b|UPI[/-]/i.test(text)) return PAYMENT_MODES.UPI;
  if (/\bIMPS\b/i.test(text)) return PAYMENT_MODES.IMPS;
  if (/\bNEFT\b/i.test(text)) return PAYMENT_MODES.NEFT;
  if (/\bRTGS\b/i.test(text)) return PAYMENT_MODES.RTGS;
  if (/\bNACH\b|\bECS\b|\bACH\b|MANDATE|AUTOPAY|STANDING\s+INSTRUCTION/i.test(text)) {
    return PAYMENT_MODES.NACH;
  }
  if (/\bATM\b|CASH\s?WDL|CASH\s?WITHDRAWAL|\bCDM\b|\bAWB\b/i.test(text)) {
    return PAYMENT_MODES.ATM;
  }
  if (/\bPOS\b|\bECOM\b|\bCARD\b|VISA|MASTERCARD|RUPAY/i.test(text)) {
    return PAYMENT_MODES.CARD;
  }
  if (/\bCHQ\b|\bCHEQUE\b|CLEARING/i.test(text)) return PAYMENT_MODES.CHEQUE;

  return PAYMENT_MODES.BANK_TRANSFER;
};

const titleCase = (value) =>
  String(value || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

const formatBrand = (value) => {
  const words = String(value || "").trim().split(/\s+/);

  return words
    .map((word) => {
      const upper = word.replace(/[^A-Za-z0-9'&.]/g, "").toUpperCase();
      return BRAND_CASING[upper] || titleCase(word);
    })
    .join(" ")
    .trim();
};

const isNoiseWord = (word) => {
  const upper = word.toUpperCase().replace(/[^A-Z0-9']/g, "");

  if (!upper || upper.length < 3) return true;
  if (NARRATION_KEYWORDS.has(upper)) return true;
  if (BANK_CODES.has(upper)) return true;
  if (/^\d+$/.test(upper)) return true;
  if (/^[0-9X*]+$/.test(upper)) return true;
  if (/^[A-Z]{2,5}\d{3,}$/.test(upper)) return true;

  return false;
};

/** Drops rail names, bank codes, masks and reference numbers from a chunk. */
const stripNoiseWords = (segment) =>
  String(segment || "")
    .split(/\s+/)
    .filter((word) => word && !isNoiseWord(word))
    .join(" ")
    .trim();

const isUsefulSegment = (segment) => {
  const raw = stripNoiseWords(segment);

  if (raw.length < 3) return false;
  if (!/[A-Za-z]{3}/.test(raw)) return false;
  if (!/[A-Za-z]{3,}/.test(raw)) return false;

  return true;
};

/** Extracts the payee or merchant name from an Indian bank narration. */
const extractMerchant = (narration) => {
  const text = String(narration || "").trim();

  if (!text) return "";

  if (/^ATM\b|CASH\s?WDL/i.test(text) && !/[A-Za-z]{5,}\s+[A-Za-z]{4,}/.test(text)) {
    return "Cash Withdrawal";
  }

  // Slash, pipe, star and hyphen all separate the fields of an Indian
  // narration: UPI/P2M/123/ZOMATO, UPI-MERCHANT-123-SWIGGY, NEFT*HDFC*SALARY.
  const segments = text
    .split(/[/|*-]/)
    .map((part) => part.trim())
    .filter(Boolean);

  const candidates = segments
    .map(stripNoiseWords)
    .filter(isUsefulSegment);

  if (candidates.length === 0) {
    if (/\bNEFT\b|\bIMPS\b|\bRTGS\b/i.test(text)) {
      return detectPaymentMode(text);
    }
    return "";
  }

  // The payee comes first in an Indian narration; later segments are the
  // bank, the reference and any wrapped continuation text.
  const best = candidates[0];

  return formatBrand(best.replace(/\s{2,}/g, " ")).slice(0, 120);
};

/** Maps a narration to one of FinTrack's import categories. */
const suggestCategory = (narration, merchant, type) => {
  const text = `${merchant || ""} ${narration || ""}`.toUpperCase();

  if (type === "CREDIT" && CATEGORY_INCOME.test(text)) return "Salary/Income";
  if (CATEGORY_FOOD.test(text)) return "Food & Dining";
  if (CATEGORY_SHOPPING.test(text)) return "Shopping";
  if (CATEGORY_BILLS.test(text)) return "Bills & Utilities";
  if (CATEGORY_TRANSFERS.test(text)) return "Transfers";
  if (type === "CREDIT") return "Salary/Income";

  return "Uncategorized";
};

/** Best-effort reference number, used only for de-duplication. */
const extractReference = (narration) => {
  const text = String(narration || "");

  const patterns = [
    /\bUPI[/\s-]+(?:DR|CR)[/\s-]+(\d{6,})/i,
    /\bIMPS[/\s-]+(?:P2A|P2M)?[/\s-]*(\d{6,})/i,
    /\b(?:CHQ|CHEQUE)[/\s-]*(\d{4,10})/i,
    /\b(?:REF|RRN|TXN)[/\s:-]*([A-Z0-9]{6,})/i,
    /\b(\d{9,})\b/,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);

    if (match?.[1]) {
      return match[1].toUpperCase();
    }
  }

  return "";
};

const normalizeText = (value) =>
  String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();

/**
 * Deterministic duplicate key. The client never sends this value: the server
 * recomputes it from the row it is about to save.
 */
const buildImportHash = ({ userId, isoDate, type, amount, ref, narration }) => {
  const reference = normalizeText(ref) || normalizeText(narration).slice(0, 120);
  const amountPart = Number(amount).toFixed(2);

  return crypto
    .createHash("sha256")
    .update(`${userId}|${isoDate}|${type}|${amountPart}|${reference}`)
    .digest("hex");
};

/** Converts a parsed calendar day into a stable UTC date and ISO key. */
const toStatementDate = (year, month, day) => {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }

  const fullYear = year < 100 ? 2000 + year : year;
  const date = new Date(Date.UTC(fullYear, month, day, 12, 0, 0));

  if (
    date.getUTCFullYear() !== fullYear ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
};

const toIsoDate = (date) => {
  const value = date instanceof Date ? date : new Date(date);

  if (Number.isNaN(value.getTime())) return "";

  return value.toISOString().slice(0, 10);
};

/**
 * Parses the date formats Indian statements use: DD/MM/YYYY, DD-MM-YY,
 * DD.MM.YYYY, YYYY-MM-DD and DD-MMM-YYYY.
 */
const parseStatementDate = (value) => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  // Some exports append a time to the date: "01/04/2025 10:30:00".
  const text = String(value ?? "")
    .trim()
    .replace(/\s+\d{1,2}:\d{2}(:\d{2})?\s*(AM|PM)?$/i, "");

  if (!text) return null;

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);

  if (match) {
    return toStatementDate(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(text);

  if (match) {
    return toStatementDate(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  }

  match = /^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2,4})$/.exec(text);

  if (match) {
    const month = MONTHS[match[2].toLowerCase()];

    if (month === undefined) return null;

    return toStatementDate(Number(match[3]), month, Number(match[1]));
  }

  const parsed = new Date(text);

  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/** Reads "1,234.50", "1234.50 Dr", "(500.00)" and "₹ 99" as numbers. */
const parseAmount = (value) => {
  if (value === null || value === undefined) return 0;

  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.abs(value) : 0;
  }

  const text = String(value).trim();

  if (!text || /^-+$/.test(text)) return 0;

  const negative = /^\(.*\)$/.test(text) || /dr\s*$/i.test(text);
  const cleaned = text.replace(/[^0-9.]/g, "");

  if (!cleaned || cleaned === ".") return 0;

  const amount = Number.parseFloat(cleaned);

  if (!Number.isFinite(amount)) return 0;

  return negative ? -Math.abs(amount) : amount;
};

/**
 * Reads a single amount column that carries its own direction, as Axis,
 * ICICI and Kotak exports do: "500.00 Dr", "1,200.00 Cr", "-500.00".
 */
const parseAmountWithDirection = (value) => {
  const text = String(value ?? "").trim();
  const amount = Math.abs(parseAmount(text));

  if (/\bcr\b|cr\s*$/i.test(text)) return { amount, direction: "CREDIT" };
  if (/\bdr\b|dr\s*$/i.test(text)) return { amount, direction: "DEBIT" };
  if (/^\s*-/.test(text)) return { amount, direction: "DEBIT" };

  return { amount, direction: null };
};

const narrationHasDebitHint = (text) => DEBIT_HINT.test(text);
const narrationHasCreditHint = (text) => DEMO.test(text);

module.exports = {
  PAYMENT_MODES,
  detectPaymentMode,
  extractMerchant,
  extractReference,
  suggestCategory,
  buildImportHash,
  parseStatementDate,
  parseAmount,
  parseAmountWithDirection,
  toIsoDate,
  toStatementDate,
  normalizeText,
  narrationHasDebitHint,
  narrationHasCreditHint,
};
