const crypto = require("crypto");
const StatementVaultModel = require("../models/StatementVaultModel");
const {
  normalizeBankName,
  shortPasswordHintFor,
} = require("../bankProfiles");

// AES-256-GCM password vault
//
// The key is derived with scrypt from STATEMENT_VAULT_SECRET, or from
// JWT_SECRET when that variable is absent, so CI and test runs need no extra
// configuration. Nothing is derived at require time: a missing secret only
// fails the call that actually needs to encrypt or decrypt.
//
// One record exists per user and bank, so a user can keep a BoB password, an
// HDFC password and an SBI password at the same time.

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_BYTES = 32;
// A fixed, versioned salt is safe here because the input is a high-entropy
// deployment secret, not a user password.
const KEY_SALT = "fintrack.statement-vault.v1";
const DEFAULT_BANK = "Bank of Baroda";

let cachedKey = null;
let cachedSecret = "";

const readSecret = () => {
  const secret = (
    process.env.STATEMENT_VAULT_SECRET || process.env.JWT_SECRET || ""
  ).trim();

  if (!secret) {
    throw new Error(
      "STATEMENT_VAULT_SECRET or JWT_SECRET must be set to use the statement vault.",
    );
  }

  return secret;
};

const deriveKey = () => {
  const secret = readSecret();

  if (!cachedKey || cachedSecret !== secret) {
    cachedKey = crypto.scryptSync(secret, KEY_SALT, KEY_BYTES);
    cachedSecret = secret;
  }

  return cachedKey;
};

/** Test seam: forget the derived key after the environment changes. */
const resetKeyCache = () => {
  cachedKey = null;
  cachedSecret = "";
};

const normalizeBank = (bankName) => normalizeBankName(bankName || DEFAULT_BANK);

const encryptPassword = (plainPassword) => {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, deriveKey(), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  const ciphertext = Buffer.concat([
    cipher.update(String(plainPassword), "utf8"),
    cipher.final(),
  ]);

  return {
    encryptedPassword: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
};

const decryptPassword = ({ encryptedPassword, iv, authTag }) => {
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    deriveKey(),
    Buffer.from(iv, "base64"),
    { authTagLength: AUTH_TAG_BYTES },
  );

  decipher.setAuthTag(Buffer.from(authTag, "base64"));

  return Buffer.concat([
    decipher.update(Buffer.from(encryptedPassword, "base64")),
    decipher.final(),
  ]).toString("utf8");
};

/** A non-secret label the UI can show, never the password itself. */
const sanitizeHint = (hint, bankName) => {
  const text = String(hint || "").trim().slice(0, 80);

  return text || shortPasswordHintFor(bankName);
};

const publicEntry = (record) => ({
  bankName: record.bankName,
  passwordHint: record.passwordHint || shortPasswordHintFor(record.bankName),
  updatedAt: record.updatedAt || null,
});

/** Public shape of one vault entry: never the password, IV or auth tag. */
const describeVault = async (userID, bankName) => {
  const record = await StatementVaultModel.findOne({
    userID,
    bankName: normalizeBank(bankName),
  })
    .select("bankName passwordHint updatedAt")
    .lean();

  return {
    hasSavedPassword: Boolean(record),
    bankName: record?.bankName || normalizeBank(bankName),
    passwordHint: record
      ? record.passwordHint || shortPasswordHintFor(record.bankName)
      : "",
    updatedAt: record?.updatedAt || null,
  };
};

/** Every saved bank for one user, newest first. */
const listVaults = async (userID) => {
  const records = await StatementVaultModel.find({ userID })
    .select("bankName passwordHint updatedAt")
    .sort({ updatedAt: -1 })
    .lean();

  return records.map(publicEntry);
};

/** Saves or replaces the password for one bank. */
const saveVaultPassword = async (
  userID,
  bankName,
  plainPassword,
  passwordHint = "",
) => {
  const password = String(plainPassword || "");

  if (!password) {
    throw new Error("A statement password is required");
  }

  const bank = normalizeBank(bankName);

  const record = await StatementVaultModel.findOneAndUpdate(
    { userID, bankName: bank },
    {
      $set: {
        ...encryptPassword(password),
        bankName: bank,
        passwordHint: sanitizeHint(passwordHint, bank),
      },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  )
    .select("bankName passwordHint updatedAt")
    .lean();

  return {
    hasSavedPassword: true,
    bankName: record.bankName,
    passwordHint: record.passwordHint,
    updatedAt: record.updatedAt,
  };
};

/** Decrypts the stored password for one bank, or returns null. */
const readVaultPassword = async (userID, bankName) => {
  const record = await StatementVaultModel.findOne({
    userID,
    bankName: normalizeBank(bankName),
  }).select("+encryptedPassword +iv +authTag");

  if (!record) {
    return null;
  }

  try {
    return decryptPassword(record);
  } catch {
    // A rotated secret makes old rows unreadable. Treat that as "no saved
    // password" so the user can type the password and replace the record.
    return null;
  }
};

/**
 * Decrypts every saved password for the cascade. Unreadable rows are skipped,
 * never surfaced.
 */
const listVaultPasswords = async (userID) => {
  const records = await StatementVaultModel.find({ userID }).select(
    "bankName +encryptedPassword +iv +authTag",
  );

  const entries = [];

  for (const record of records) {
    try {
      entries.push({
        bankName: record.bankName,
        password: decryptPassword(record),
      });
    } catch {
      // Skip a row encrypted with an older secret.
    }
  }

  return entries;
};

const deleteVaultPassword = async (userID, bankName) => {
  const bank = normalizeBank(bankName);
  const result = await StatementVaultModel.deleteOne({ userID, bankName: bank });

  return { bankName: bank, deleted: result.deletedCount > 0 };
};

module.exports = {
  DEFAULT_BANK,
  encryptPassword,
  decryptPassword,
  describeVault,
  listVaults,
  saveVaultPassword,
  readVaultPassword,
  listVaultPasswords,
  deleteVaultPassword,
  resetKeyCache,
};
