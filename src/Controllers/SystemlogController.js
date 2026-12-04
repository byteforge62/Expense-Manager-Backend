const SystemLog = require("../models/SystemlogModel");
const { asyncHandler } = require("../utiles/response");
const { sendSuccess } = require("../utiles/response");

// Lists audit log entries
const getLogs = asyncHandler(async (req, res) => {
  const logs = await SystemLog.find().sort({ createdAt: -1 }).lean();

  return sendSuccess(res, 200, "Logs fetched successfully", logs);
});

module.exports = {
  getLogs,
};
