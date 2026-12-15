const reportCache = require("./report.cache");
const {
  DETAIL_LIMIT,
  buildReport,
  writePdfReport,
} = require("./report.engine");

// Collects the analysed report once per user and cache window.
const collectReportData = async (userId) =>
  reportCache.getOrCompute(userId, () => buildReport(userId));

/** Renders an analysed report into the PDF document. */
const writeReport = (doc, data) => writePdfReport(doc, data);

// Collect-then-render in one call
const generateReport = async (doc, userId) => {
  const data = await collectReportData(userId);

  writeReport(doc, data);

  return data;
};

module.exports = {
  DETAIL_LIMIT,
  collectReportData,
  writeReport,
  generateReport,
};
