const crypto = require("crypto");

const SplitGroupModel = require("../models/SplitGroupModel");
const SplitExpenseModel = require("../models/SplitExpenseModel");
const SettlementModel = require("../models/SettlementModel");
const ExpenseModel = require("../../../models/ExpenseModel");
const UserModel = require("../../../models/UserModel");
const { NotFoundError, ValidationError } = require("../../../errors/AppError");
const events = require("../../../infrastructure/events/event-bus");
const EVENTS = require("../../../infrastructure/events/event-names");
const { runInTransaction } = require("./transaction.service");
const {
  computeNetBalances,
  simplifyGroupDebts,
  toPaise,
  fromPaise,
} = require("./debtSimplifier.service");

// Group splitting: membership, shared bills, settlements and the simplified
// payment plan. Every write that touches balances runs in one transaction.

const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVITE_LENGTH = 8;

const makeInviteCode = () =>
  Array.from(
    { length: INVITE_LENGTH },
    () => INVITE_ALPHABET[crypto.randomInt(INVITE_ALPHABET.length)],
  ).join("");

const idOf = (value) => {
  if (value == null) {
    return "";
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "object") {
    if (typeof value.toHexString === "function") {
      return value.toHexString();
    }

    return String(value._id ?? value.id ?? value.userId ?? "");
  }

  return String(value);
};

const memberIdsOf = (group) => group.members.map((member) => idOf(member.userId));

// 404, not 403: a stranger must not learn that the group exists.
const loadGroupForMember = async (userId, groupId) => {
  const group = await SplitGroupModel.findOne({
    _id: groupId,
    "members.userId": userId,
  });

  if (!group) {
    throw new NotFoundError("Group not found");
  }

  return group;
};

const readProfile = async (userId) => {
  const user = await UserModel.findById(userId).select("name email").lean();

  return {
    name: user?.name || "Member",
    email: user?.email || "",
  };
};

const adjustBalance = (groupId, memberId, delta, session) =>
  SplitGroupModel.updateOne(
    { _id: groupId, "members.userId": memberId },
    { $inc: { "members.$.netBalance": delta } },
    session ? { session } : {},
  );

const createGroup = async (userId, { name, description }) => {
  const profile = await readProfile(userId);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const group = await SplitGroupModel.create({
        name,
        description: description || "",
        createdBy: userId,
        inviteCode: makeInviteCode(),
        members: [
          {
            userId,
            name: profile.name,
            email: profile.email,
            netBalance: 0,
          },
        ],
      });

      return group;
    } catch (error) {
      if (error?.code !== 11000) {
        throw error;
      }
    }
  }

  throw new ValidationError("Could not create a unique invite code. Try again.");
};

const joinGroup = async (userId, inviteCode) => {
  const code = String(inviteCode || "").trim().toUpperCase();
  const group = await SplitGroupModel.findOne({ inviteCode: code, isArchived: false });

  if (!group) {
    throw new NotFoundError("Group not found");
  }

  if (memberIdsOf(group).includes(idOf(userId))) {
    return group;
  }

  const profile = await readProfile(userId);

  group.members.push({
    userId,
    name: profile.name,
    email: profile.email,
    netBalance: 0,
  });

  await group.save();

  return group;
};

const listGroups = async (userId) => {
  const groups = await SplitGroupModel.find({
    "members.userId": userId,
    isArchived: false,
  })
    .sort({ updatedAt: -1 })
    .lean();

  return groups.map((group) => {
    const me = group.members.find(
      (member) => idOf(member.userId) === idOf(userId),
    );

    return {
      ...group,
      myBalance: Number(me?.netBalance || 0),
      memberCount: group.members.length,
    };
  });
};

const buildSplits = (group, payload) => {
  const memberIds = memberIdsOf(group);
  const totalPaise = toPaise(payload.totalAmount);
  const requested = payload.splits || [];

  const participants = requested.length
    ? requested.map((split) => idOf(split.userId))
    : memberIds;

  participants.forEach((participant) => {
    if (!memberIds.includes(participant)) {
      throw new ValidationError("Every split must belong to a group member");
    }
  });

  if (payload.splitType === "EQUAL") {
    const count = participants.length;

    if (count === 0) {
      throw new ValidationError("A split needs at least one member");
    }

    const base = Math.floor(totalPaise / count);
    const remainder = totalPaise - base * count;

    return participants.map((userId, index) => ({
      userId,
      owedAmount: fromPaise(base + (index < remainder ? 1 : 0)),
      percentage: Number(((100 / count) * 1).toFixed(4)),
    }));
  }

  if (payload.splitType === "EXACT") {
    const sum = requested.reduce(
      (total, split) => total + toPaise(split.owedAmount),
      0,
    );

    if (Math.abs(sum - totalPaise) > 1) {
      throw new ValidationError("Exact splits must add up to the total amount");
    }

    return requested.map((split) => ({
      userId: idOf(split.userId),
      owedAmount: fromPaise(toPaise(split.owedAmount)),
      percentage: totalPaise
        ? Number(((toPaise(split.owedAmount) / totalPaise) * 100).toFixed(4))
        : 0,
    }));
  }

  const percentageSum = requested.reduce(
    (total, split) => total + Number(split.percentage || 0),
    0,
  );

  if (Math.abs(percentageSum - 100) > 0.01) {
    throw new ValidationError("Percentages must add up to 100");
  }

  const splits = requested.map((split) => ({
    userId: idOf(split.userId),
    owedAmount: fromPaise(Math.round((totalPaise * Number(split.percentage)) / 100)),
    percentage: Number(split.percentage),
  }));

  // Rounding can leave a paisa or two unassigned; give it to the first share.
  const assigned = splits.reduce((total, split) => total + toPaise(split.owedAmount), 0);

  if (splits.length > 0 && assigned !== totalPaise) {
    splits[0].owedAmount = fromPaise(toPaise(splits[0].owedAmount) + (totalPaise - assigned));
  }

  return splits;
};

const addGroupExpense = async (userId, groupId, payload) => {
  const group = await loadGroupForMember(userId, groupId);
  const memberIds = memberIdsOf(group);
  const paidBy = idOf(payload.paidBy);

  if (!memberIds.includes(paidBy)) {
    throw new ValidationError("The payer must be a group member");
  }

  const splits = buildSplits(group, payload);
  const myShare = splits.find((split) => split.userId === idOf(userId));
  const shouldSync = payload.syncToPersonal === true && myShare && myShare.owedAmount > 0;

  const { expense, personalExpense } = await runInTransaction(async (session) => {
    const [created] = await SplitExpenseModel.create(
      [
        {
          groupId: group._id,
          title: payload.title,
          category: payload.category || "General",
          totalAmount: fromPaise(toPaise(payload.totalAmount)),
          paidBy,
          splitType: payload.splitType,
          splits,
          date: payload.date || new Date(),
          notes: payload.notes || "",
          createdBy: userId,
        },
      ],
      session ? { session } : {},
    );

    await adjustBalance(group._id, paidBy, toPaise(payload.totalAmount), session);

    for (const split of splits) {
      await adjustBalance(group._id, split.userId, -toPaise(split.owedAmount), session);
    }

    let personal = null;

    if (shouldSync) {
      const [createdPersonal] = await ExpenseModel.create(
        [
          {
            userID: userId,
            amount: myShare.owedAmount,
            date: payload.date || new Date(),
            description: `${payload.title} · group share`,
          },
        ],
        session ? { session } : {},
      );

      personal = createdPersonal;

      await SplitExpenseModel.updateOne(
        { _id: created._id },
        { $set: { personalExpenseId: createdPersonal._id } },
        session ? { session } : {},
      );

      // The caller receives this document, so keep it in step with the write.
      created.personalExpenseId = createdPersonal._id;
    }

    return { expense: created, personalExpense: personal };
  });

  if (personalExpense) {
    await events
      .emit(
        EVENTS.EXPENSE_CREATED,
        {
          userId: String(userId),
          expenseId: String(personalExpense._id),
          amount: personalExpense.amount,
          categoryID: null,
          date: new Date(personalExpense.date).toISOString(),
        },
        { source: "split-groups" },
      )
      .catch(() => {});
  }

  return expense;
};

const deleteGroupExpense = async (userId, groupId, expenseId) => {
  const group = await loadGroupForMember(userId, groupId);
  const expense = await SplitExpenseModel.findOne({
    _id: expenseId,
    groupId: group._id,
  });

  if (!expense) {
    throw new NotFoundError("Shared expense not found");
  }

  await runInTransaction(async (session) => {
    await SplitExpenseModel.deleteOne(
      { _id: expense._id },
      session ? { session } : {},
    );

    await adjustBalance(group._id, expense.paidBy, -toPaise(expense.totalAmount), session);

    for (const split of expense.splits) {
      await adjustBalance(group._id, split.userId, toPaise(split.owedAmount), session);
    }

    if (expense.personalExpenseId) {
      await ExpenseModel.deleteOne(
        { _id: expense.personalExpenseId, userID: userId },
        session ? { session } : {},
      );
    }
  });

  return { deleted: true, expenseId: String(expense._id) };
};

const recordSettlement = async (userId, groupId, payload) => {
  const group = await loadGroupForMember(userId, groupId);
  const memberIds = memberIdsOf(group);
  const fromUserId = idOf(payload.fromUserId);
  const toUserId = idOf(payload.toUserId);

  if (!memberIds.includes(fromUserId) || !memberIds.includes(toUserId)) {
    throw new ValidationError("Both members must belong to the group");
  }

  if (fromUserId === toUserId) {
    throw new ValidationError("A settlement needs two different members");
  }

  if (toPaise(payload.amount) <= 0) {
    throw new ValidationError("Settlement amount must be greater than zero");
  }

  const settlement = await runInTransaction(async (session) => {
    const [created] = await SettlementModel.create(
      [
        {
          groupId: group._id,
          fromUserId,
          toUserId,
          amount: fromPaise(toPaise(payload.amount)),
          paymentMode: payload.paymentMode || "UPI",
          settledAt: payload.settledAt || new Date(),
          recordedBy: userId,
        },
      ],
      session ? { session } : {},
    );

    await adjustBalance(group._id, fromUserId, toPaise(payload.amount), session);
    await adjustBalance(group._id, toUserId, -toPaise(payload.amount), session);

    return created;
  });

  return settlement;
};

const getGroupDetail = async (userId, groupId) => {
  const group = await loadGroupForMember(userId, groupId);

  const [expenses, settlements] = await Promise.all([
    SplitExpenseModel.find({ groupId: group._id })
      .sort({ date: -1, _id: -1 })
      .lean(),
    SettlementModel.find({ groupId: group._id })
      .sort({ settledAt: -1, _id: -1 })
      .lean(),
  ]);

  const balances = computeNetBalances({
    members: group.members,
    expenses,
    settlements,
  });

  const names = new Map(
    group.members.map((member) => [idOf(member.userId), member.name || "Member"]),
  );

  const settlementPlan = simplifyGroupDebts(balances).map((transfer) => ({
    ...transfer,
    fromName: names.get(transfer.fromUser) || "Member",
    toName: names.get(transfer.toUser) || "Member",
  }));

  const myBalance = balances.find(
    (balance) => balance.userId === idOf(userId),
  )?.netBalance || 0;

  return {
    group: {
      ...group.toObject(),
      memberCount: group.members.length,
    },
    expenses,
    settlements,
    balances,
    settlementPlan,
    myBalance,
  };
};

module.exports = {
  createGroup,
  joinGroup,
  listGroups,
  getGroupDetail,
  addGroupExpense,
  deleteGroupExpense,
  recordSettlement,
  buildSplits,
};
