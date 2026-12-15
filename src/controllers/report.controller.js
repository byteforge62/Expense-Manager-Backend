const PDFDocument = require("pdfkit");
const { asyncHandler, sendSuccess } = require("../utils/response");
const ReportService = require("../services/report.service");

const generateReport = asyncHandler(async (req, res) => {
  // Resolve and validate every record first. Once `doc.pipe(res)` runs the
  // response headers are committed, so a NotFoundError thrown afterwards could
  // only truncate the download instead of returning a JSON error.
  const data = await ReportService.collectReportData(req.user.id);

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    "attachment; filename=financial-report.pdf"
  );

  // bufferedPageRange lets the engine stamp page numbers on every page.
  const doc = new PDFDocument({ size: "A4", margin: 42, bufferPages: true });

  doc.pipe(res);

  ReportService.writeReport(doc, data);

  doc.end();
});

// Same analysed report the PDF uses, returned as JSON so the page can show
// charts, risk factors and tables before the user downloads the file.
const getReportPreview = asyncHandler(async (req, res) => {
  const report = await ReportService.collectReportData(req.user.id);

  return sendSuccess(res, 200, "Report preview ready", report);
});

module.exports = {
  generateReport,
  getReportPreview,
};
