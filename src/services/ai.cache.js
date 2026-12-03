const cache = require("../infrastructure/cache");
const events = require("../infrastructure/events/event-bus");
const EVENTS = require("../infrastructure/events/event-names");

/**
 * Cache for the derived AI analyses shown on the dashboard.
 *
 * These calls are the most expensive reads in the application (external model
 * inference), and the same user asking for the same analysis twice within a
 * few minutes should not spend a second request. Financial writes invalidate
 * the user's entries immediately; the TTL bounds staleness for direct edits.
 */

const PREFIX = "ai:";
const TTL_MS = Number(process.env.AI_CACHE_TTL_MS) || 5 * 60_000;

const userPrefix = (userId) => `${PREFIX}${userId}:`;

const getOrCompute = (userId, type, compute) =>
  cache.getOrSet(`${userPrefix(userId)}${type}`, TTL_MS, compute);

const invalidateUser = (userId) =>
  userId ? cache.safeInvalidate(userPrefix(userId)) : 0;

const CACHE_EVENTS = [
  EVENTS.EXPENSE_CREATED,
  EVENTS.EXPENSE_UPDATED,
  EVENTS.EXPENSE_DELETED,
  EVENTS.INCOME_CREATED,
  EVENTS.INCOME_DELETED,
  EVENTS.RECURRING_TRANSACTION_PROCESSED,
];

const register = () => {
  for (const eventName of CACHE_EVENTS) {
    events.register(
      eventName,
      (payload = {}) => invalidateUser(payload.userId),
      { id: `ai-cache:${eventName}` },
    );
  }
};

module.exports = {
  TTL_MS,
  getOrCompute,
  invalidateUser,
  register,
};