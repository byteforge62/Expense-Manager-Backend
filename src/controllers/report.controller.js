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

  const doc = new PDFDocument();

  doc.pipe(res);

  ReportService.writeReport(doc, data);

  doc.end();
});

// Same dataset the PDF uses, returned as JSON so the page can show a preview
// before the user downloads the file.
const getReportPreview = asyncHandler(async (req, res) => {
  const data = await ReportService.collectReportData(req.user.id);
  const expenses = Array.isArray(data.expenses) ? data.expenses : [];
  const totalIncome = Number.isFinite(data.totalIncome) ? data.totalIncome : 0;
  const totalExpense = Number.isFinite(data.totalExpense) ? data.totalExpense : 0;

  return sendSuccess(res, 200, "Report preview ready", {
    generatedAt: new Date().toISOString(),
    totalIncome,
    totalExpense,
    balance: totalIncome - totalExpense,
    expenseCount: Number.isFinite(data.expenseCount) ? data.expenseCount : expenses.length,
    showing: expenses.length,
    detailLimit: ReportService.DETAIL_LIMIT,
    expenses: expenses.map((expense, index) => ({
      id: expense?._id ? String(expense._id) : `${index}`,
      description:
        typeof expense?.description === "string" && expense.description.trim()
          ? expense.description
          : "Expense",
      amount: Number.isFinite(expense?.amount) ? expense.amount : 0,
      date: expense?.date || null,
    })),
  });
});

module.exports = {
  generateReport,
  getReportPreview,
};
