const crypto = require("crypto");

const cache = require("../../infrastructure/cache");

/**
 * Cache for purchase analytics.
 *
 * The summary runs a faceted aggregation over the whole purchase log, and the
 * dashboard asks for it on every load. Purchase writes invalidate the user's
 * entries directly because purchase mutations do not emit domain events.
 */

const PREFIX = "purchases:summary:";
const TTL_MS = Number(process.env.PURCHASE_SUMMARY_CACHE_TTL_MS) || 30_000;

const userPrefix = (userId) => `${PREFIX}${userId}:`;

const filterKey = (filter = {}, options = {}) =>
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        startDate: filter.startDate || null,
        endDate: filter.endDate || null,
        category: filter.category || null,
        merchant: filter.merchant || null,
        status: filter.status || null,
        search: filter.search || null,
        linkedStoresOnly: options.linkedStoresOnly === true,
      }),
    )
    .digest("hex");

const getOrCompute = (userId, filter, options, compute) =>
  cache.getOrSet(
    `${userPrefix(userId)}${filterKey(filter, options)}`,
    TTL_MS,
    compute,
  );

const invalidateUser = (userId) =>
  userId ? cache.safeInvalidate(userPrefix(userId)) : 0;

module.exports = {
  TTL_MS,
  getOrCompute,
  invalidateUser,
};