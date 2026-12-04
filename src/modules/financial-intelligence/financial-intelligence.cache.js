const cache = require("../../infrastructure/cache");
const events = require("../../infrastructure/events/event-bus");
const EVENTS = require("../../infrastructure/events/event-names");

// Short-lived cache for the derived financial-intelligence overview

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

// Financial writes carry userId; a missing id only means nothing to drop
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
