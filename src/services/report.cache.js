const cache = require("../infrastructure/cache");
const events = require("../infrastructure/events/event-bus");
const EVENTS = require("../infrastructure/events/event-names");

/**
 * Cache for the report dataset.
 *
 * Rendering a PDF is cheap compared with loading and summing every income and
 * expense row for the account, so the collected dataset is cached briefly and
 * dropped on the user's next financial write.
 */

const PREFIX = "report:";
const TTL_MS = Number(process.env.REPORT_CACHE_TTL_MS) || 60_000;

const keyFor = (userId) => `${PREFIX}${userId}:data`;

const getOrCompute = (userId, compute) =>
  cache.getOrSet(keyFor(userId), TTL_MS, compute);

const invalidateUser = (userId) => (userId ? cache.del(keyFor(userId)) : 0);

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
      { id: `report-cache:${eventName}` },
    );
  }
};

module.exports = {
  TTL_MS,
  getOrCompute,
  invalidateUser,
  register,
};