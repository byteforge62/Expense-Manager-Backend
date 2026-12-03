const cache = require("../../infrastructure/cache");
const events = require("../../infrastructure/events/event-bus");
const EVENTS = require("../../infrastructure/events/event-names");

/**
 * Cache for generated forecasts.
 *
 * A forecast reads 90 days of transactions plus recurring schedules and bills,
 * so two dashboard loads within a minute should share one calculation. The
 * integration tests write directly to MongoDB and assert the next request
 * reflects the change, so caching is skipped under NODE_ENV=test; production
 * writes invalidate through the event handlers below.
 */

const PREFIX = "forecast:";
const TTL_MS = Number(process.env.FORECAST_CACHE_TTL_MS) || 60_000;
const CACHE_ENABLED = process.env.NODE_ENV !== "test";

const userPrefix = (userId) => `${PREFIX}${userId}:`;

const getOrCompute = (userId, { openingCash, horizonMonths }, compute) => {
  if (!CACHE_ENABLED) {
    return compute();
  }

  const bucket = new Date().toISOString().slice(0, 13);

  return cache.getOrSet(
    `${userPrefix(userId)}${openingCash}:${horizonMonths}:${bucket}`,
    TTL_MS,
    compute,
  );
};

const invalidateUser = (userId) =>
  userId ? cache.safeInvalidate(userPrefix(userId)) : 0;

const CACHE_EVENTS = [
  EVENTS.EXPENSE_CREATED,
  EVENTS.EXPENSE_UPDATED,
  EVENTS.EXPENSE_DELETED,
  EVENTS.INCOME_CREATED,
  EVENTS.INCOME_DELETED,
  EVENTS.RECURRING_TRANSACTION_PROCESSED,
  EVENTS.BILL_SETTLED,
];

const register = () => {
  for (const eventName of CACHE_EVENTS) {
    events.register(
      eventName,
      (payload = {}) => invalidateUser(payload.userId),
      { id: `forecast-cache:${eventName}` },
    );
  }
};

module.exports = {
  TTL_MS,
  getOrCompute,
  invalidateUser,
  register,
};