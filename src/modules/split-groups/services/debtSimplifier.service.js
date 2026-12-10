// Debt simplification: turn a set of net balances into the smallest useful
// list of payments. All arithmetic runs in integer paise so 0.1 + 0.2 never
// leaves a stray 0.0000000000000004 behind.

const toPaise = (amount) => Math.round(Number(amount || 0) * 100);

const fromPaise = (paise) => Math.round(paise) / 100;

const idOf = (value) => {
  if (value == null) {
    return "";
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "object") {
    // A Mongoose ObjectId is an object without `_id`; it exposes toHexString.
    if (typeof value.toHexString === "function") {
      return value.toHexString();
    }

    return String(value._id ?? value.id ?? value.userId ?? "");
  }

  return String(value);
};

/**
 * Net balance per member, in rupees.
 * net = paid - owed - settlementsPaid + settlementsReceived
 */
const computeNetBalances = ({ members = [], expenses = [], settlements = [] }) => {
  const balances = new Map();

  const add = (userId, paise) => {
    const key = idOf(userId);

    if (!key) {
      return;
    }

    balances.set(key, (balances.get(key) || 0) + paise);
  };

  members.forEach((member) => add(member.userId, 0));

  expenses.forEach((expense) => {
    add(expense.paidBy, toPaise(expense.totalAmount));

    (expense.splits || []).forEach((split) => {
      add(split.userId, -toPaise(split.owedAmount));
    });
  });

  settlements.forEach((settlement) => {
    add(settlement.fromUserId, toPaise(settlement.amount));
    add(settlement.toUserId, -toPaise(settlement.amount));
  });

  return [...balances.entries()].map(([userId, paise]) => ({
    userId,
    netBalance: fromPaise(paise),
  }));
};

/**
 * Greedy cash-flow minimisation.
 *
 * Sort creditors and debtors by size, then repeatedly settle the largest
 * debtor against the largest creditor. Each pass clears at least one side, so
 * the result has at most N-1 edges and is deterministic for equal amounts.
 *
 * @param {Array<{userId: string, netBalance: number}>} members
 * @returns {Array<{fromUser: string, toUser: string, amount: number}>}
 */
const simplifyGroupDebts = (members = []) => {
  const creditors = [];
  const debtors = [];

  members.forEach((member) => {
    const userId = idOf(member?.userId ?? member?.userID ?? member?._id);
    const paise = toPaise(member?.netBalance);

    if (!userId || paise === 0) {
      return;
    }

    if (paise > 0) {
      creditors.push({ userId, paise });
    } else {
      debtors.push({ userId, paise: -paise });
    }
  });

  const bySize = (a, b) => b.paise - a.paise || a.userId.localeCompare(b.userId);

  creditors.sort(bySize);
  debtors.sort(bySize);

  const transfers = [];
  let debtorIndex = 0;
  let creditorIndex = 0;

  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex];
    const creditor = creditors[creditorIndex];
    const paise = Math.min(debtor.paise, creditor.paise);

    if (paise > 0) {
      transfers.push({
        fromUser: debtor.userId,
        toUser: creditor.userId,
        amount: fromPaise(paise),
      });
    }

    debtor.paise -= paise;
    creditor.paise -= paise;

    if (debtor.paise === 0) {
      debtorIndex += 1;
    }

    if (creditor.paise === 0) {
      creditorIndex += 1;
    }
  }

  return transfers;
};

module.exports = {
  computeNetBalances,
  simplifyGroupDebts,
  toPaise,
  fromPaise,
};
