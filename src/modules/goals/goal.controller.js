const { asyncHandler, sendSuccess } = require("../../utils/response");
const goalService = require("./goal.service");

const listGoals = asyncHandler(async (req, res) => {
  const result = await goalService.listGoals(req.user.id);
  return sendSuccess(res, 200, "Goals fetched successfully", result);
});

const createGoal = asyncHandler(async (req, res) => {
  const goal = await goalService.createGoal(req.user.id, req.body);
  return sendSuccess(res, 201, "Goal created successfully", goal);
});

const updateGoal = asyncHandler(async (req, res) => {
  const goal = await goalService.updateGoal(req.params.id, req.user.id, req.body);
  return sendSuccess(res, 200, "Goal updated successfully", goal);
});

const deleteGoal = asyncHandler(async (req, res) => {
  await goalService.deleteGoal(req.params.id, req.user.id);
  return sendSuccess(res, 200, "Goal deleted successfully");
});

module.exports = {
  listGoals,
  createGoal,
  updateGoal,
  deleteGoal,
};
