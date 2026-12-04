const SystemLogModel = require("../models/SystemlogModel");
const logger = require("./logger");

// Audit trail for financial mutations
const record = async ({ userID, action, description, requestId, metadata }) => {
  if (!userID || !action) {
    return;
  }

  try {
    await SystemLogModel.create({
      user: userID,
      action,
      description,
      metadata: { ...metadata, requestId },
    });
  } catch (error) {
    logger.warn("audit.write_failed", { action, requestId, error });
  }
};

module.exports = { record };
