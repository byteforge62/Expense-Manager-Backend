const { asyncHandler, sendSuccess } = require("../../utils/response");

const service = require("./services/splitGroup.service");

// Split group endpoints. The actor always comes from the verified token.

const createGroup = asyncHandler(async (req, res) => {
  const group = await service.createGroup(req.user.id, req.body);

  return sendSuccess(res, 201, "Group created", group);
});

const joinGroup = asyncHandler(async (req, res) => {
  const group = await service.joinGroup(req.user.id, req.params.inviteCode);

  return sendSuccess(res, 200, "Joined group", group);
});

const listGroups = asyncHandler(async (req, res) => {
  const groups = await service.listGroups(req.user.id);

  return sendSuccess(res, 200, "Groups fetched", groups);
});

const getGroupDetail = asyncHandler(async (req, res) => {
  const detail = await service.getGroupDetail(req.user.id, req.params.groupId);

  return sendSuccess(res, 200, "Group fetched", detail);
});

const addExpense = asyncHandler(async (req, res) => {
  const expense = await service.addGroupExpense(
    req.user.id,
    req.params.groupId,
    req.body,
  );

  return sendSuccess(res, 201, "Shared expense added", expense);
});

const deleteExpense = asyncHandler(async (req, res) => {
  const result = await service.deleteGroupExpense(
    req.user.id,
    req.params.groupId,
    req.params.expenseId,
  );

  return sendSuccess(res, 200, "Shared expense deleted", result);
});

const settle = asyncHandler(async (req, res) => {
  const settlement = await service.recordSettlement(
    req.user.id,
    req.params.groupId,
    req.body,
  );

  return sendSuccess(res, 201, "Settlement recorded", settlement);
});

module.exports = {
  createGroup,
  joinGroup,
  listGroups,
  getGroupDetail,
  addExpense,
  deleteExpense,
  settle,
};
