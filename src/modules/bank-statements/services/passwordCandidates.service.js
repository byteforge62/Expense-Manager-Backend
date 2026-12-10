// Candidate password cascade
//
// Indian banks lock statement PDFs with predictable patterns. The cascade
// tries, in order: the password typed now, the saved vault password for the
// selected bank, any other saved vault password, then patterns derived from
// the optional profile hints. Candidates live in memory only and are never
// logged or persisted in plaintext.

const MAX_CANDIDATES = 12;
const MAX_PASSWORD_LENGTH = 128;

const onlyDigits = (value) => String(value || "").replace(/\D/g, "");

const onlyLetters = (value) =>
  String(value || "")
    .replace(/[^A-Za-z]/g, "")
    .toUpperCase();

/**
 * Reads a date of birth in DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD or DDMMYYYY
 * form and returns its parts, or null.
 */
const readDob = (value) => {
  const text = String(value || "").trim();

  if (!text) return null;

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);

  if (match) {
    return {
      day: match[3].padStart(2, "0"),
      month: match[2].padStart(2, "0"),
      year: match[1],
    };
  }

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);

  if (match) {
    return {
      day: match[1].padStart(2, "0"),
      month: match[2].padStart(2, "0"),
      year: match[3],
    };
  }

  match = /^(\d{2})(\d{2})(\d{4})$/.exec(text);

  if (match) {
    return { day: match[1], month: match[2], year: match[3] };
  }

  return null;
};

/** Builds the pattern passwords a bank may have used for this person. */
const buildProfilePatterns = ({ firstName, dob, last4AccountOrMobile } = {}) => {
  const patterns = [];
  const name = onlyLetters(firstName);
  const name4 = name.slice(0, 4);
  const dobParts = readDob(dob);
  const digits = onlyDigits(last4AccountOrMobile);
  const last4 = digits.slice(-4);

  if (name4 && dobParts) {
    const ddmm = `${dobParts.day}${dobParts.month}`;

    patterns.push(
      `${name4}${ddmm}`,
      `${name4.toLowerCase()}${ddmm}`,
      `${name4}${dobParts.year}`,
      `${name4}${dobParts.day}${dobParts.month}${dobParts.year}`,
    );
  }

  if (dobParts) {
    const ddmmyyyy = `${dobParts.day}${dobParts.month}${dobParts.year}`;

    patterns.push(ddmmyyyy, `${dobParts.day}${dobParts.month}${dobParts.year.slice(2)}`);
  }

  if (last4 && dobParts) {
    patterns.push(`${last4}${dobParts.day}${dobParts.month}`);
  }

  if (last4) {
    patterns.push(last4);
  }

  return patterns;
};

/**
 * Ordered, de-duplicated candidate list. The caller tries each one until the
 * PDF opens.
 */
const buildPasswordCandidates = ({
  explicitPassword = "",
  vaultPasswords = [],
  profile = {},
} = {}) => {
  const candidates = [];

  const push = (value) => {
    const clean = String(value ?? "").trim();

    if (!clean || clean.length > MAX_PASSWORD_LENGTH) return;
    if (candidates.includes(clean)) return;

    candidates.push(clean);
  };

  push(explicitPassword);
  vaultPasswords.forEach(push);
  buildProfilePatterns(profile).forEach(push);

  return candidates.slice(0, MAX_CANDIDATES);
};

module.exports = {
  MAX_CANDIDATES,
  readDob,
  buildProfilePatterns,
  buildPasswordCandidates,
};
