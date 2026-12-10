// Bank profiles
//
// Each Indian bank names its columns differently and locks its PDF with a
// different password pattern. This table is the single source for the bank
// list, the password hint shown in the UI and the text-based auto-detection.

const AUTO_DETECT = "Auto-Detect / Other Indian Bank";

const BANK_PROFILES = {
  "Bank of Baroda": {
    shortHint: "First 4 letters of name (CAPS) + DDMM",
    hint: "BoB usually uses the first 4 letters of your name in CAPS + DDMM (for example RAHU0104), or your Customer ID.",
    markers: [/BANK\s+OF\s+BARODA/i, /\bBOB\b/i, /BARB0/i],
  },
  "State Bank of India": {
    shortHint: "Last 4 digits of mobile + DDMM, or DOB",
    hint: "SBI usually uses the last 4 digits of your mobile number + DDMM, or your date of birth as DDMMYYYY.",
    markers: [/STATE\s+BANK\s+OF\s+INDIA/i, /\bSBI\b/i, /\bSBIN/i],
  },
  "HDFC Bank": {
    shortHint: "Customer ID, or first 4 letters + DDMM",
    hint: "HDFC usually uses your Customer ID, or the first 4 letters of your name + DDMM.",
    markers: [/HDFC\s+BANK/i, /\bHDFC/i],
  },
  "ICICI Bank": {
    shortHint: "First 4 letters + DDMM, or DOB",
    hint: "ICICI usually uses the first 4 letters of your name + DDMM, or your date of birth.",
    markers: [/ICICI\s+BANK/i, /\bICICI/i],
  },
  "Axis Bank": {
    shortHint: "First 4 letters + DDMM, or Customer ID",
    hint: "Axis usually uses the first 4 letters of your name + DDMM, or your Customer ID.",
    markers: [/AXIS\s+BANK/i, /\bUTIB/i],
  },
  "Kotak Mahindra Bank": {
    shortHint: "CRN, or first 4 letters + DDMM",
    hint: "Kotak usually uses your CRN (Customer Reference Number), or the first 4 letters of your name + DDMM.",
    markers: [/KOTAK\s+MAHINDRA/i, /\bKOTAK\b/i, /\bKKBK/i],
  },
  "Punjab National Bank": {
    shortHint: "First 4 letters + DDMM, or Customer ID",
    hint: "PNB usually uses the first 4 letters of your name + DDMM, or your Customer ID.",
    markers: [/PUNJAB\s+NATIONAL\s+BANK/i, /\bPNB\b/i, /\bPUNB/i],
  },
  "Union Bank of India": {
    shortHint: "First 4 letters + DDMM, or Customer ID",
    hint: "Union Bank usually uses the first 4 letters of your name + DDMM, or your Customer ID.",
    markers: [/UNION\s+BANK\s+OF\s+INDIA/i, /\bUBIN/i],
  },
  "Canara Bank": {
    shortHint: "First 4 letters + DDMM, or Customer ID",
    hint: "Canara Bank usually uses the first 4 letters of your name + DDMM, or your Customer ID.",
    markers: [/CANARA\s+BANK/i, /\bCNRB/i],
  },
  "Yes Bank": {
    shortHint: "First 4 letters + DDMM, or Customer ID",
    hint: "Yes Bank usually uses the first 4 letters of your name + DDMM, or your Customer ID.",
    markers: [/YES\s+BANK/i, /\bYESB/i],
  },
  [AUTO_DETECT]: {
    shortHint: "Name + DDMM, DOB, last 4 digits or Customer ID",
    hint: "Common Indian formats: first 4 letters of your name + DDMM, date of birth as DDMMYYYY, last 4 digits of your account or mobile, or your Customer ID.",
    markers: [],
  },
};

const BANK_NAMES = Object.keys(BANK_PROFILES);

const normalizeBankName = (value) => {
  const text = String(value || "").trim();

  if (!text) return AUTO_DETECT;

  const exact = BANK_NAMES.find(
    (name) => name.toLowerCase() === text.toLowerCase(),
  );

  return exact || text.slice(0, 80);
};

const isAutoDetect = (value) => {
  const text = String(value || "").trim();

  return !text || text.toLowerCase() === AUTO_DETECT.toLowerCase();
};

const profileFor = (bankName) =>
  BANK_PROFILES[normalizeBankName(bankName)] || BANK_PROFILES[AUTO_DETECT];

const passwordHintFor = (bankName) => profileFor(bankName).hint;

const shortPasswordHintFor = (bankName) => profileFor(bankName).shortHint;

/** Reads the bank name out of the statement text, or returns null. */
const detectBankFromText = (text) => {
  const sample = String(text || "").slice(0, 8000);

  if (!sample) return null;

  for (const [name, profile] of Object.entries(BANK_PROFILES)) {
    if (name === AUTO_DETECT) continue;

    if (profile.markers.some((marker) => marker.test(sample))) {
      return name;
    }
  }

  return null;
};

module.exports = {
  AUTO_DETECT,
  BANK_NAMES,
  BANK_PROFILES,
  normalizeBankName,
  isAutoDetect,
  profileFor,
  passwordHintFor,
  shortPasswordHintFor,
  detectBankFromText,
};
