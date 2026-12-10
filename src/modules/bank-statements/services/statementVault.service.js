const crypto = require("crypto");
const StatementVaultModel = require("../models/StatementVaultModel");

// AES-256-GCM password vault
//
// The key is derived with scrypt from STATEMENT_VAULT_SECRET, or from
// JWT_SECRET when that variable is absent, so CI and test runs need no extra
// configuration. Nothing is derived at require time: a missing secret only
// fails the call that actually needs to encrypt or decrypt.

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

const normalizeBank = (bankName) =>
  String(bankName || DEFAULT_BANK).trim().slice(0, 80) || DEFAULT_BANK;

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

/** Public shape of a vault entry: never the password, IV or auth tag. */
const describeVault = async (userID, bankName) => {
  const record = await StatementVaultModel.findOne({
    userID,
    bankName: normalizeBank(bankName),
  })
    .select("bankName updatedAt")
    .lean();

  return {
    hasSavedPassword: Boolean(record),
    bankName: record?.bankName || normalizeBank(bankName),
    updatedAt: record?.updatedAt || null,
  };
};

/** Saves or replaces the password for one bank. */
const saveVaultPassword = async (userID, bankName, plainPassword) => {
  const password = String(plainPassword || "");

  if (!password) {
    throw new Error("A statement password is required");
  }

  const record = await StatementVaultModel.findOneAndUpdate(
    { userID, bankName: normalizeBank(bankName) },
    {
      $set: {
        ...encryptPassword(password),
        bankName: normalizeBank(bankName),
      },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  )
    .select("bankName updatedAt")
    .lean();

  return {
    hasSavedPassword: true,
    bankName: record.bankName,
    updatedAt: record.updatedAt,
  };
};

/** Decrypts the stored password, or returns null when none is saved. */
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

const deleteVaultPassword = async (userID, bankName) => {
  const result = await StatementVaultModel.deleteOne({
    userID,
    bankName: normalizeBank(bankName),
  });

  return { deleted: result.deletedCount > 0 };
};

module.exports = {
  DEFAULT_BANK,
  encryptPassword,
  decryptPassword,
  describeVault,
  saveVaultPassword,
  readVaultPassword,
  deleteVaultPassword,
  resetKeyCache,
};
