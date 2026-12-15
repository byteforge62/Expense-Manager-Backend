const mongoose = require("mongoose");
const ExpenseModel = require("../models/ExpenseModel");
const IncomeModel = require("../models/IncomeModel");
const CategoryModel = require("../models/CategoryModel");
const BillModel = require("../models/BillModel");
const RecurringModel = require("../models/RecurringModel");
const { NotFoundError } = require("../errors/AppError");
const { generateFinancialIntelligence } = require("../modules/financial-intelligence/services/financial-intelligence.service");

// One report engine: turns raw ledger data into an analysed report and
// renders the same report as a PDF with vector charts.

const PDF_RECORD_ROWS = 50;
const DETAIL_LIMIT = Number(process.env.REPORT_DETAIL_LIMIT) || 1000;
const MONTH_WINDOW = 12;

const INK = "#1e293b";
const MUTED = "#64748b";
const PRIMARY = "#6366f1";
const POSITIVE = "#10b981";
const NEGATIVE = "#ef4444";
const WARNING = "#f59e0b";
const LINE = "#e2e8f0";
const SOFT = "#f8fafc";

const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const inr = (value) => {
  const amount = Math.round(num(value));
  const sign = amount < 0 ? "-" : "";
  return `${sign}INR ${Math.abs(amount).toLocaleString("en-IN")}`;
};

const pct = (value, digits = 0) =>
  `${num(value).toFixed(digits)}%`;

const monthKey = (date) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

const monthLabel = (key) => {
  const [year, month] = String(key).split("-").map(Number);
  if (!year || !month) return String(key);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-GB", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
};

const monthlyEquivalent = (item) => {
  const amount = num(item?.amount);
  switch (String(item?.frequency || "").toLowerCase()) {
    case "daily":
      return amount * 30;
    case "weekly":
      return amount * (52 / 12);
    case "yearly":
      return amount / 12;
    case "monthly":
    default:
      return amount;
  }
};

const buildMonthSeries = (incomeRows, expenseRows, now = new Date()) => {
  const incomeMap = new Map((incomeRows || []).map((row) => [row._id, num(row.total)]));
  const expenseMap = new Map((expenseRows || []).map((row) => [row._id, num(row.total)]));
  const months = [];

  for (let offset = MONTH_WINDOW - 1; offset >= 0; offset -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const key = monthKey(d);
    const income = incomeMap.get(key) || 0;
    const expense = expenseMap.get(key) || 0;
    months.push({ key, label: monthLabel(key), income, expense, net: income - expense });
  }

  let running = 0;
  return months.map((month) => {
    running += month.net;
    return { ...month, cumulative: Math.round(running * 100) / 100 };
  });
};

const riskToneForScore = (score) => {
  if (!Number.isFinite(score)) return "unknown";
  if (score >= 75) return "low";
  if (score >= 50) return "medium";
  return "high";
};

// Pure analysis step so it can be tested without a database.
const analyzeReportData = (raw = {}) => {
  const now = raw.now instanceof Date ? raw.now : new Date();
  const incomeTotals = raw.incomeTotals || {};
  const expenseTotals = raw.expenseTotals || {};
  const totalIncome = num(incomeTotals.total);
  const totalExpense = num(expenseTotals.total);
  const balance = Math.round((totalIncome - totalExpense) * 100) / 100;
  const incomeCount = num(incomeTotals.count);
  const expenseCount = num(expenseTotals.count);
  const savingsRate = totalIncome > 0 ? (balance / totalIncome) * 100 : null;
  const expenseRatio = totalIncome > 0 ? (totalExpense / totalIncome) * 100 : null;

  const monthly = buildMonthSeries(raw.monthlyIncome, raw.monthlyExpense, now);
  const activeMonths = monthly.filter((m) => m.income > 0 || m.expense > 0).length || 1;

  const categoryRows = (raw.categorySpend || []).map((row) => ({
    name: row.name || "Uncategorized",
    amount: num(row.amount),
    count: num(row.count),
  }));
  const categoryTotal = categoryRows.reduce((sum, row) => sum + row.amount, 0) || totalExpense || 1;
  const categories = categoryRows
    .map((row) => ({ ...row, share: (row.amount / categoryTotal) * 100 }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 8);

  const incomeRows = (raw.incomeSources || []).map((row) => ({
    name: row.name || "Income",
    amount: num(row.amount),
    count: num(row.count),
  }));
  const incomeTotalForShare = incomeRows.reduce((sum, row) => sum + row.amount, 0) || totalIncome || 1;
  const incomeSources = incomeRows
    .map((row) => ({ ...row, share: (row.amount / incomeTotalForShare) * 100 }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  const intelligence = raw.intelligence || null;
  const financialHealth = intelligence?.financialHealth || null;
  const metrics = intelligence?.metrics || null;
  const comparison = metrics?.comparison || {};
  const obligations = metrics?.obligations || {};
  const dataConfidence = intelligence?.dataConfidence || null;

  const budgets = (Array.isArray(obligations.budgetBreakdown) ? obligations.budgetBreakdown : [])
    .map((item) => {
      const budgetAmount = num(item.budget);
      const spending = num(item.spending);
      const utilization = Number.isFinite(item.utilization)
        ? num(item.utilization) * 100
        : budgetAmount > 0
          ? (spending / budgetAmount) * 100
          : 0;
      return {
        category: item.category || "Uncategorized",
        budget: budgetAmount,
        spending,
        utilizationPct: Math.round(utilization * 10) / 10,
        status: utilization >= 100 ? "over" : utilization >= 80 ? "watch" : "ok",
      };
    })
    .sort((a, b) => b.utilizationPct - a.utilizationPct);

  const anomalies = (Array.isArray(intelligence?.anomalies) ? intelligence.anomalies : [])
    .slice(0, 6)
    .map((item) => ({
      title: item.title || item.type || "Unusual activity",
      reason: item.reason || "Spending differed from its usual baseline.",
      severity: item.severity || "medium",
      amount: num(item.amount),
      baseline: num(item.baseline),
      date: item.date || null,
    }));

  const recommendations = (Array.isArray(intelligence?.recommendations) ? intelligence.recommendations : [])
    .slice(0, 5)
    .map((item) => ({
      title: item.title || "Recommendation",
      description: item.description || item.nextStep || "",
      priority: item.priority || "medium",
      nextStep: item.nextStep || "",
    }));

  // Risk score: use the health score when the intelligence engine ran,
  // otherwise fall back to a simple score from savings and spending ratios.
  let score = Number.isFinite(financialHealth?.score) ? Math.round(financialHealth.score) : null;
  if (score === null) {
    let derived = 50;
    if (savingsRate !== null) derived = Math.max(0, Math.min(100, Math.round(30 + savingsRate)));
    else if (totalExpense > 0) derived = 35;
    if (budgets.some((b) => b.status === "over")) derived -= 15;
    if (anomalies.length > 0) derived -= 10;
    score = Math.max(0, Math.min(100, derived));
  }
  const riskLevel = riskToneForScore(score);

  const factors = [];
  if (savingsRate === null) {
    factors.push({
      level: "info",
      title: "No income recorded",
      detail: "Savings rate and affordability cannot be measured without income.",
    });
  } else if (savingsRate < 0) {
    factors.push({
      level: "high",
      title: `Spending exceeds income by ${pct(Math.abs(savingsRate))}`,
      detail: "Expenses are higher than income over the recorded period.",
    });
  } else if (savingsRate < 20) {
    factors.push({
      level: "medium",
      title: `Savings rate is ${pct(savingsRate)}`,
      detail: "A common target is to keep at least 20% of income as savings.",
    });
  } else {
    factors.push({
      level: "low",
      title: `Savings rate is ${pct(savingsRate)}`,
      detail: "You keep a healthy share of income after expenses.",
    });
  }

  if (expenseRatio !== null) {
    factors.push({
      level: expenseRatio > 100 ? "high" : expenseRatio > 75 ? "medium" : "low",
      title: `Expenses use ${pct(expenseRatio)} of income`,
      detail:
        expenseRatio > 100
          ? "Total expenses are above total income."
          : expenseRatio > 75
            ? "Only a small gap is left between income and expenses."
            : "Expenses stay well below income.",
    });
  }

  const expenseGrowth = num(comparison.totalExpensesChange, NaN);
  if (Number.isFinite(expenseGrowth)) {
    factors.push({
      level: expenseGrowth > 20 ? "medium" : "info",
      title: `Recent expense change: ${pct(expenseGrowth, 1)}`,
      detail:
        expenseGrowth > 20
          ? "Spending grew faster than the previous period."
          : "Spending is steady against the previous period.",
    });
  }

  const overBudgets = budgets.filter((b) => b.status === "over");
  if (overBudgets.length > 0) {
    factors.push({
      level: "medium",
      title: `${overBudgets.length} budget${overBudgets.length === 1 ? "" : "s"} over limit`,
      detail: overBudgets.map((b) => b.category).slice(0, 3).join(", "),
    });
  }

  const highAnomalies = anomalies.filter((a) => String(a.severity).toLowerCase() === "high");
  if (anomalies.length > 0) {
    factors.push({
      level: highAnomalies.length > 0 ? "high" : "medium",
      title: `${anomalies.length} unusual transaction${anomalies.length === 1 ? "" : "s"}`,
      detail: `Anomaly checks found ${highAnomalies.length} high severity item(s) against your usual spending.`,
    });
  }

  const recurringRatio = num(obligations.recurringCommitmentRatio, NaN);
  if (Number.isFinite(recurringRatio)) {
    factors.push({
      level: recurringRatio > 0.4 ? "medium" : "low",
      title: `Recurring commitments: ${pct(recurringRatio * 100)} of monthly income`,
      detail: "Regular plans such as rent and subscriptions reduce flexible cash.",
    });
  }

  if (dataConfidence?.level === "low") {
    factors.push({
      level: "info",
      title: "Limited history",
      detail: "More recorded months improve the accuracy of trends and risk checks.",
    });
  }

  const riskSummary =
    riskLevel === "low"
      ? "Your cash flow looks stable. Keep watching budgets and unusual spending."
      : riskLevel === "medium"
        ? "Some signs need attention. Review the risk factors and recommendations below."
        : "Money is tight. Reduce spending and protect essential payments first.";

  const pendingBills = (raw.pendingBills || []).map((bill) => ({
    name: bill.name || "Bill",
    amount: num(bill.amount),
    dueDate: bill.dueDate || null,
  }));
  const activeRecurring = raw.activeRecurring || [];
  const recurringMonthlyExpense = activeRecurring
    .filter((item) => String(item.type).toUpperCase() !== "INCOME")
    .reduce((sum, item) => sum + monthlyEquivalent(item), 0);
  const recurringMonthlyIncome = activeRecurring
    .filter((item) => String(item.type).toUpperCase() === "INCOME")
    .reduce((sum, item) => sum + monthlyEquivalent(item), 0);

  const tips = [];
  if (savingsRate === null) {
    tips.push("Add your income records so savings rate and risk checks become meaningful.");
  } else if (savingsRate < 20) {
    tips.push("Aim to keep at least 20% of each income as savings.");
  }
  if (categories.length > 0 && categories[0].share >= 40) {
    tips.push(
      `${categories[0].name} takes ${pct(categories[0].share)} of spending. Set a monthly limit for it.`,
    );
  }
  if (overBudgets.length > 0) {
    tips.push(`Review the ${overBudgets.length} budget(s) that passed their limit this period.`);
  }
  if (pendingBills.length > 0) {
    const totalDue = pendingBills.reduce((sum, bill) => sum + bill.amount, 0);
    tips.push(`${pendingBills.length} unpaid bill(s) total ${inr(totalDue)}. Pay the nearest due date first.`);
  }
  if (recurringMonthlyExpense > 0) {
    tips.push(`Active recurring plans cost about ${inr(recurringMonthlyExpense)} each month. Cancel unused ones.`);
  }
  if (tips.length < 3) {
    tips.push("Compare this report each month to spot changes early.");
  }
  if (tips.length < 4) {
    tips.push("Keep descriptions on expenses so records are easy to recognise.");
  }

  const latest = (raw.recentExpenses || []).map((expense, index) => ({
    id: expense?._id ? String(expense._id) : `${index}`,
    description:
      typeof expense?.description === "string" && expense.description.trim()
        ? expense.description
        : "Expense",
    amount: num(expense?.amount),
    date: expense?.date || null,
  }));

  const monthlyIncomeAverage = totalIncome / activeMonths;
  const monthlyExpenseAverage = totalExpense / activeMonths;
  const largestExpense = (raw.largestExpenses || [])[0] || null;

  return {
    generatedAt: now.toISOString(),
    period: {
      start: raw.firstDate || null,
      end: raw.lastDate || now.toISOString(),
      months: MONTH_WINDOW,
    },
    summary: {
      totalIncome,
      totalExpense,
      balance,
      savingsRate: savingsRate === null ? null : Math.round(savingsRate * 10) / 10,
      expenseRatio: expenseRatio === null ? null : Math.round(expenseRatio * 10) / 10,
      incomeCount,
      expenseCount,
      avgMonthlyIncome: Math.round(monthlyIncomeAverage),
      avgMonthlyExpense: Math.round(monthlyExpenseAverage),
      activeMonths,
      largestExpense: largestExpense
        ? {
            description:
              typeof largestExpense.description === "string" && largestExpense.description.trim()
                ? largestExpense.description
                : "Expense",
            amount: num(largestExpense.amount),
            date: largestExpense.date || null,
          }
        : null,
    },
    health: {
      score,
      label: financialHealth?.label || null,
      riskLevel,
      riskSummary,
      factors,
      components: financialHealth?.components
        ? Object.entries(financialHealth.components)
            .filter(([, value]) => value && Number.isFinite(value.score))
            .map(([key, value]) => ({
              name: String(key).replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
              score: Math.round(value.score * 100),
            }))
        : [],
    },
    monthly,
    categories,
    incomeSources,
    budgets,
    obligations: {
      pendingBillsCount: pendingBills.length,
      pendingBillsTotal: pendingBills.reduce((sum, bill) => sum + bill.amount, 0),
      bills: pendingBills.slice(0, 5),
      recurringMonthlyExpense: Math.round(recurringMonthlyExpense),
      recurringMonthlyIncome: Math.round(recurringMonthlyIncome),
      recurringCount: activeRecurring.length,
    },
    anomalies,
    recommendations,
    records: {
      count: expenseCount,
      showing: Math.min(latest.length, PDF_RECORD_ROWS),
      detailLimit: DETAIL_LIMIT,
      latest: latest.slice(0, PDF_RECORD_ROWS),
    },
    tips,
    confidence: dataConfidence
      ? {
          level: dataConfidence.level || "low",
          limitations: Array.isArray(dataConfidence.limitations) ? dataConfidence.limitations : [],
        }
      : null,
    intelligenceAvailable: Boolean(intelligence),
  };
};

const collectRawReportData = async (userId) => {
  const objectId = new mongoose.Types.ObjectId(String(userId));
  const now = new Date();
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (MONTH_WINDOW - 1), 1));

  const groupByMonth = [
    { $match: { userID: objectId, date: { $gte: windowStart } } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m", date: "$date" } },
        total: { $sum: "$amount" },
      },
    },
  ];

  const [
    incomeTotalsRows,
    expenseTotalsRows,
    monthlyIncome,
    monthlyExpense,
    categoryRows,
    incomeSourceRows,
    largestExpenses,
    recentExpenses,
    bills,
    recurring,
    categories,
  ] = await Promise.all([
    IncomeModel.aggregate([
      { $match: { userID: objectId } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    ExpenseModel.aggregate([
      { $match: { userID: objectId } },
      {
        $group: {
          _id: null,
          total: { $sum: "$amount" },
          count: { $sum: 1 },
          firstDate: { $min: "$date" },
          lastDate: { $max: "$date" },
        },
      },
    ]),
    IncomeModel.aggregate(groupByMonth),
    ExpenseModel.aggregate(groupByMonth),
    ExpenseModel.aggregate([
      { $match: { userID: objectId } },
      { $group: { _id: "$categoryID", amount: { $sum: "$amount" }, count: { $sum: 1 } } },
      { $sort: { amount: -1 } },
    ]),
    IncomeModel.aggregate([
      { $match: { userID: objectId } },
      { $group: { _id: "$source", amount: { $sum: "$amount" }, count: { $sum: 1 } } },
      { $sort: { amount: -1 } },
    ]),
    ExpenseModel.find({ userID: objectId })
      .sort({ amount: -1, _id: -1 })
      .limit(1)
      .select("description amount date")
      .lean(),
    ExpenseModel.find({ userID: objectId })
      .sort({ date: -1, _id: -1 })
      .limit(PDF_RECORD_ROWS)
      .select("description amount date")
      .lean(),
    BillModel.find({ userID: objectId, status: "pending" })
      .sort({ dueDate: 1 })
      .limit(10)
      .select("name amount dueDate")
      .lean(),
    RecurringModel.find({ userId: objectId, isActive: true })
      .select("title amount type frequency nextDate")
      .lean(),
    CategoryModel.find({}).select("_id name type").lean(),
  ]);

  const incomeTotals = incomeTotalsRows[0] || { total: 0, count: 0 };
  const expenseTotals = expenseTotalsRows[0] || { total: 0, count: 0, firstDate: null, lastDate: null };

  if (!incomeTotals.count && !expenseTotals.count) {
    throw new NotFoundError("No financial data found");
  }

  const categoryLookup = new Map(categories.map((category) => [String(category._id), category.name]));

  return {
    now,
    incomeTotals,
    expenseTotals,
    monthlyIncome,
    monthlyExpense,
    categorySpend: categoryRows.map((row) => ({
      name: categoryLookup.get(String(row._id)) || "Uncategorized",
      amount: row.amount,
      count: row.count,
    })),
    incomeSources: incomeSourceRows.map((row) => ({
      name: row._id || "Income",
      amount: row.amount,
      count: row.count,
    })),
    largestExpenses,
    recentExpenses,
    pendingBills: bills,
    activeRecurring: recurring,
    firstDate: expenseTotals.firstDate || null,
    lastDate: expenseTotals.lastDate || now,
  };
};

const buildReport = async (userId) => {
  const raw = await collectRawReportData(userId);

  try {
    raw.intelligence = await generateFinancialIntelligence({ userId: String(userId), now: raw.now });
  } catch {
    // A failed intelligence pass should not block the report; the engine
    // falls back to its own risk score from totals and budgets.
    raw.intelligence = null;
  }

  return analyzeReportData(raw);
};

/* ─────────────────────────── PDF rendering ─────────────────────────── */

const PAGE_MARGIN = 42;
const CONTENT_WIDTH = 511;

const ensureSpace = (doc, needed) => {
  if (doc.y + needed > doc.page.height - 64) {
    doc.addPage();
  }
};

const drawSectionTitle = (doc, title, subtitle = "") => {
  ensureSpace(doc, subtitle ? 40 : 28);
  doc.x = PAGE_MARGIN;
  doc.font("Helvetica-Bold").fontSize(13).fillColor(INK).text(title, PAGE_MARGIN, doc.y);
  if (subtitle) {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(subtitle, PAGE_MARGIN, doc.y + 2);
  }
  const y = doc.y + 6;
  doc.moveTo(PAGE_MARGIN, y).lineTo(PAGE_MARGIN + CONTENT_WIDTH, y).lineWidth(0.6).strokeColor(LINE).stroke();
  doc.y = y + 8;
};

const drawStatTiles = (doc, tiles) => {
  const gap = 8;
  const tileW = (CONTENT_WIDTH - gap * (tiles.length - 1)) / tiles.length;
  const y = doc.y;
  tiles.forEach((tile, index) => {
    const x = PAGE_MARGIN + index * (tileW + gap);
    doc.roundedRect(x, y, tileW, 50, 8).fill(SOFT);
    doc.roundedRect(x, y, tileW, 50, 8).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(String(tile.label).toUpperCase(), x + 8, y + 8, {
      width: tileW - 16,
      lineBreak: false,
      ellipsis: true,
    });
    doc.font("Helvetica-Bold").fontSize(11.5).fillColor(tile.color || INK).text(String(tile.value), x + 8, y + 22, {
      width: tileW - 16,
      lineBreak: false,
      ellipsis: true,
    });
    if (tile.hint) {
      doc.font("Helvetica").fontSize(7).fillColor(MUTED).text(String(tile.hint), x + 8, y + 38, {
        width: tileW - 16,
        lineBreak: false,
        ellipsis: true,
      });
    }
  });
  doc.y = y + 50 + 12;
};

const drawLegend = (doc, x, y, entries) => {
  let cursor = x;
  entries.forEach((entry) => {
    doc.circle(cursor + 3, y + 3, 3).fill(entry.color);
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(entry.label, cursor + 10, y, { lineBreak: false });
    cursor += 16 + doc.widthOfString(entry.label) + 10;
  });
};

// Grouped bar chart for monthly income vs expenses.
const drawBarChart = (doc, monthly) => {
  const height = 150;
  ensureSpace(doc, height + 46);
  const x = PAGE_MARGIN;
  const y = doc.y + 14;
  const w = CONTENT_WIDTH;
  const h = height - 22;
  const max = Math.max(1, ...monthly.map((m) => Math.max(num(m.income), num(m.expense))));

  drawLegend(doc, x, y - 12, [
    { label: "Income", color: POSITIVE },
    { label: "Expenses", color: NEGATIVE },
  ]);

  for (let line = 0; line <= 4; line += 1) {
    const ly = y + (h / 4) * line;
    doc.moveTo(x + 34, ly).lineTo(x + w, ly).lineWidth(0.4).strokeColor(LINE).stroke();
    const value = max - (max / 4) * line;
    doc.font("Helvetica").fontSize(6.5).fillColor(MUTED).text(
      value >= 1000 ? `${Math.round(value / 1000)}k` : String(Math.round(value)),
      x,
      ly - 3,
      { width: 30, align: "right", lineBreak: false },
    );
  }

  const slot = (w - 34) / monthly.length;
  const barW = Math.max(2, Math.min(8, slot / 3.2));
  monthly.forEach((month, index) => {
    const cx = x + 38 + slot * index + slot / 2 - barW - 1;
    const incomeH = (num(month.income) / max) * h;
    const expenseH = (num(month.expense) / max) * h;
    doc.rect(cx, y + h - incomeH, barW, incomeH).fill(POSITIVE);
    doc.rect(cx + barW + 2, y + h - expenseH, barW, expenseH).fill(NEGATIVE);
    if (index % 2 === 0 || monthly.length <= 6) {
      doc.font("Helvetica").fontSize(6.5).fillColor(MUTED).text(month.label, cx - slot / 2 + barW, y + h + 5, {
        width: slot + 12,
        align: "center",
        lineBreak: false,
      });
    }
  });

  doc.y = y + h + 22;
};

// Line chart for cumulative balance across the same months.
const drawBalanceLine = (doc, monthly) => {
  const height = 118;
  ensureSpace(doc, height + 30);
  const x = PAGE_MARGIN + 34;
  const y = doc.y + 12;
  const w = CONTENT_WIDTH - 34;
  const h = height - 26;
  const values = monthly.map((m) => num(m.cumulative));
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const span = max - min || 1;

  for (let line = 0; line <= 3; line += 1) {
    const ly = y + (h / 3) * line;
    doc.moveTo(x, ly).lineTo(x + w, ly).lineWidth(0.4).strokeColor(LINE).stroke();
    const value = max - (span / 3) * line;
    doc.font("Helvetica").fontSize(6.5).fillColor(MUTED).text(
      value >= 1000 || value <= -1000 ? `${Math.round(value / 1000)}k` : String(Math.round(value)),
      PAGE_MARGIN,
      ly - 3,
      { width: 28, align: "right", lineBreak: false },
    );
  }

  const zeroY = y + ((max - 0) / span) * h;
  if (zeroY >= y && zeroY <= y + h) {
    doc.moveTo(x, zeroY).lineTo(x + w, zeroY).lineWidth(0.7).strokeColor(MUTED).dash(2, { space: 3 }).stroke().undash();
  }

  const step = monthly.length > 1 ? w / (monthly.length - 1) : 0;
  const points = values.map((value, index) => ({
    px: x + step * index,
    py: y + ((max - value) / span) * h,
  }));

  doc.lineWidth(1.8).strokeColor(PRIMARY);
  points.forEach((point, index) => {
    if (index === 0) doc.moveTo(point.px, point.py);
    else doc.lineTo(point.px, point.py);
  });
  doc.stroke();

  points.forEach((point) => {
    doc.circle(point.px, point.py, 2).fill(PRIMARY);
  });

  monthly.forEach((month, index) => {
    if (index % 2 === 0 || monthly.length <= 6) {
      doc.font("Helvetica").fontSize(6.5).fillColor(MUTED).text(month.label, x + step * index - 16, y + h + 5, {
        width: 34,
        align: "center",
        lineBreak: false,
      });
    }
  });

  doc.y = y + h + 22;
};

// Horizontal bars for top spending categories.
const drawCategoryBars = (doc, categories) => {
  ensureSpace(doc, 24 + categories.length * 22);
  const max = Math.max(1, ...categories.map((c) => c.amount));
  categories.forEach((category) => {
    ensureSpace(doc, 24);
    const y = doc.y;
    const label = String(category.name).length > 18 ? `${String(category.name).slice(0, 17)}…` : String(category.name);
    const barX = PAGE_MARGIN + 108;
    const barW = CONTENT_WIDTH - 108 - 118;
    doc.font("Helvetica").fontSize(8.5).fillColor(INK).text(label, PAGE_MARGIN, y, { width: 102, lineBreak: false, ellipsis: true });
    doc.roundedRect(barX, y + 1, barW, 9, 4).fill(SOFT);
    const width = Math.max(3, (category.amount / max) * barW);
    doc.roundedRect(barX, y + 1, width, 9, 4).fill(PRIMARY);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(INK).text(inr(category.amount), barX + barW + 10, y, {
      width: 66,
      align: "right",
      lineBreak: false,
    });
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(`${category.share.toFixed(1)}%`, barX + barW + 80, y + 0.5, {
      width: 38,
      align: "right",
      lineBreak: false,
    });
    doc.y = y + 20;
  });
  doc.y += 4;
};

const drawKeyValueRows = (doc, rows) => {
  rows.forEach((row) => {
    ensureSpace(doc, 20);
    const y = doc.y;
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(row.label, PAGE_MARGIN, y, { width: 150, lineBreak: false });
    doc.font(row.bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).fillColor(row.color || INK).text(
      String(row.value),
      PAGE_MARGIN + 160,
      y,
      { width: CONTENT_WIDTH - 160, align: "right", lineBreak: false, ellipsis: true },
    );
    doc.y = y + 16;
  });
  doc.y += 4;
};

const drawBulletCards = (doc, items, { titleKey = "title", bodyKey = "detail", color = INK } = {}) => {
  items.forEach((item) => {
    const title = String(item[titleKey] || "");
    const body = String(item[bodyKey] || "");
    const titleHeight = doc.font("Helvetica-Bold").fontSize(9).heightOfString(title, { width: CONTENT_WIDTH - 20 });
    const bodyHeight = body
      ? doc.font("Helvetica").fontSize(8.5).heightOfString(body, { width: CONTENT_WIDTH - 20 })
      : 0;
    const cardHeight = 12 + titleHeight + (body ? 2 + bodyHeight : 0);
    ensureSpace(doc, cardHeight + 8);
    const y = doc.y;
    doc.roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, cardHeight, 6).fill(SOFT);
    doc.roundedRect(PAGE_MARGIN, y, 3, cardHeight, 1.5).fill(item.tone || color);
    doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text(title, PAGE_MARGIN + 10, y + 6, {
      width: CONTENT_WIDTH - 20,
    });
    if (body) {
      doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(body, PAGE_MARGIN + 10, doc.y + 2, {
        width: CONTENT_WIDTH - 20,
      });
    }
    doc.y = y + cardHeight + 8;
  });
};

const drawBudgetRows = (doc, budgets) => {
  if (!budgets.length) {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text("No budgets are set for this period.", PAGE_MARGIN, doc.y);
    doc.y += 18;
    return;
  }
  budgets.slice(0, 8).forEach((budget) => {
    ensureSpace(doc, 24);
    const y = doc.y;
    const tone = budget.status === "over" ? NEGATIVE : budget.status === "watch" ? WARNING : POSITIVE;
    const label = String(budget.category).length > 16 ? `${String(budget.category).slice(0, 15)}…` : String(budget.category);
    doc.font("Helvetica").fontSize(8.5).fillColor(INK).text(label, PAGE_MARGIN, y, { width: 98, lineBreak: false, ellipsis: true });
    const barX = PAGE_MARGIN + 102;
    const barW = CONTENT_WIDTH - 102 - 124;
    doc.roundedRect(barX, y + 1, barW, 9, 4).fill(SOFT);
    const ratio = Math.max(0, Math.min(1.25, budget.utilizationPct / 100));
    doc.roundedRect(barX, y + 1, Math.max(3, Math.min(barW, ratio * barW)), 9, 4).fill(tone);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(tone).text(`${budget.utilizationPct.toFixed(0)}%`, barX + barW + 8, y, {
      width: 40,
      lineBreak: false,
    });
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(
      `${inr(budget.spending)} / ${inr(budget.budget)}`,
      barX + barW + 46,
      y + 0.5,
      { width: 84, align: "right", lineBreak: false },
    );
    doc.y = y + 20;
  });
  doc.y += 4;
};

const drawRecords = (doc, records) => {
  if (!records.length) {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text("No expense records are available.", PAGE_MARGIN, doc.y);
    doc.y += 18;
    return;
  }
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(MUTED).text("DATE", PAGE_MARGIN, doc.y);
  doc.text("DESCRIPTION", PAGE_MARGIN + 74, doc.y - 9);
  doc.text("AMOUNT", PAGE_MARGIN + CONTENT_WIDTH - 84, doc.y - 9, { width: 84, align: "right" });
  doc.y += 12;
  doc.moveTo(PAGE_MARGIN, doc.y).lineTo(PAGE_MARGIN + CONTENT_WIDTH, doc.y).lineWidth(0.5).strokeColor(LINE).stroke();
  doc.y += 5;

  records.forEach((record) => {
    ensureSpace(doc, 18);
    const y = doc.y;
    const date = record.date ? new Date(record.date) : null;
    const dateText =
      date && !Number.isNaN(date.getTime())
        ? date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "2-digit", timeZone: "UTC" })
        : "—";
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(dateText, PAGE_MARGIN, y, { lineBreak: false });
    doc.font("Helvetica").fontSize(8.5).fillColor(INK).text(
      record.description || "Expense",
      PAGE_MARGIN + 74,
      y,
      { width: CONTENT_WIDTH - 74 - 92, lineBreak: false, ellipsis: true },
    );
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(INK).text(inr(record.amount), PAGE_MARGIN + CONTENT_WIDTH - 84, y, {
      width: 84,
      align: "right",
      lineBreak: false,
    });
    doc.y = y + 13;
    doc.moveTo(PAGE_MARGIN, doc.y - 4).lineTo(PAGE_MARGIN + CONTENT_WIDTH, doc.y - 4).lineWidth(0.3).strokeColor(LINE).stroke();
  });
  doc.y += 6;
};

const writePdfReport = (doc, reportData) => {
  const report = reportData && typeof reportData === "object" ? reportData : analyzeReportData({});
  const summary = report.summary || {};
  const health = report.health || {};
  const period = report.period || {};
  const generated = new Date(report.generatedAt || Date.now());

  doc.font("Helvetica");

  // Masthead
  doc.font("Helvetica-Bold").fontSize(22).fillColor(INK).text("Financial Report", PAGE_MARGIN, PAGE_MARGIN);
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(
    `Prepared ${generated.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })} · Private to your account`,
    PAGE_MARGIN,
    PAGE_MARGIN + 30,
  );
  if (period.start) {
    const start = new Date(period.start);
    if (!Number.isNaN(start.getTime())) {
      doc.text(
        `Records from ${start.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })} to today`,
        PAGE_MARGIN,
        PAGE_MARGIN + 42,
      );
    }
  }
  doc.y = PAGE_MARGIN + 66;

  // Summary tiles
  drawStatTiles(doc, [
    { label: "Total income", value: inr(summary.totalIncome), color: POSITIVE, hint: `${num(summary.incomeCount)} records` },
    { label: "Total expenses", value: inr(summary.totalExpense), color: NEGATIVE, hint: `${num(summary.expenseCount)} records` },
    {
      label: "Balance",
      value: inr(summary.balance),
      color: num(summary.balance) < 0 ? NEGATIVE : INK,
      hint: "Income minus expenses",
    },
    {
      label: "Savings rate",
      value: summary.savingsRate === null || summary.savingsRate === undefined ? "N/A" : pct(summary.savingsRate, 1),
      color: PRIMARY,
      hint: "Of total income",
    },
  ]);

  // Health & risk
  drawSectionTitle(doc, "Financial health and risk", "One score with the factors that moved it.");
  const riskLabel = String(health.riskLevel || "unknown").toUpperCase();
  const riskColor =
    health.riskLevel === "low" ? POSITIVE : health.riskLevel === "medium" ? WARNING : health.riskLevel === "high" ? NEGATIVE : MUTED;
  drawStatTiles(doc, [
    { label: "Health score", value: Number.isFinite(health.score) ? `${health.score} / 100` : "N/A", color: INK },
    { label: "Risk level", value: riskLabel, color: riskColor, hint: health.label || undefined },
    { label: "Avg monthly spend", value: inr(summary.avgMonthlyExpense), hint: `${num(summary.activeMonths)} active months` },
  ]);
  doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(String(health.riskSummary || ""), PAGE_MARGIN, doc.y, {
    width: CONTENT_WIDTH,
  });
  doc.y += 10;
  drawBulletCards(
    doc,
    (health.factors || []).map((factor) => ({
      ...factor,
      tone:
        factor.level === "high" ? NEGATIVE : factor.level === "medium" ? WARNING : factor.level === "low" ? POSITIVE : PRIMARY,
    })),
  );

  // Monthly chart
  ensureSpace(doc, 210);
  drawSectionTitle(doc, "Monthly cash flow", "Income and expenses for the last 12 months.");
  if (Array.isArray(report.monthly) && report.monthly.length) {
    drawBarChart(doc, report.monthly);
    doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text("Balance trend", PAGE_MARGIN, doc.y);
    doc.y += 2;
    drawBalanceLine(doc, report.monthly);
  }

  // Categories
  ensureSpace(doc, 120);
  drawSectionTitle(doc, "Spending by category", "Top categories across all recorded expenses.");
  if (Array.isArray(report.categories) && report.categories.length) {
    drawCategoryBars(doc, report.categories);
  } else {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text("No categorised expenses are available.", PAGE_MARGIN, doc.y);
    doc.y += 18;
  }

  // Income sources
  if (Array.isArray(report.incomeSources) && report.incomeSources.length) {
    drawSectionTitle(doc, "Income sources", "Where the income came from.");
    drawCategoryBars(
      doc,
      report.incomeSources.map((source) => ({
        name: source.name,
        amount: source.amount,
        share: source.share || 0,
      })),
    );
  }

  // Budgets
  ensureSpace(doc, 100);
  drawSectionTitle(doc, "Budget performance", "Spending against active budget limits this period.");
  drawBudgetRows(doc, Array.isArray(report.budgets) ? report.budgets : []);

  // Obligations
  const obligations = report.obligations || {};
  ensureSpace(doc, 90);
  drawSectionTitle(doc, "Obligations and commitments", "Money that is already promised.");
  drawKeyValueRows(doc, [
    { label: "Unpaid bills", value: `${num(obligations.pendingBillsCount)} · ${inr(obligations.pendingBillsTotal)}` },
    { label: "Active recurring plans", value: `${num(obligations.recurringCount)}`, bold: true },
    { label: "Recurring cost per month", value: inr(obligations.recurringMonthlyExpense), color: NEGATIVE },
    { label: "Recurring income per month", value: inr(obligations.recurringMonthlyIncome), color: POSITIVE },
  ]);
  if (Array.isArray(obligations.bills) && obligations.bills.length) {
    drawKeyValueRows(
      doc,
      obligations.bills.map((bill) => ({
        label: bill.name,
        value: `${inr(bill.amount)} · due ${bill.dueDate ? new Date(bill.dueDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—"}`,
      })),
    );
  }

  // Anomalies
  ensureSpace(doc, 90);
  drawSectionTitle(doc, "Risk watch: unusual activity", "Transactions that differed from your usual pattern.");
  if (Array.isArray(report.anomalies) && report.anomalies.length) {
    drawBulletCards(
      doc,
      report.anomalies.map((anomaly) => ({
        title: `${anomaly.title} · ${inr(anomaly.amount)}`,
        detail: anomaly.reason,
        tone: String(anomaly.severity).toLowerCase() === "high" ? NEGATIVE : WARNING,
      })),
    );
  } else {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text("No unusual spending was detected in this period.", PAGE_MARGIN, doc.y);
    doc.y += 18;
  }

  // Recommendations
  if (Array.isArray(report.recommendations) && report.recommendations.length) {
    ensureSpace(doc, 90);
    drawSectionTitle(doc, "Recommended next steps", "Practical actions based on this report.");
    drawBulletCards(
      doc,
      report.recommendations.map((item) => ({
        title: `${item.title} (${item.priority})`,
        detail: item.description || item.nextStep,
        tone: PRIMARY,
      })),
    );
  }

  // Tips
  ensureSpace(doc, 90);
  drawSectionTitle(doc, "Report tips", "Small habits that improve the next report.");
  drawBulletCards(
    doc,
    (report.tips || []).map((tip) => ({ title: tip })),
    { color: PRIMARY },
  );

  // Recent records
  ensureSpace(doc, 110);
  drawSectionTitle(
    doc,
    "Recent expense records",
    `Showing the newest ${num(report.records?.showing)} of ${num(report.records?.count)} records. Totals above cover all records.`,
  );
  drawRecords(doc, Array.isArray(report.records?.latest) ? report.records.latest : []);

  // Notes
  const confidence = report.confidence;
  if (confidence) {
    ensureSpace(doc, 70);
    drawSectionTitle(doc, "Data notes", "How far to trust the analysis.");
    drawKeyValueRows(doc, [
      { label: "Data confidence", value: String(confidence.level || "low").toUpperCase(), bold: true },
      {
        label: "Detail limit",
        value: `Latest ${num(report.records?.detailLimit, DETAIL_LIMIT)} records in this PDF`,
      },
    ]);
    if (Array.isArray(confidence.limitations) && confidence.limitations.length) {
      drawBulletCards(
        doc,
        confidence.limitations.map((limitation) => ({ title: limitation })),
        { color: WARNING },
      );
    }
  }

  // Footers with page numbers
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    const oldBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("Helvetica")
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        `FinTrack financial report · page ${index + 1} of ${range.count}`,
        PAGE_MARGIN,
        doc.page.height - 28,
        { width: CONTENT_WIDTH, align: "center", lineBreak: false },
      );
    doc.page.margins.bottom = oldBottom;
  }

  return doc;
};

module.exports = {
  DETAIL_LIMIT,
  PDF_RECORD_ROWS,
  analyzeReportData,
  buildReport,
  collectRawReportData,
  writePdfReport,
};
