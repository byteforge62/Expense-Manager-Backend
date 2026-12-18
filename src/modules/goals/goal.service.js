const GoalModel = require("./models/GoalModel");
const { NotFoundError } = require("../../errors/AppError");
const reportCache = require("../../services/report.cache");

// Saved goals use simple rupee targets. Progress comes from the saved amount
// the user records, not from a linked bank account or cash balance.

const round1 = (value) => Math.round(Number(value) * 10) / 10;

const toPublic = (goal) => {
  const targetAmount = Number(goal.targetAmount) || 0;
  const savedAmount = Number(goal.savedAmount) || 0;
  const remainingAmount = Math.max(0, targetAmount - savedAmount);
  const progressPct =
    targetAmount > 0 ? Math.min(100, round1((savedAmount / targetAmount) * 100)) : 0;

  return {
    _id: String(goal._id),
    id: String(goal._id),
    name: goal.name,
    type: goal.type || "SAVINGS",
    targetAmount,
    savedAmount,
    remainingAmount,
    progressPct,
    targetDate: goal.targetDate || null,
    notes: goal.notes || "",
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  };
};

const listGoals = async (userId) => {
  const goals = await GoalModel.find({ userID: userId })
    .sort({ createdAt: -1 })
    .lean();

  return { goals: goals.map(toPublic) };
};

const createGoal = async (userId, payload) => {
  const goal = await GoalModel.create({
    userID: userId,
    name: payload.name,
    type: payload.type || "SAVINGS",
    targetAmount: payload.targetAmount,
    savedAmount: payload.savedAmount ?? 0,
    targetDate: payload.targetDate || null,
    notes: payload.notes || "",
  });

  reportCache.invalidateUser(userId);

  return toPublic(goal);
};

const updateGoal = async (goalId, userId, payload) => {
  const updates = {};

  if (payload.name !== undefined) updates.name = payload.name;
  if (payload.type !== undefined) updates.type = payload.type;
  if (payload.targetAmount !== undefined) updates.targetAmount = payload.targetAmount;
  if (payload.savedAmount !== undefined) updates.savedAmount = payload.savedAmount;
  if (payload.targetDate !== undefined) updates.targetDate = payload.targetDate;
  if (payload.notes !== undefined) updates.notes = payload.notes;

  const goal = await GoalModel.findOneAndUpdate(
    { _id: goalId, userID: userId },
    { $set: updates },
    { new: true, runValidators: true },
  ).lean();

  if (!goal) {
    throw new NotFoundError("Goal not found");
  }

  reportCache.invalidateUser(userId);

  return toPublic(goal);
};

const deleteGoal = async (goalId, userId) => {
  const result = await GoalModel.deleteOne({ _id: goalId, userID: userId });

  if (result.deletedCount === 0) {
    throw new NotFoundError("Goal not found");
  }

  reportCache.invalidateUser(userId);

  return { deleted: true };
};

module.exports = {
  listGoals,
  createGoal,
  updateGoal,
  deleteGoal,
  toPublic,
};
