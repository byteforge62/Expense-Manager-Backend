const BankAccountModel = require("./models/BankAccountModel");
const { ConflictError, NotFoundError } = require("../../errors/AppError");

// Saved bank accounts. The number is masked everywhere it leaves the server.

const maskNumber = (last4) => `•••• ${last4}`;

const toPublic = (account) => ({
  id: String(account._id),
  bankName: account.bankName,
  label: account.label || "",
  last4: account.last4,
  maskedNumber: maskNumber(account.last4),
  createdAt: account.createdAt,
});

const listAccounts = async (userId) => {
  const accounts = await BankAccountModel.find({ userID: userId })
    .sort({ bankName: 1, last4: 1 })
    .lean();

  return accounts.map(toPublic);
};

const addAccount = async (userId, { bankName, last4, label = "" }) => {
  try {
    const account = await BankAccountModel.create({
      userID: userId,
      bankName,
      last4,
      label: label || "",
    });

    return toPublic(account);
  } catch (error) {
    if (error.code === 11000) {
      throw new ConflictError("This account is already saved.");
    }

    throw error;
  }
};

const removeAccount = async (userId, accountId) => {
  const result = await BankAccountModel.deleteOne({
    _id: accountId,
    userID: userId,
  });

  if (result.deletedCount === 0) {
    throw new NotFoundError("Account not found");
  }

  return { deleted: true };
};

/** The account must belong to the caller, or the import is refused. */
const findOwnedAccount = async (userId, accountId) => {
  if (!accountId) {
    return null;
  }

  const account = await BankAccountModel.findOne({
    _id: accountId,
    userID: userId,
  }).lean();

  if (!account) {
    throw new NotFoundError("Account not found");
  }

  return account;
};

module.exports = {
  maskNumber,
  listAccounts,
  addAccount,
  removeAccount,
  findOwnedAccount,
};
