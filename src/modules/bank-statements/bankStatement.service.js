const mongoose = require("mongoose");

const CategoryModel = require("../../models/CategoryModel");
const ExpenseService = require("../../services/expense.service");
const IncomeService = require("../../services/income.service");
const { escapeRegex } = require("../../utils/list-query");

const BankStatementTransactionModel = require("./models/BankStatementTransactionModel");
const { StatementError } = require("./bankStatement.errors");
const { NotFoundError } = require("../../errors/AppError");
const bankAccounts = require("../bank-accounts/bankAccount.service");
const {
  markMailImported,
} = require("../mail-import/services/mailImportMark.service");
const logger = require("../../infrastructure/logger");
const vault = require("./services/statementVault.service");
const parser = require("./services/statementParser.service");
const normalizer = require("./services/transactionNormalizer.service");
const {
  buildPasswordCandidates,
} = require("./services/passwordCandidates.service");
const {
  AUTO_DETECT,
  detectBankFromText,
  isAutoDetect,
  normalizeBankName,
  passwordHintFor,
} = require("./bankProfiles");

// Bank statement import: parse, preview, confirm
//
// Parse never writes a financial record. Confirm is the only write path, and
// it goes through the existing Expense and Income services so the outbox
// events, audit entries and summary cache invalidations stay identical to a
// manually entered transaction.

const DEFAULT_CATEGORY = "Uncategorized";
const PASSWORD_CODES = new Set(["PDF_PASSWORD_REQUIRED", "INVALID_PDF_PASSWORD"]);

const isPasswordError = (error) =>
  error instanceof StatementError && PASSWORD_CODES.has(error.code);

const describeFile = (file) => ({
  fileName: String(file?.originalname || "statement").slice(0, 160),
  size: file?.size || 0,
  kind: parser.detectStatementKind({
    buffer: file?.buffer,
    mimetype: file?.mimetype,
    fileName: file?.originalname,
  }),
});

const normalizeRow = (row, userId, index) => {
  const type = row.credit > 0 ? "CREDIT" : "DEBIT";
  const amount = Number((type === "CREDIT" ? row.credit : row.debit).toFixed(2));
  const description = String(row.narration || "").slice(0, 500);
  const merchantOrPayee = normalizer.extractMerchant(description);
  const paymentMode = normalizer.detectPaymentMode(description);
  const reference = row.ref || normalizer.extractReference(description);

  return {
    index,
    date: row.date.toISOString(),
    isoDate: row.isoDate || normalizer.toIsoDate(row.date),
    type,
    amount,
    description,
    reference,
    balance: Number.isFinite(row.balance) ? row.balance : null,
    merchantOrPayee,
    paymentMode,
    suggestedCategory: normalizer.suggestCategory(
      description,
      merchantOrPayee,
      type,
    ),
    importHash: normalizer.buildImportHash({
      userId,
      isoDate: row.isoDate || normalizer.toIsoDate(row.date),
      type,
      amount,
      ref: reference,
      narration: description,
    }),
    isDuplicate: false,
  };
};

/**
 * Opens the document with the first candidate that works. The explicit
 * password, the saved vault password for the bank, other saved vault
 * passwords and profile patterns are tried in that order.
 */
const parseWithPasswordCascade = async ({
  buffer,
  kind,
  candidates,
  sourceOf,
}) => {
  try {
    return {
      parsed: await parser.parseStatementBuffer({ buffer, kind, password: "" }),
      usedPassword: "",
      usedSource: "none",
    };
  } catch (error) {
    if (!isPasswordError(error)) throw error;
  }

  for (const candidate of candidates) {
    try {
      const parsed = await parser.parseStatementBuffer({
        buffer,
        kind,
        password: candidate,
      });

      return {
        parsed,
        usedPassword: candidate,
        usedSource: sourceOf(candidate),
      };
    } catch (error) {
      if (!isPasswordError(error)) throw error;
    }
  }

  return null;
};

/**
 * Parses the upload, flags rows already imported, and saves the password to
 * the vault when the user asked for it. Nothing is written to Expense/Income.
 */
const previewStatement = async (
  userId,
  {
    file,
    bankName,
    password,
    useSavedPassword,
    savePassword,
    firstName,
    dob,
    last4AccountOrMobile,
  },
) => {
  if (!file?.buffer?.length) {
    throw new StatementError("Select a CSV or PDF bank statement to upload.", {
      statusCode: 400,
      code: "STATEMENT_FILE_REQUIRED",
    });
  }

  const { fileName, kind } = describeFile(file);

  if (!kind) {
    throw new StatementError(
      "Upload a CSV or PDF bank statement. CSV must be UTF-8 text and PDF must be a real PDF file.",
      { statusCode: 415, code: "UNSUPPORTED_STATEMENT_FILE" },
    );
  }

  const requestedBank = normalizeBankName(bankName);
  const vaultPasswords = await vault.listVaultPasswords(userId);
  const selectedVault = vaultPasswords.find(
    (entry) => entry.bankName === requestedBank,
  );
  const otherVaults = vaultPasswords.filter(
    (entry) => entry.bankName !== requestedBank,
  );

  let explicitPassword = String(password || "").trim();
  let explicitSource = explicitPassword ? "provided" : "none";

  if (!explicitPassword && useSavedPassword && selectedVault) {
    explicitPassword = selectedVault.password;
    explicitSource = "vault";
  }

  const candidates = buildPasswordCandidates({
    explicitPassword,
    vaultPasswords: [
      selectedVault?.password,
      ...otherVaults.map((entry) => entry.password),
    ].filter(Boolean),
    profile: { firstName, dob, last4AccountOrMobile },
  });

  const sourceOf = (candidate) => {
    if (explicitPassword && candidate === explicitPassword) return explicitSource;
    if (selectedVault?.password === candidate) return "vault";
    if (otherVaults.some((entry) => entry.password === candidate)) {
      return "vault-other";
    }

    return "profile";
  };

  const attempt = await parseWithPasswordCascade({
    buffer: file.buffer,
    kind,
    candidates,
    sourceOf,
  });

  if (!attempt) {
    throw new StatementError(
      "This PDF is password protected. Enter the statement password.",
      {
        statusCode: 422,
        code: "PDF_PASSWORD_REQUIRED",
        bankName: requestedBank,
        commonPatternHint: passwordHintFor(requestedBank),
        reason: explicitPassword ? "INVALID_PASSWORD" : "PASSWORD_REQUIRED",
      },
    );
  }

  const { parsed, usedPassword, usedSource } = attempt;

  if (parsed.rows.length === 0) {
    throw new StatementError(
      "No transactions were found in this statement. Check that it is a Bank of Baroda or standard Indian bank statement.",
      { statusCode: 422, code: "NO_TRANSACTIONS_FOUND" },
    );
  }

  const detectedBankName = detectBankFromText(parsed.textSample);
  const effectiveBank =
    detectedBankName || (isAutoDetect(requestedBank) ? AUTO_DETECT : requestedBank);

  let vaultUpdated = false;

  // Only a password that actually unlocked the document is kept.
  if (savePassword && usedPassword) {
    await vault.saveVaultPassword(userId, effectiveBank, usedPassword);
    vaultUpdated = true;
  }

  const transactions = parsed.rows.map((row, index) =>
    normalizeRow(row, userId, index),
  );

  const hashes = transactions.map((row) => row.importHash);
  const existing = await BankStatementTransactionModel.find({
    userID: userId,
    importHash: { $in: hashes },
  })
    .select("importHash")
    .lean();

  const knownHashes = new Set(existing.map((row) => row.importHash));

  let duplicateCount = 0;
  let totalDebit = 0;
  let totalCredit = 0;

  for (const row of transactions) {
    row.isDuplicate = knownHashes.has(row.importHash);

    if (row.isDuplicate) duplicateCount += 1;

    if (row.type === "DEBIT") totalDebit += row.amount;
    else totalCredit += row.amount;
  }

  const dates = transactions
    .map((row) => row.isoDate)
    .filter(Boolean)
    .sort();

  return {
    transactions,
    summary: {
      rowCount: transactions.length,
      newCount: transactions.length - duplicateCount,
      duplicateCount,
      totalDebit: Number(totalDebit.toFixed(2)),
      totalCredit: Number(totalCredit.toFixed(2)),
      period: {
        from: dates[0] || null,
        to: dates[dates.length - 1] || null,
      },
    },
    vaultUpdated,
    bankName: effectiveBank,
    requestedBankName: requestedBank,
    detectedBankName,
    passwordSource: usedSource,
    commonPatternHint: passwordHintFor(effectiveBank),
    source: parsed.source,
    fileName,
    pageCount: parsed.pageCount || null,
  };
};

const categoryCache = new Map();

const categoryKey = (name) => String(name || "").trim().toLowerCase();

/** Reuses a category with the same name, or creates one for the import. */
const resolveExpenseCategory = async (name) => {
  const clean = String(name || DEFAULT_CATEGORY).trim().slice(0, 80) || DEFAULT_CATEGORY;
  const key = categoryKey(clean);

  if (categoryCache.has(key)) return categoryCache.get(key);

  let category = await CategoryModel.findOne({
    name: { $regex: `^${escapeRegex(clean)}$`, $options: "i" },
    type: "expense",
  })
    .select("_id")
    .lean();

  if (!category) {
    try {
      category = await CategoryModel.create({ name: clean, type: "expense" });
    } catch (error) {
      if (error.code !== 11000) throw error;

      category = await CategoryModel.findOne({ name: clean, type: "expense" })
        .select("_id")
        .lean();
    }
  }

  const id = category ? String(category._id) : null;

  if (id) categoryCache.set(key, id);

  return id;
};

const writeStatementRow = async (
  userId,
  row,
  { requestId, bankName, fileName, account },
) => {
  const isoDate = normalizer.toIsoDate(row.date);

  if (!isoDate) {
    throw new StatementError("A transaction date is missing.", {
      statusCode: 400,
      code: "INVALID_TRANSACTION_DATE",
    });
  }

  const importHash = normalizer.buildImportHash({
    userId,
    isoDate,
    type: row.type,
    amount: row.amount,
    ref: row.ref,
    narration: row.description,
  });

  const description = String(row.description || "").slice(0, 500);

  // The unique index on { userID, importHash } is the real guard: a concurrent
  // or repeated confirm cannot create the same ledger row twice.
  let ledgerRow;

  try {
    ledgerRow = await BankStatementTransactionModel.create({
      userID: userId,
      importHash,
      bankName,
      type: row.type,
      amount: row.amount,
      isoDate,
      description,
      merchantOrPayee: row.merchantOrPayee,
      paymentMode: row.paymentMode,
      categoryName: row.category || row.suggestedCategory,
      sourceFileName: fileName,
      ...(account ? { bankAccountID: account._id } : {}),
    });
  } catch (error) {
    if (error.code === 11000) return { status: "duplicate" };
    throw error;
  }

  try {
    if (row.type === "DEBIT") {
      const categoryID =
        row.categoryID || (await resolveExpenseCategory(row.category || row.suggestedCategory));

      const expense = await ExpenseService.addExpense(
        {
          amount: row.amount,
          date: row.date,
          description,
          ...(categoryID ? { categoryID } : {}),
        },
        userId,
        { requestId },
      );

      await BankStatementTransactionModel.updateOne(
        { _id: ledgerRow._id },
        { $set: { expenseID: expense._id } },
      );

      return { status: "imported" };
    }

    const income = await IncomeService.addIncome(
      {
        amount: row.amount,
        date: row.date,
        source: String(
          row.merchantOrPayee || description || "Bank statement credit",
        ).slice(0, 100),
      },
      userId,
      { requestId },
    );

    await BankStatementTransactionModel.updateOne(
      { _id: ledgerRow._id },
      { $set: { incomeID: income._id } },
    );

    return { status: "imported" };
  } catch (error) {
    // The financial record was not created, so release the duplicate guard.
    await BankStatementTransactionModel.deleteOne({ _id: ledgerRow._id }).catch(() => {});
    throw error;
  }
};

/**
 * Saves the reviewed rows. Duplicate rows are skipped, never saved twice, and
 * one bad row never aborts the rest of the batch.
 */
const confirmStatement = async (
  userId,
  { transactions, bankName, fileName, bankAccountID, sourceMail },
  context = {},
) => {
  let imported = 0;
  let duplicates = 0;
  let failed = 0;

  const errors = [];

  // Refuse an account that belongs to someone else before any row is written.
  const account = await bankAccounts.findOwnedAccount(userId, bankAccountID);

  for (const [index, row] of transactions.entries()) {
    try {
      const result = await writeStatementRow(userId, row, {
        requestId: context.requestId,
        bankName,
        fileName,
        account,
      });

      if (result.status === "duplicate") duplicates += 1;
      else imported += 1;
    } catch (error) {
      failed += 1;
      errors.push({
        index,
        message: error instanceof StatementError ? error.message : "Could not save this transaction",
      });
    }
  }

  // The mark is written here, with the rows, so a closed tab or a lost
  // response cannot leave a saved statement unmarked. A failed mark must not
  // fail the import: the rows are already saved.
  if (imported > 0 && sourceMail) {
    try {
      await markMailImported(userId, {
        messageId: sourceMail.messageId,
        attachmentId: sourceMail.attachmentId,
        fileName: sourceMail.fileName || fileName || "",
      });
    } catch (error) {
      logger.warn("statement.mail_mark_failed", {
        requestId: context.requestId,
        error,
      });
    }
  }

  return {
    imported,
    duplicates,
    failed,
    errors,
    bankName,
    fileName: fileName || null,
    mailMarked: Boolean(imported > 0 && sourceMail),
    bankAccount: account
      ? {
          id: String(account._id),
          bankName: account.bankName,
          maskedNumber: bankAccounts.maskNumber(account.last4),
        }
      : null,
  };
};

const MAX_LEDGER_ROWS = 100;

/** A row names its account, or nothing when it was imported without one. */
const accountOf = (accountId, accountsById) => {
  if (!accountId) return null;

  const account = accountsById.get(String(accountId));

  return account
    ? {
        id: account.id,
        bankName: account.bankName,
        maskedNumber: account.maskedNumber,
      }
    : { id: String(accountId), bankName: "Removed account", maskedNumber: "" };
};

/**
 * The row filter for the list, the count and the totals, so the numbers on
 * screen always match the rows that pass the filters.
 */
const importedRowsFilter = (
  userId,
  { account, type, from, to, search } = {},
) => {
  const filter = { userID: new mongoose.Types.ObjectId(String(userId)) };

  if (account === "none") filter.bankAccountID = null;
  else if (account) filter.bankAccountID = new mongoose.Types.ObjectId(account);

  if (type) filter.type = type;

  if (from || to) {
    filter.isoDate = {
      ...(from ? { $gte: from } : {}),
      ...(to ? { $lte: to } : {}),
    };
  }

  const text = String(search || "").trim();

  if (text) {
    const pattern = new RegExp(escapeRegex(text), "i");

    filter.$or = [
      { description: pattern },
      { merchantOrPayee: pattern },
      { categoryName: pattern },
    ];
  }

  return filter;
};

/**
 * The statement rows the user saved, newest first, with a simple total per
 * saved account. The filters apply to the rows, the count and the totals.
 * Rows imported without an account are grouped as "No account".
 */
const listImportedRows = async (userId, { limit, ...filters } = {}) => {
  const size = Math.min(
    Math.max(Number(limit) || MAX_LEDGER_ROWS, 1),
    MAX_LEDGER_ROWS,
  );
  const filter = importedRowsFilter(userId, filters);

  const [rows, groups, totalRows, accounts] = await Promise.all([
    BankStatementTransactionModel.find(filter)
      .sort({ isoDate: -1, createdAt: -1 })
      .limit(size)
      .lean(),
    BankStatementTransactionModel.aggregate([
      { $match: filter },
      {
        $group: {
          _id: { account: "$bankAccountID", type: "$type" },
          total: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
    ]),
    BankStatementTransactionModel.countDocuments(filter),
    bankAccounts.listAccounts(userId),
  ]);

  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const buckets = new Map();

  for (const group of groups) {
    const id = group._id?.account ? String(group._id.account) : "";
    const bucket = buckets.get(id) || { id, debit: 0, credit: 0, count: 0 };

    if (group._id?.type === "DEBIT") bucket.debit += group.total || 0;
    else bucket.credit += group.total || 0;

    bucket.count += group.count || 0;
    buckets.set(id, bucket);
  }

  const accountTotals = [...buckets.values()]
    .map((bucket) => {
      const account = accountOf(bucket.id, accountsById);

      return {
        account,
        count: bucket.count,
        debit: Number(bucket.debit.toFixed(2)),
        credit: Number(bucket.credit.toFixed(2)),
      };
    })
    .sort((a, b) =>
      `${a.account?.bankName || ""}${a.account?.maskedNumber || ""}`.localeCompare(
        `${b.account?.bankName || ""}${b.account?.maskedNumber || ""}`,
      ),
    );

  return {
    totalRows,
    shown: rows.length,
    limit: size,
    accounts: accountTotals,
    rows: rows.map((row) => ({
      id: String(row._id),
      date: row.isoDate,
      type: row.type,
      amount: row.amount,
      description: row.description || "",
      merchantOrPayee: row.merchantOrPayee || "",
      categoryName: row.categoryName || "",
      bankName: row.bankName || "",
      account: accountOf(row.bankAccountID, accountsById),
    })),
  };
};

/**
 * Names one saved account on the rows that have none, so imports made before
 * accounts existed can still show where they came from. The filters limit
 * the change to the rows the user can see.
 */
const assignAccountToUnassignedRows = async (userId, accountID, filters = {}) => {
  const account = await bankAccounts.findOwnedAccount(userId, accountID);
  const filter = importedRowsFilter(userId, filters);

  filter.bankAccountID = null;

  const result = await BankStatementTransactionModel.updateMany(filter, {
    $set: { bankAccountID: account._id },
  });

  return {
    updated: result.modifiedCount || 0,
    account: {
      id: String(account._id),
      bankName: account.bankName,
      maskedNumber: bankAccounts.maskNumber(account.last4),
    },
  };
};

/**
 * Names one saved account on one row. Older statements can come from
 * different accounts, so each row gets its own answer. A wrong account on a
 * row can also be corrected here.
 */
const assignAccountToRow = async (userId, rowId, accountID) => {
  const account = await bankAccounts.findOwnedAccount(userId, accountID);

  const row = await BankStatementTransactionModel.findOneAndUpdate(
    { _id: rowId, userID: userId },
    { $set: { bankAccountID: account._id } },
    { new: true },
  ).lean();

  if (!row) {
    throw new NotFoundError("Statement row not found");
  }

  return {
    updated: 1,
    account: {
      id: String(account._id),
      bankName: account.bankName,
      maskedNumber: bankAccounts.maskNumber(account.last4),
    },
  };
};

const getVault = (userId) => vault.listVaults(userId);

const saveVault = (userId, bankName, password, passwordHint) =>
  vault.saveVaultPassword(userId, bankName, password, passwordHint);

const deleteVault = (userId, bankName) => vault.deleteVaultPassword(userId, bankName);

module.exports = {
  previewStatement,
  confirmStatement,
  listImportedRows,
  assignAccountToUnassignedRows,
  assignAccountToRow,
  getVault,
  saveVault,
  deleteVault,
  normalizeRow,
  resolveExpenseCategory,
  parseWithPasswordCascade,
};
