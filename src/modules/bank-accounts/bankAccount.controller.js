const { asyncHandler, sendSuccess } = require("../../utils/response");
const service = require("./bankAccount.service");

// Bank account endpoints

const listAccounts = asyncHandler(async (req, res) => {
  const accounts = await service.listAccounts(req.user.id);

  return sendSuccess(res, 200, "Bank accounts fetched successfully", accounts);
});

const addAccount = asyncHandler(async (req, res) => {
  const account = await service.addAccount(req.user.id, req.body);

  return sendSuccess(res, 201, "Bank account saved", account);
});

const removeAccount = asyncHandler(async (req, res) => {
  const result = await service.removeAccount(req.user.id, req.params.id);

  return sendSuccess(res, 200, "Bank account removed", result);
});

module.exports = {
  listAccounts,
  addAccount,
  removeAccount,
};
