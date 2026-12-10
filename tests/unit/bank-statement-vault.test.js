const crypto = require("crypto");
const mongoose = require("mongoose");

const StatementVaultModel = require("../../src/modules/bank-statements/models/StatementVaultModel");
const vault = require("../../src/modules/bank-statements/services/statementVault.service");

// AES-256-GCM vault: a saved password must round-trip, and the plaintext must
// never be readable without the deployment secret.

describe("Statement password vault", () => {
  const userID = new mongoose.Types.ObjectId();
  const otherUserID = new mongoose.Types.ObjectId();
  const BANK = "Bank of Baroda";
  const ORIGINAL_SECRET = crypto.randomBytes(32).toString("hex");

  beforeAll(() => {
    // The suite must not depend on a deployment-specific vault secret.
    process.env.STATEMENT_VAULT_SECRET = ORIGINAL_SECRET;
    vault.resetKeyCache();
  });

  afterAll(async () => {
    await StatementVaultModel.deleteMany({
      userID: { $in: [userID, otherUserID] },
    });
    delete process.env.STATEMENT_VAULT_SECRET;
    vault.resetKeyCache();
  });

  beforeEach(async () => {
    await StatementVaultModel.deleteMany({
      userID: { $in: [userID, otherUserID] },
    });
  });

  test("encrypts and decrypts a password round-trip", async () => {
    const saved = await vault.saveVaultPassword(userID, BANK, "bob@12345");

    expect(saved.hasSavedPassword).toBe(true);
    expect(saved.bankName).toBe(BANK);
    expect(await vault.readVaultPassword(userID, BANK)).toBe("bob@12345");
  });

  test("stores ciphertext with a unique 12-byte IV, not the password", async () => {
    await vault.saveVaultPassword(userID, BANK, "firstSecret");

    const stored = await StatementVaultModel.findOne({ userID })
      .select("+encryptedPassword +iv +authTag")
      .lean();

    expect(stored.encryptedPassword).not.toMatch(/firstSecret/);
    expect(Buffer.from(stored.iv, "base64")).toHaveLength(12);
    expect(Buffer.from(stored.authTag, "base64")).toHaveLength(16);

    // A saved field is invisible unless it is explicitly selected.
    const projected = await StatementVaultModel.findOne({ userID }).lean();
    expect(projected.encryptedPassword).toBeUndefined();
    expect(projected.iv).toBeUndefined();
    expect(projected.authTag).toBeUndefined();
  });

  test("uses a new IV on every save, so the ciphertext changes", async () => {
    await vault.saveVaultPassword(userID, BANK, "samePassword");
    const first = await StatementVaultModel.findOne({ userID })
      .select("+iv +encryptedPassword")
      .lean();

    await vault.saveVaultPassword(userID, BANK, "samePassword");
    const second = await StatementVaultModel.findOne({ userID })
      .select("+iv +encryptedPassword")
      .lean();

    expect(first.iv).not.toBe(second.iv);
    expect(first.encryptedPassword).not.toBe(second.encryptedPassword);
    expect(await StatementVaultModel.countDocuments({ userID })).toBe(1);
  });

  test("replaces the saved password for the same bank", async () => {
    await vault.saveVaultPassword(userID, BANK, "oldPassword");
    await vault.saveVaultPassword(userID, BANK, "newPassword");

    expect(await vault.readVaultPassword(userID, BANK)).toBe("newPassword");
  });

  test("keeps passwords separate per bank and per user", async () => {
    await vault.saveVaultPassword(userID, BANK, "bobPassword");
    await vault.saveVaultPassword(userID, "HDFC Bank", "hdfcPassword");
    await vault.saveVaultPassword(otherUserID, BANK, "otherPassword");

    expect(await vault.readVaultPassword(userID, BANK)).toBe("bobPassword");
    expect(await vault.readVaultPassword(userID, "HDFC Bank")).toBe("hdfcPassword");
    expect(await vault.readVaultPassword(otherUserID, BANK)).toBe("otherPassword");
  });

  test("describe returns the status only, never a password", async () => {
    await vault.saveVaultPassword(userID, BANK, "secretValue");

    const status = await vault.describeVault(userID, BANK);

    expect(status).toEqual({
      hasSavedPassword: true,
      bankName: BANK,
      passwordHint: expect.any(String),
      updatedAt: expect.any(Date),
    });
    expect(JSON.stringify(status)).not.toMatch(/secretValue/);
  });

  test("lists every saved bank without any password", async () => {
    await vault.saveVaultPassword(userID, BANK, "bobPassword");
    await vault.saveVaultPassword(userID, "HDFC Bank", "hdfcPassword");
    await vault.saveVaultPassword(userID, "State Bank of India", "sbiPassword");

    const entries = await vault.listVaults(userID);

    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => entry.bankName)).toEqual(
      expect.arrayContaining([BANK, "HDFC Bank", "State Bank of India"]),
    );
    expect(entries[0]).toEqual({
      bankName: expect.any(String),
      passwordHint: expect.any(String),
      updatedAt: expect.any(Date),
    });
    expect(JSON.stringify(entries)).not.toMatch(/bobPassword|hdfcPassword|sbiPassword/);
  });

  test("decrypts every saved password for the cascade", async () => {
    await vault.saveVaultPassword(userID, BANK, "bobPassword");
    await vault.saveVaultPassword(userID, "HDFC Bank", "hdfcPassword");

    const entries = await vault.listVaultPasswords(userID);

    expect(entries).toEqual(
      expect.arrayContaining([
        { bankName: BANK, password: "bobPassword" },
        { bankName: "HDFC Bank", password: "hdfcPassword" },
      ]),
    );
  });

  test("keeps a custom password hint and never the password", async () => {
    await vault.saveVaultPassword(userID, BANK, "bobPassword", "Name + DDMM");

    const [entry] = await vault.listVaults(userID);

    expect(entry.passwordHint).toBe("Name + DDMM");
    expect(JSON.stringify(entry)).not.toMatch(/bobPassword/);
  });

  test("a rotated secret makes old rows unreadable instead of leaking", async () => {
    await vault.saveVaultPassword(userID, BANK, "secretValue");

    process.env.STATEMENT_VAULT_SECRET = crypto.randomBytes(32).toString("hex");
    vault.resetKeyCache();

    expect(await vault.readVaultPassword(userID, BANK)).toBeNull();

    process.env.STATEMENT_VAULT_SECRET = ORIGINAL_SECRET;
    vault.resetKeyCache();
    expect(await vault.readVaultPassword(userID, BANK)).toBe("secretValue");
  });

  test("deleting the vault entry removes only that bank", async () => {
    await vault.saveVaultPassword(userID, BANK, "bobPassword");
    await vault.saveVaultPassword(userID, "HDFC Bank", "hdfcPassword");

    const result = await vault.deleteVaultPassword(userID, BANK);

    expect(result).toEqual({ bankName: BANK, deleted: true });
    expect(await vault.readVaultPassword(userID, BANK)).toBeNull();
    expect(await vault.readVaultPassword(userID, "HDFC Bank")).toBe("hdfcPassword");
  });
});
