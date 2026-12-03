const cache = require("../../infrastructure/cache");
const events = require("../../infrastructure/events/event-bus");
const EVENTS = require("../../infrastructure/events/event-names");

/**
 * Cache for derived summary reads.
 *
 * Summaries are rebuilt by event consumers, so the cache is dropped whenever a
 * financial event touches the user. Keys include the user id and the full
 * query window, and the TTL bounds staleness for a manual database edit.
 */

const PREFIX = "summaries:";
const TTL_MS = Number(process.env.SUMMARIES_CACHE_TTL_MS) || 30_000;

const userPrefix = (userId) => `${PREFIX}${userId}:`;

const getOrCompute = (userId, suffix, compute) =>
  cache.getOrSet(`${userPrefix(userId)}${suffix}`, TTL_MS, compute);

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
      { id: `summaries-cache:${eventName}` },
    );
  }
};

module.exports = {
  TTL_MS,
  getOrCompute,
  invalidateUser,
  register,
};