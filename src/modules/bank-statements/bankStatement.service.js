const CategoryModel = require("../../models/CategoryModel");
const ExpenseService = require("../../services/expense.service");
const IncomeService = require("../../services/income.service");
const { escapeRegex } = require("../../utils/list-query");

const BankStatementTransactionModel = require("./models/BankStatementTransactionModel");
const { StatementError } = require("./bankStatement.errors");
const vault = require("./services/statementVault.service");
const parser = require("./services/statementParser.service");
const normalizer = require("./services/transactionNormalizer.service");

// Bank statement import: parse, preview, confirm
//
// Parse never writes a financial record. Confirm is the only write path, and
// it goes through the existing Expense and Income services so the outbox
// events, audit entries and summary cache invalidations stay identical to a
// manually entered transaction.

const DEFAULT_CATEGORY = "Uncategorized";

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
 * Parses the upload, flags rows already imported, and saves the password to
 * the vault when the user asked for it. Nothing is written to Expense/Income.
 */
const previewStatement = async (
  userId,
  { file, bankName, password, useSavedPassword, savePassword },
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

  let effectivePassword = String(password || "").trim();
  let passwordSource = effectivePassword ? "provided" : "none";

  if (!effectivePassword && useSavedPassword) {
    const saved = await vault.readVaultPassword(userId, bankName);

    if (saved) {
      effectivePassword = saved;
      passwordSource = "vault";
    }
  }

  const parsed = await parser.parseStatementBuffer({
    buffer: file.buffer,
    kind,
    password: effectivePassword,
  });

  if (parsed.rows.length === 0) {
    throw new StatementError(
      "No transactions were found in this statement. Check that it is a Bank of Baroda or standard Indian bank statement.",
      { statusCode: 422, code: "NO_TRANSACTIONS_FOUND" },
    );
  }

  let vaultUpdated = false;

  // Only a password that actually unlocked the document is kept.
  if (savePassword && effectivePassword) {
    await vault.saveVaultPassword(userId, bankName, effectivePassword);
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
    bankName,
    source: parsed.source,
    fileName,
    pageCount: parsed.pageCount || null,
    passwordSource,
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

const writeStatementRow = async (userId, row, { requestId, bankName, fileName }) => {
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
  { transactions, bankName, fileName },
  context = {},
) => {
  let imported = 0;
  let duplicates = 0;
  let failed = 0;

  const errors = [];

  for (const [index, row] of transactions.entries()) {
    try {
      const result = await writeStatementRow(userId, row, {
        requestId: context.requestId,
        bankName,
        fileName,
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

  return {
    imported,
    duplicates,
    failed,
    errors,
    bankName,
    fileName: fileName || null,
  };
};

const getVault = (userId, bankName) => vault.describeVault(userId, bankName);

const saveVault = (userId, bankName, password) =>
  vault.saveVaultPassword(userId, bankName, password);

const deleteVault = (userId, bankName) => vault.deleteVaultPassword(userId, bankName);

module.exports = {
  previewStatement,
  confirmStatement,
  getVault,
  saveVault,
  deleteVault,
  normalizeRow,
  resolveExpenseCategory,
};
