const mongoose = require("mongoose");

// Runs `work(session)` inside a MongoDB transaction. A local single-node
// mongod has no replica set, so the driver refuses to start a transaction
// there; in that case the same work runs once without a session. Every write
// in this module happens at the end of the callback, so the fallback never
// repeats a half-applied change.

const UNSUPPORTED_TRANSACTION =
  /Transaction numbers are only allowed|does not support transactions|replica set|Transaction API/i;

const isUnsupportedTransactionError = (error) =>
  UNSUPPORTED_TRANSACTION.test(String(error?.message || ""));

const runInTransaction = async (work) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      result = await work(session);
    });

    return result;
  } catch (error) {
    if (!isUnsupportedTransactionError(error)) {
      throw error;
    }

    return work(null);
  } finally {
    await session.endSession();
  }
};

module.exports = { runInTransaction, isUnsupportedTransactionError };
