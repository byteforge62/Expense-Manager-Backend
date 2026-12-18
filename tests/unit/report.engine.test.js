require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const PDFDocument = require("pdfkit");
const { NotFoundError } = require("../../src/errors/AppError");
const {
  DETAIL_LIMIT,
  PDF_RECORD_ROWS,
  analyzeReportData,
  buildReport,
  collectRawReportData,
  writePdfReport,
} = require("../../src/services/report.engine");
const IncomeModel = require("../../src/models/IncomeModel");
const ExpenseModel = require("../../src/models/ExpenseModel");
const intelligenceService = require("../../src/modules/financial-intelligence/services/financial-intelligence.service");

jest.mock(
  "../../src/modules/financial-intelligence/services/financial-intelligence.service",
  () => ({
    generateFinancialIntelligence: jest.fn(),
  }),
);

jest.setTimeout(60000);

const sampleIntelligence = {
  financialHealth: {
    score: 80,
    label: "Good",
    components: { savingsRate: { score: 0.8 } },
  },
  metrics: {
    comparison: { totalExpensesChange: 10 },
    obligations: {
      budgetBreakdown: [
        { category: "Food", budget: 4000, spending: 3000, utilization: 0.75 },
      ],
      recurringCommitmentRatio: 0.2,
    },
  },
  anomalies: [
    {
      title: "Big spend",
      reason: "High",
      severity: "high",
      amount: 2000,
      baseline: 500,
      date: "2026-01-05",
    },
  ],
  recommendations: [
    {
      title: "Save more",
      description: "Do it",
      priority: "high",
      nextStep: "Step",
    },
  ],
  dataConfidence: { level: "high", limitations: [] },
};

const sampleRaw = {
  now: new Date("2026-01-15T00:00:00.000Z"),
  incomeTotals: { total: 5000, count: 2 },
  expenseTotals: {
    total: 3000,
    count: 3,
    firstDate: new Date("2025-02-01T00:00:00.000Z"),
    lastDate: new Date("2026-01-10T00:00:00.000Z"),
  },
  monthlyIncome: [{ _id: "2026-01", total: 5000 }],
  monthlyExpense: [{ _id: "2026-01", total: 3000 }],
  categorySpend: [{ name: "Food", amount: 3000, count: 3 }],
  incomeSources: [{ name: "Salary", amount: 5000, count: 2 }],
  largestExpenses: [
    { description: "Rent", amount: 2000, date: "2026-01-01T00:00:00.000Z" },
  ],
  recentExpenses: [
    { _id: "1", description: "Lunch", amount: 100, date: "2026-01-10T00:00:00.000Z" },
  ],
  pendingBills: [
    { name: "Electricity", amount: 500, dueDate: "2026-01-20T00:00:00.000Z" },
  ],
  activeRecurring: [{ type: "EXPENSE", amount: 1000, frequency: "monthly" }],
  portfolio: {
    holdings: [
      {
        kind: "FUND",
        symbol: "118989",
        name: "Index Fund",
        units: 10,
        avgCost: 100,
        invested: 1000,
        currentValue: 1200,
        quote: { price: 120, change: 5, currency: "INR" },
        priceUnavailable: false,
      },
    ],
    totals: { invested: 1000, currentValue: 1200, holdingCount: 1 },
  },
  marketOverview: {
    indices: [
      {
        symbol: "^NSEI",
        label: "NIFTY 50",
        available: true,
        price: 22000,
        changePercent: -1.2,
      },
    ],
    source: "Yahoo Finance",
  },
  intelligence: sampleIntelligence,
};

const renderPdf = (reportData) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 42, bufferPages: true });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    writePdfReport(doc, reportData);
    doc.end();
  });

beforeEach(() => {
  intelligenceService.generateFinancialIntelligence.mockReset();
  intelligenceService.generateFinancialIntelligence.mockResolvedValue(sampleIntelligence);
});

describe("report engine", () => {
  test("analyzes normal data into a complete report", () => {
    const report = analyzeReportData(sampleRaw);

    expect(report.intelligenceAvailable).toBe(true);
    expect(report.summary.totalIncome).toBe(5000);
    expect(report.summary.totalExpense).toBe(3000);
    expect(report.summary.balance).toBe(2000);
    expect(report.summary.savingsRate).toBe(40);
    expect(report.health.score).toBe(80);
    expect(report.health.riskLevel).toBe("low");
    expect(report.categories).toHaveLength(1);
    expect(report.categories[0]).toMatchObject({ name: "Food", amount: 3000 });
    expect(report.incomeSources[0]).toMatchObject({ name: "Salary", amount: 5000 });
    expect(report.budgets[0]).toMatchObject({ category: "Food", status: "ok" });
    expect(report.anomalies).toHaveLength(1);
    expect(report.recommendations).toHaveLength(1);
    expect(report.monthly).toHaveLength(12);
    expect(report.records.latest).toHaveLength(1);
    expect(report.tips.length).toBeGreaterThan(0);
    expect(report.riskRegister.length).toBeGreaterThan(0);
    expect(report.goals.length).toBeGreaterThan(0);
    expect(report.marketRisk.available).toBe(true);
    expect(report.marketRisk.portfolio.currentValue).toBe(1200);
    expect(report.marketRisk.factors.length).toBeGreaterThan(0);
  });

  test("throws NotFoundError for empty data", async () => {
    const userId = new mongoose.Types.ObjectId();

    await expect(collectRawReportData(userId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(collectRawReportData(userId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  test("keeps building the report when intelligence fails", async () => {
    intelligenceService.generateFinancialIntelligence.mockRejectedValue(
      new Error("intelligence unavailable"),
    );

    const userId = new mongoose.Types.ObjectId();
    await IncomeModel.create({ userID: userId, amount: 4200, source: "Salary" });
    await ExpenseModel.create({
      userID: userId,
      amount: 1200,
      description: "Groceries",
    });

    const report = await buildReport(userId);

    expect(report.intelligenceAvailable).toBe(false);
    expect(Number.isFinite(report.health.score)).toBe(true);
    expect(report.summary.totalIncome).toBe(4200);
    expect(report.summary.totalExpense).toBe(1200);
    expect(report.summary.balance).toBe(3000);
    expect(report.health.riskLevel).toBeDefined();
    expect(report.marketRisk.available).toBe(false);
    expect(report.riskRegister.length).toBeGreaterThan(0);
    expect(report.goals.length).toBeGreaterThan(0);
  });

  test("renders a PDF from report data", async () => {
    const report = analyzeReportData(sampleRaw);
    const buffer = await renderPdf(report);

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
  });
});
