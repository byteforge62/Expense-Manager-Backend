const cache = require("../../infrastructure/memory-cache");
const events = require("../../infrastructure/events/event-bus");
const EVENTS = require("../../infrastructure/events/event-names");

/**
 * Short-lived cache for the derived financial-intelligence overview.
 *
 * Building the overview reads six collections (expenses, incomes, budgets,
 * bills, recurring schedules, categories) and runs every analysis engine, while
 * the dashboard requests it more than once per visit. The payload is derived
 * and rebuildable, so a bounded staleness window is safe: financial writes
 * invalidate the user's entry immediately through the outbox events, budget
 * and bill services invalidate on their own writes, and the TTL bounds
 * staleness for anything that bypasses those paths (such as a manual edit).
 *
 * Keys are user scoped, so one user's analysis can never be returned to
 * another. A cache failure only costs a recomputation.
 */

const TTL_MS = Number(process.env.FI_CACHE_TTL_MS) || 30_000;
const KEY_PREFIX = "fi:overview";

const dateKey = (value) => {
  if (!value) {
    return "default";
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
};

const userPrefix = (userId) => `${KEY_PREFIX}:${userId}:`;

const cacheKey = ({ userId, startDate, endDate, now = new Date() }) =>
  [
    userPrefix(userId),
    dateKey(startDate),
    dateKey(endDate),
    now.toISOString().slice(0, 10),
  ].join("");

const getOverview = (params, compute) =>
  cache.getOrSet(cacheKey(params), TTL_MS, () => compute(params));

const invalidateUser = (userId) =>
  userId ? cache.safeInvalidate(userPrefix(userId)) : 0;

/**
 * Financial writes carry `userId`; a missing id only means nothing to drop.
 * Budget and bill writes have no event, so their services call
 * `invalidateUser` directly after the write succeeds.
 */
const invalidateFromEvent = (payload = {}) => {
  const userId = payload.userId || payload.userID;
  invalidateUser(userId ? String(userId) : null);
};

const INVALIDATING_EVENTS = [
  EVENTS.EXPENSE_CREATED,
  EVENTS.EXPENSE_UPDATED,
  EVENTS.EXPENSE_DELETED,
  EVENTS.INCOME_CREATED,
  EVENTS.INCOME_DELETED,
  EVENTS.RECURRING_TRANSACTION_PROCESSED,
  EVENTS.BILL_SETTLED,
];

const register = () => {
  for (const eventName of INVALIDATING_EVENTS) {
    events.register(eventName, invalidateFromEvent, {
      id: `financial-intelligence:${eventName}`,
    });
  }
};

module.exports = {
  getOverview,
  invalidateUser,
  register,
  TTL_MS,
};
