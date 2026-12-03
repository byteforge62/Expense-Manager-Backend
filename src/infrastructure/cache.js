const local = require("./memory-cache");
const logger = require("./logger");

/**
 * Shared cache layer.
 *
 * Redis is the L2 cache used across every server instance; the existing bounded
 * in-process cache stays as L1 and as the fallback when REDIS_URL is absent or
 * Redis is temporarily unreachable. Every value is derived and rebuildable, so
 * a cache failure only costs a recomputation, never correctness.
 *
 * Key rules:
 * - keys are namespaced with REDIS_KEY_PREFIX (default fintrack:cache:);
 * - every cached entry has a TTL;
 * - user-scoped keys include the user id, so cross-user reuse is impossible.
 *
 * Tests run without Redis (NODE_ENV=test) and keep using the in-memory cache,
 * so the existing deterministic cache tests do not require a Redis server.
 */

const REDIS_URL = String(process.env.REDIS_URL || "").trim();
const KEY_PREFIX = String(process.env.REDIS_KEY_PREFIX || "fintrack:cache:").trim();
const REDIS_ENABLED =
  Boolean(REDIS_URL) &&
  process.env.NODE_ENV !== "test" &&
  process.env.REDIS_CACHE_DISABLED !== "true";

const DEFAULT_TTL_MS = Number(process.env.CACHE_DEFAULT_TTL_MS) || 30_000;
const RECONNECT_COOLDOWN_MS = 60_000;
const ERROR_LOG_INTERVAL_MS = 60_000;

let client = null;
let connecting = null;
let redisDisabledUntil = 0;
let lastErrorLogAt = 0;

const fullKey = (key) => `${KEY_PREFIX}${key}`;

const logRedisFailure = (operation, error) => {
  const now = Date.now();

  if (now - lastErrorLogAt < ERROR_LOG_INTERVAL_MS) {
    return;
  }

  lastErrorLogAt = now;
  // Never include the URL: it may contain credentials.
  logger.warn("cache.redis_unavailable", {
    operation,
    errorName: error?.name,
    errorCode: error?.code,
  });
};

const loadClient = () => {
  if (!REDIS_ENABLED) {
    return null;
  }

  if (client) {
    return client;
  }

  let createClient;

  try {
    ({ createClient } = require("redis"));
  } catch (error) {
    logRedisFailure("load-client", error);
    redisDisabledUntil = Date.now() + RECONNECT_COOLDOWN_MS;
    return null;
  }

  client = createClient({
    url: REDIS_URL,
    // Fail fast instead of queueing commands when Redis is down; the caller
    // then falls back to MongoDB and the local cache.
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy: (retries) =>
        retries > 5 ? false : Math.min(retries * 200, 2_000),
    },
  });

  client.on("error", (error) => logRedisFailure("client", error));

  return client;
};

const ensureConnected = async () => {
  const active = loadClient();

  if (!active) {
    return null;
  }

  if (active.isReady) {
    return active;
  }

  if (Date.now() < redisDisabledUntil) {
    return null;
  }

  if (!connecting) {
    connecting = active
      .connect()
      .then(() => active)
      .catch((error) => {
        logRedisFailure("connect", error);
        redisDisabledUntil = Date.now() + RECONNECT_COOLDOWN_MS;
        return null;
      })
      .finally(() => {
        connecting = null;
      });
  }

  return connecting;
};

const ignore = (promise, operation) => {
  promise.catch((error) => logRedisFailure(operation, error));
};

const redisGet = async (key) => {
  const active = await ensureConnected();

  if (!active) {
    return undefined;
  }

  const raw = await active.get(fullKey(key));

  if (raw == null) {
    return undefined;
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    logRedisFailure("parse", error);
    await active.del(fullKey(key)).catch(() => {});
    return undefined;
  }
};

const redisSet = async (key, value, ttlMs) => {
  const active = await ensureConnected();

  if (!active) {
    return;
  }

  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    return;
  }

  await active.set(fullKey(key), serialized, {
    PX: Math.max(1, Number(ttlMs) || DEFAULT_TTL_MS),
  });
};

const redisDel = async (key) => {
  const active = await ensureConnected();

  if (!active) {
    return 0;
  }

  return active.del(fullKey(key));
};

const redisDelByPrefix = async (prefix) => {
  const active = await ensureConnected();

  if (!active) {
    return 0;
  }

  let removed = 0;
  const batch = [];

  for await (const key of active.scanIterator({
    MATCH: `${fullKey(prefix)}*`,
    COUNT: 200,
  })) {
    batch.push(key);

    if (batch.length >= 100) {
      removed += await active.del(batch.splice(0, batch.length));
    }
  }

  if (batch.length > 0) {
    removed += await active.del(batch);
  }

  return removed;
};

const redisClear = async () => {
  const active = await ensureConnected();

  if (!active) {
    return 0;
  }

  return redisDelByPrefix("");
};

/** Synchronous L1 read. Kept for callers that already store primitives. */
const get = (key) => local.get(key);

/** Writes L1 immediately and Redis in the background. */
const set = (key, value, ttlMs = DEFAULT_TTL_MS) => {
  local.set(key, value, ttlMs);

  if (REDIS_ENABLED) {
    ignore(redisSet(key, value, ttlMs), "set");
  }
};

/** Deletes from L1 immediately and Redis in the background. */
const del = (key) => {
  const removed = local.del(key);

  if (REDIS_ENABLED) {
    ignore(redisDel(key), "del");
  }

  return removed;
};

/** Deletes matching entries from L1 and Redis; returns the L1 count. */
const delByPrefix = (prefix) => {
  const removed = local.delByPrefix(prefix);

  if (REDIS_ENABLED) {
    ignore(redisDelByPrefix(prefix), "delByPrefix");
  }

  return removed;
};

/** Never throws: a failed invalidation only costs one stale read. */
const safeInvalidate = (prefix) => {
  try {
    return prefix ? delByPrefix(prefix) : 0;
  } catch (error) {
    logRedisFailure("invalidate", error);
    return 0;
  }
};

const clear = () => {
  local.clear();

  if (REDIS_ENABLED) {
    ignore(redisClear(), "clear");
  }
};

const inFlight = new Map();

/**
 * Returns the cached value or computes it once. L1 is checked first, then
 * Redis (so a new instance can reuse another instance's result), then the
 * loader. Concurrent callers share one load. Failed loads are never cached.
 */
const getOrSet = async (key, ttlMs, loader) => {
  const cached = local.get(key);

  if (cached !== undefined) {
    return cached;
  }

  if (inFlight.has(key)) {
    return inFlight.get(key);
  }

  const loading = (async () => {
    if (REDIS_ENABLED) {
      const remote = await redisGet(key).catch((error) => {
        logRedisFailure("get", error);
        return undefined;
      });

      if (remote !== undefined) {
        local.set(key, remote, ttlMs);
        return remote;
      }
    }

    const value = await loader();

    if (value !== undefined) {
      local.set(key, value, ttlMs);

      if (REDIS_ENABLED) {
        ignore(redisSet(key, value, ttlMs), "getOrSet:set");
      }
    }

    return value;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, loading);
  return loading;
};

const getStats = () => ({
  ...local.getStats(),
  redis: {
    enabled: REDIS_ENABLED,
    configured: Boolean(REDIS_URL),
    ready: Boolean(client?.isReady),
    keyPrefix: KEY_PREFIX,
  },
});

const init = async () => {
  if (!REDIS_ENABLED) {
    return { enabled: false, configured: Boolean(REDIS_URL), ready: false };
  }

  const active = await ensureConnected();

  return {
    enabled: true,
    configured: true,
    ready: Boolean(active?.isReady),
  };
};

const close = async () => {
  if (!client) {
    return;
  }

  const active = client;
  client = null;
  connecting = null;

  try {
    if (active.isOpen) {
      await active.quit();
    }
  } catch {
    active.disconnect?.();
  }
};

const isRedisConfigured = () => Boolean(REDIS_URL);
const isRedisReady = () => Boolean(client?.isReady);

module.exports = {
  DEFAULT_TTL_MS,
  get,
  set,
  del,
  delByPrefix,
  safeInvalidate,
  clear,
  getOrSet,
  getStats,
  init,
  close,
  isRedisConfigured,
  isRedisReady,
};