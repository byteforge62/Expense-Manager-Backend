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
  forecast: {
    forecastPeriod: {
      horizonMonths: 3,
      startDate: "2026-01-15T00:00:00.000Z",
      endDate: "2026-04-01T00:00:00.000Z",
    },
    openingCash: 0,
    historicalDailyBaseline: { income: 50, expenses: 30, netCashFlow: 20 },
    dataConfidence: { level: "MEDIUM", explanation: "Some history." },
    warnings: ["Pending bills are included as future commitments."],
    scenarios: {
      expected: {
        description: "Expected case",
        totalIncome: 15000,
        totalExpenses: 9000,
        netCashFlow: 6000,
        closingBalance: 6000,
        monthly: [
          { month: "2026-01", totalIncome: 5000, totalExpenses: 3000, netCashFlow: 2000, closingBalance: 2000 },
          { month: "2026-02", totalIncome: 5000, totalExpenses: 3000, netCashFlow: 2000, closingBalance: 4000 },
          { month: "2026-03", totalIncome: 5000, totalExpenses: 3000, netCashFlow: 2000, closingBalance: 6000 },
        ],
      },
      best: {
        description: "Best case",
        totalIncome: 18000,
        totalExpenses: 9000,
        netCashFlow: 9000,
        closingBalance: 9000,
        monthly: [
          { month: "2026-01", totalIncome: 6000, totalExpenses: 3000, netCashFlow: 3000, closingBalance: 3000 },
          { month: "2026-02", totalIncome: 6000, totalExpenses: 3000, netCashFlow: 3000, closingBalance: 6000 },
          { month: "2026-03", totalIncome: 6000, totalExpenses: 3000, netCashFlow: 3000, closingBalance: 9000 },
        ],
      },
      worst: {
        description: "Worst case",
        totalIncome: 12000,
        totalExpenses: 12000,
        netCashFlow: 0,
        closingBalance: 0,
        monthly: [
          { month: "2026-01", totalIncome: 4000, totalExpenses: 4000, netCashFlow: 0, closingBalance: 0 },
          { month: "2026-02", totalIncome: 4000, totalExpenses: 4000, netCashFlow: 0, closingBalance: 0 },
          { month: "2026-03", totalIncome: 4000, totalExpenses: 4000, netCashFlow: 0, closingBalance: 0 },
        ],
      },
    },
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
    expect(report.cashFlowOutlook.available).toBe(true);
    expect(report.cashFlowOutlook.expected.totalIncome).toBe(15000);
    expect(report.cashFlowOutlook.expected.totalExpenses).toBe(9000);
    expect(report.cashFlowOutlook.risks[0].level).toBe("low");
  });

  test("flags a projected negative balance in the expected outlook", () => {
    const report = analyzeReportData({
      ...sampleRaw,
      forecast: {
        ...sampleRaw.forecast,
        scenarios: {
          ...sampleRaw.forecast.scenarios,
          expected: {
            description: "Expected case",
            totalIncome: 5000,
            totalExpenses: 8000,
            netCashFlow: -3000,
            closingBalance: -3000,
            monthly: [
              { month: "2026-01", totalIncome: 2000, totalExpenses: 4000, netCashFlow: -2000, closingBalance: -2000 },
              { month: "2026-02", totalIncome: 2000, totalExpenses: 2000, netCashFlow: 0, closingBalance: -2000 },
              { month: "2026-03", totalIncome: 1000, totalExpenses: 2000, netCashFlow: -1000, closingBalance: -3000 },
            ],
          },
          worst: {
            ...sampleRaw.forecast.scenarios.worst,
            closingBalance: -5000,
            monthly: [
              { month: "2026-01", totalIncome: 1000, totalExpenses: 4000, netCashFlow: -3000, closingBalance: -3000 },
              { month: "2026-02", totalIncome: 1000, totalExpenses: 2000, netCashFlow: -1000, closingBalance: -4000 },
              { month: "2026-03", totalIncome: 1000, totalExpenses: 2000, netCashFlow: -1000, closingBalance: -5000 },
            ],
          },
        },
      },
    });

    expect(report.cashFlowOutlook.level).toBe("high");
    expect(report.cashFlowOutlook.risks[0]).toMatchObject({ level: "high" });
    expect(report.cashFlowOutlook.risks[0].title).toContain("3 of 3");
    expect(report.cashFlowOutlook.risks[0].detail).toContain("-INR 3,000");
    expect(report.tips.some((tip) => tip.includes("above projected income"))).toBe(true);
  });

  test("flags worst-case negative balance when the expected case is positive", () => {
    const report = analyzeReportData({
      ...sampleRaw,
      forecast: {
        ...sampleRaw.forecast,
        scenarios: {
          ...sampleRaw.forecast.scenarios,
          worst: {
            ...sampleRaw.forecast.scenarios.worst,
            closingBalance: -1000,
            monthly: [
              { month: "2026-01", totalIncome: 3000, totalExpenses: 3000, netCashFlow: 0, closingBalance: 0 },
              { month: "2026-02", totalIncome: 2000, totalExpenses: 3000, netCashFlow: -1000, closingBalance: -1000 },
              { month: "2026-03", totalIncome: 3000, totalExpenses: 3000, netCashFlow: 0, closingBalance: -1000 },
            ],
          },
        },
      },
    });

    expect(report.cashFlowOutlook.level).toBe("medium");
    expect(report.cashFlowOutlook.risks[0]).toMatchObject({ level: "medium" });
    expect(report.cashFlowOutlook.risks[0].title).toContain("Worst-case");
  });

  test("reports a missing cash-flow outlook when forecast data is unavailable", () => {
    const report = analyzeReportData({ ...sampleRaw, forecast: null });

    expect(report.cashFlowOutlook.available).toBe(false);
    expect(report.cashFlowOutlook.level).toBe("unknown");
    expect(report.cashFlowOutlook.summary).toContain("could not be generated");
    expect(report.cashFlowOutlook.dataNotes[0]).toContain("does not store your cash balance");
  });

  test("tracks progress against saved goals", () => {
    const report = analyzeReportData({
      ...sampleRaw,
      savedGoals: [
        {
          _id: "goal1",
          name: "Emergency fund",
          type: "EMERGENCY_FUND",
          targetAmount: 30000,
          savedAmount: 20000,
          targetDate: "2026-07-15T00:00:00.000Z",
        },
        {
          _id: "goal2",
          name: "Laptop",
          type: "SAVINGS",
          targetAmount: 10000,
          savedAmount: 10000,
        },
      ],
    });

    expect(report.goals).toHaveLength(2);
    expect(report.goals[0]).toMatchObject({
      id: "saved-goal-goal1",
      title: "Emergency fund",
      status: "on-track",
      progressPct: 66.7,
    });
    expect(report.goals[0].detail).toContain("10,000");
    expect(report.goals[1]).toMatchObject({
      id: "saved-goal-goal2",
      title: "Laptop",
      status: "achieved",
      progressPct: 100,
    });
  });

  test("reports market risk for priced holdings", () => {
    const report = analyzeReportData(sampleRaw);

    expect(report.marketRisk.available).toBe(true);
    expect(report.marketRisk.level).toBe("high");
    expect(report.marketRisk.portfolio).toMatchObject({
      holdingCount: 1,
      pricedHoldings: 1,
      unpricedHoldings: 0,
      invested: 1000,
      pricedInvested: 1000,
      currentValue: 1200,
      pnl: 200,
      pnlPercent: 20,
      dayChange: 50,
      topHolding: { name: "Index Fund", symbol: "118989", share: 100 },
      stockShare: 0,
      fundShare: 100,
    });
    expect(report.marketRisk.indices).toHaveLength(1);
    expect(report.marketRisk.factors.length).toBeGreaterThan(0);
    expect(report.marketRisk.dataNotes.join(" ")).toContain("not investment advice");
  });

  test("reports unpriced holdings when quotes are missing", () => {
    const report = analyzeReportData({
      ...sampleRaw,
      marketOverview: null,
      portfolio: {
        holdings: [
          {
            kind: "STOCK",
            symbol: "XYZ.NS",
            name: "XYZ",
            units: 5,
            avgCost: 100,
            invested: 500,
            currentValue: null,
            priceUnavailable: true,
            quote: null,
          },
        ],
      },
    });

    expect(report.marketRisk.available).toBe(true);
    expect(report.marketRisk.level).toBe("unknown");
    expect(report.marketRisk.summary).toContain("no live rupee price is available");
    expect(report.marketRisk.portfolio).toMatchObject({
      holdingCount: 1,
      pricedHoldings: 0,
      unpricedHoldings: 1,
      invested: 500,
      currentValue: 0,
      pnl: 0,
      pnlPercent: null,
      topHolding: null,
      stockShare: null,
      fundShare: null,
    });
    expect(report.marketRisk.factors.map((factor) => factor.title)).toEqual(
      expect.arrayContaining([
        "No live rupee price is available for the recorded holdings",
        "1 holding without a live rupee price",
      ]),
    );
    expect(report.marketRisk.tips.join(" ")).toContain("retry unpriced holdings");
  });

  test("handles failed market quotes and portfolio data", () => {
    const failedPortfolio = analyzeReportData({ ...sampleRaw, portfolio: null });

    expect(failedPortfolio.marketRisk.available).toBe(false);
    expect(failedPortfolio.marketRisk.level).toBe("unknown");
    expect(failedPortfolio.marketRisk.summary).toContain("could not be loaded");
    expect(failedPortfolio.marketRisk.portfolio).toMatchObject({
      holdingCount: 0,
      currentValue: 0,
    });
    expect(failedPortfolio.marketRisk.dataNotes.join(" ")).toContain("not investment advice");

    const failedIndices = analyzeReportData({ ...sampleRaw, marketOverview: null });

    expect(failedIndices.marketRisk.available).toBe(true);
    expect(failedIndices.marketRisk.indices).toEqual([]);
    expect(failedIndices.marketRisk.portfolio.currentValue).toBe(1200);
  });

  test("tracks saved goals with and without a target date", () => {
    const report = analyzeReportData({
      ...sampleRaw,
      savedGoals: [
        {
          _id: "goal-progress",
          name: "No date goal",
          type: "SAVINGS",
          targetAmount: 10000,
          savedAmount: 2000,
        },
        {
          _id: "goal-late",
          name: "Late goal",
          type: "SAVINGS",
          targetAmount: 10000,
          savedAmount: 5000,
          targetDate: "2025-12-01T00:00:00.000Z",
        },
      ],
    });

    expect(report.goals[0]).toMatchObject({
      id: "saved-goal-goal-progress",
      title: "No date goal",
      status: "behind",
      progressPct: 20,
    });
    expect(report.goals[0].detail).toContain("No target date is set");
    expect(report.goals[1]).toMatchObject({
      id: "saved-goal-goal-late",
      title: "Late goal",
      status: "at-risk",
      progressPct: 50,
    });
    expect(report.goals[1].detail).toContain("has passed");
  });

  test("falls back to planning benchmarks when goal data is missing", () => {
    const report = analyzeReportData({
      savedGoals: [
        { _id: "bad-goal", name: "Broken goal", targetAmount: 0, savedAmount: 100 },
      ],
    });

    const savings = report.goals.find((goal) => goal.id === "savings-rate");
    const emergency = report.goals.find((goal) => goal.id === "emergency-fund");
    const budgets = report.goals.find((goal) => goal.id === "budgets");

    expect(report.goals.some((goal) => goal.id.startsWith("saved-goal"))).toBe(false);
    expect(savings).toMatchObject({
      status: "no-data",
      current: "Not measured",
      progressPct: null,
    });
    expect(emergency).toMatchObject({
      status: "not-tracked",
      progressPct: null,
    });
    expect(budgets).toMatchObject({ status: "no-data" });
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
