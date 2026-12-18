const mongoose = require("mongoose");
const ExpenseModel = require("../models/ExpenseModel");
const IncomeModel = require("../models/IncomeModel");
const CategoryModel = require("../models/CategoryModel");
const BillModel = require("../models/BillModel");
const RecurringModel = require("../models/RecurringModel");
const GoalModel = require("../modules/goals/models/GoalModel");
const { NotFoundError } = require("../errors/AppError");
const { generateFinancialIntelligence } = require("../modules/financial-intelligence/services/financial-intelligence.service");
const investmentService = require("../modules/investments/investment.service");
const marketDataService = require("../modules/investments/market-data.service");
const { generateFinancialForecast } = require("../modules/financial-forecasting/services/financial-forecast.service");

// One report engine: turns raw ledger data into an analysed report and
// renders the same report as a PDF with vector charts.

const PDF_RECORD_ROWS = 50;
const DETAIL_LIMIT = Number(process.env.REPORT_DETAIL_LIMIT) || 1000;
const MONTH_WINDOW = 12;
const FORECAST_HORIZON_MONTHS = 3;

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

const clampPct = (value) => Math.max(0, Math.min(100, num(value)));

const round1 = (value) => Math.round(num(value) * 10) / 10;

const SEVERITY_ORDER = { high: 3, medium: 2, low: 1, info: 0 };

const toneForLevel = (level) => {
  if (level === "high") return "high";
  if (level === "medium") return "medium";
  if (level === "low") return "low";
  return "info";
};

// Detailed risk register: each item carries the evidence and a practical action.
const buildRiskRegister = ({
  now,
  savingsRate,
  expenseRatio,
  balance,
  totalIncome,
  totalExpense,
  activeMonths,
  monthly,
  categoryRows,
  incomeSources,
  budgets,
  overBudgets,
  anomalies,
  pendingBills,
  recurringRatio,
  recurringMonthlyExpense,
  avgMonthlyIncome,
  comparison,
  dataConfidence,
  intelligence,
}) => {
  const risks = [];
  const add = (risk) => {
    if (!risk || !risk.title) return;
    risks.push({
      id: risk.id || `risk-${risks.length + 1}`,
      category: risk.category || "general",
      level: ["high", "medium", "low", "info"].includes(risk.level) ? risk.level : "info",
      title: risk.title,
      evidence: risk.evidence || "",
      impact: risk.impact || null,
      action: risk.action || "",
    });
  };

  if (savingsRate === null) {
    add({
      id: "savings-rate",
      category: "cash-flow",
      level: "info",
      title: "Savings rate cannot be measured",
      evidence: "No income is recorded, so the gap between income and spending is unknown.",
      action: "Add income records so savings and risk checks become meaningful.",
    });
  } else if (savingsRate < 0) {
    add({
      id: "savings-rate",
      category: "cash-flow",
      level: "high",
      title: "Spending is higher than income",
      evidence: `Expenses use ${pct(expenseRatio)} of recorded income, leaving a shortfall of ${inr(Math.abs(balance))}.`,
      impact: `Average monthly shortfall: ${inr(Math.abs(balance) / Math.max(activeMonths, 1))}`,
      action: "Cut non-essential spending and review active recurring plans before adding new costs.",
    });
  } else if (savingsRate < 20) {
    const gap = Math.max(0, 0.2 * totalIncome - balance);
    add({
      id: "savings-rate",
      category: "savings",
      level: savingsRate < 10 ? "medium" : "low",
      title: "Savings rate is below the 20% planning target",
      evidence: `You keep ${pct(savingsRate)} of income after expenses; the planning target is 20%.`,
      impact: gap > 0 ? `Additional savings needed over the recorded period: ${inr(gap)}` : null,
      action: "Set aside savings as soon as income arrives, before variable spending.",
    });
  } else {
    add({
      id: "savings-rate",
      category: "savings",
      level: "low",
      title: "Savings rate meets the planning target",
      evidence: `You keep ${pct(savingsRate)} of income after expenses, at or above the 20% target.`,
      action: "Keep the same savings habit as income and expenses change.",
    });
  }

  const expenseGrowth = num(comparison.totalExpensesChange, NaN);
  if (Number.isFinite(expenseGrowth) && expenseGrowth > 20) {
    add({
      id: "expense-growth",
      category: "spending",
      level: expenseGrowth > 50 ? "high" : "medium",
      title: `Expenses grew ${pct(expenseGrowth, 1)} against the previous period`,
      evidence: `Current expenses are ${inr(totalExpense)} against ${inr(comparison.baselineExpenses)} in the comparable prior period.`,
      action: "Find which categories drove the increase and set a limit for the next period.",
    });
  }

  if (overBudgets.length > 0) {
    const totalOver = overBudgets.reduce(
      (sum, budget) => sum + Math.max(0, num(budget.spending) - num(budget.budget)),
      0,
    );
    const worst = overBudgets[0];
    add({
      id: "budget-overrun",
      category: "budget",
      level: num(worst.utilizationPct) >= 120 ? "high" : "medium",
      title: `${overBudgets.length} budget${overBudgets.length === 1 ? "" : "s"} over limit`,
      evidence: overBudgets
        .slice(0, 4)
        .map((b) => `${b.category} at ${pct(b.utilizationPct)} (${inr(b.spending)} of ${inr(b.budget)})`)
        .join("; ") + ".",
      impact: `Overspend above limits: ${inr(totalOver)}`,
      action: `Reduce spending in ${overBudgets.map((b) => b.category).slice(0, 3).join(", ")} by about ${inr(totalOver)} to return to the limit.`,
    });
  } else if (budgets.some((b) => b.status === "watch")) {
    const watch = budgets.filter((b) => b.status === "watch");
    add({
      id: "budget-watch",
      category: "budget",
      level: "low",
      title: `${watch.length} budget${watch.length === 1 ? "" : "s"} near the limit`,
      evidence: watch.slice(0, 4).map((b) => `${b.category} at ${pct(b.utilizationPct)}`).join("; ") + ".",
      action: "Slow spending in these categories so they stay within the limit.",
    });
  }

  if (pendingBills.length > 0) {
    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    const totalDue = pendingBills.reduce((sum, bill) => sum + bill.amount, 0);
    const overdue = pendingBills.filter(
      (bill) => bill.dueDate && new Date(bill.dueDate).getTime() < nowMs,
    );
    const dueRatio = avgMonthlyIncome > 0 ? totalDue / avgMonthlyIncome : null;
    const nextBill = pendingBills.find((bill) => bill.dueDate) || pendingBills[0];
    add({
      id: "pending-bills",
      category: "obligations",
      level:
        overdue.length > 0 || (dueRatio !== null && dueRatio >= 0.4)
          ? "high"
          : dueRatio !== null && dueRatio >= 0.2
            ? "medium"
            : "low",
      title: `${pendingBills.length} unpaid bill${pendingBills.length === 1 ? "" : "s"} total ${inr(totalDue)}`,
      evidence: [
        overdue.length > 0 ? `${overdue.length} past the due date` : "None are past due",
        nextBill?.dueDate
          ? `next due ${new Date(nextBill.dueDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`
          : null,
        dueRatio !== null ? `${pct(dueRatio * 100)} of average monthly income` : null,
      ]
        .filter(Boolean)
        .join("; ") + ".",
      impact: `Amount due: ${inr(totalDue)}`,
      action: "Pay the nearest due date first and reserve funds for the rest before spending on optional items.",
    });
  }

  const ratio = Number.isFinite(recurringRatio)
    ? recurringRatio
    : avgMonthlyIncome > 0
      ? recurringMonthlyExpense / avgMonthlyIncome
      : NaN;
  if (Number.isFinite(ratio) && ratio > 0.4) {
    const excess = Math.max(0, recurringMonthlyExpense - 0.4 * avgMonthlyIncome);
    add({
      id: "recurring-commitments",
      category: "obligations",
      level: ratio > 0.6 ? "high" : "medium",
      title: `Recurring commitments are ${pct(ratio * 100)} of monthly income`,
      evidence: `Active recurring plans cost about ${inr(recurringMonthlyExpense)} each month; the planning ceiling is 40% of income.`,
      impact: excess > 0 ? `Cost above the 40% ceiling: ${inr(excess)} per month` : null,
      action: "Review subscriptions and regular plans, and cancel those you no longer use.",
    });
  }

  if (incomeSources.length > 0 && incomeSources[0].share >= 60) {
    const top = incomeSources[0];
    add({
      id: "income-concentration",
      category: "income",
      level: top.share >= 80 ? "high" : "medium",
      title: `${pct(top.share)} of income comes from ${top.name}`,
      evidence: `Top source: ${top.name} with ${inr(top.amount)} across ${num(top.count)} record(s).`,
      action: "Build a second income source or hold a larger emergency fund while income depends on one source.",
    });
  }

  if (categoryRows.length > 0 && categoryRows[0].share >= 40) {
    const top = categoryRows[0];
    add({
      id: "spending-concentration",
      category: "spending",
      level: top.share >= 60 ? "high" : "medium",
      title: `${top.name} is ${pct(top.share)} of spending`,
      evidence: `${inr(top.amount)} spent in ${top.name} across ${num(top.count)} record(s).`,
      action: `Set a monthly cap for ${top.name} and review its largest repeat expenses.`,
    });
  }

  const activeMonthly = monthly.filter((month) => month.income > 0 || month.expense > 0);
  const negativeMonths = activeMonthly.filter((month) => month.net < 0);
  if (activeMonthly.length >= 2 && negativeMonths.length > 0) {
    add({
      id: "negative-months",
      category: "cash-flow",
      level: negativeMonths.length >= activeMonthly.length / 2 ? "medium" : "low",
      title: `Negative net cash flow in ${negativeMonths.length} of ${activeMonthly.length} active months`,
      evidence: `Months with spending above income: ${negativeMonths.slice(-4).map((m) => m.label).join(", ")}.`,
      action: "Compare those months with positive months to see which costs were avoidable.",
    });
  }

  if (anomalies.length > 0) {
    const highCount = anomalies.filter((a) => String(a.severity).toLowerCase() === "high").length;
    add({
      id: "unusual-transactions",
      category: "unusual-activity",
      level: highCount > 0 ? "high" : "medium",
      title: `${anomalies.length} unusual transaction${anomalies.length === 1 ? "" : "s"} detected`,
      evidence: `${highCount} marked high severity against your usual spending baseline.`,
      action: "Check each flagged transaction against receipts and correct its category if needed.",
    });
  }

  const incomeStability = intelligence?.metrics?.income?.incomeStability;
  if (Number.isFinite(incomeStability) && incomeStability < 0.3) {
    add({
      id: "income-stability",
      category: "income",
      level: "medium",
      title: "Income varies widely between receipt days",
      evidence: `Income stability score is ${pct(incomeStability * 100)}; a higher score means more even income timing.`,
      action: "Plan fixed costs against the lower end of usual income and keep a buffer for uneven months.",
    });
  }

  const unclassified = num(intelligence?.metrics?.obligations?.unclassifiedRecurringSchedules);
  if (unclassified > 0) {
    add({
      id: "unclassified-recurring",
      category: "data-quality",
      level: "info",
      title: `${unclassified} recurring plan${unclassified === 1 ? "" : "s"} not classified`,
      evidence: "Recurring plans without an income or expense type are excluded from commitment risk.",
      action: "Set each recurring plan as income or expense so the report includes it.",
    });
  }

  if (dataConfidence?.level === "low") {
    const limitations = Array.isArray(dataConfidence.limitations) ? dataConfidence.limitations : [];
    add({
      id: "limited-history",
      category: "data-quality",
      level: "info",
      title: "Limited history lowers confidence",
      evidence:
        limitations.slice(0, 2).join(" ") || "More recorded months improve the accuracy of trends and risk checks.",
      action: "Keep recording income and expenses for a few more months to strengthen the analysis.",
    });
  }

  risks.sort(
    (first, second) =>
      SEVERITY_ORDER[second.level] - SEVERITY_ORDER[first.level],
  );

  return risks.slice(0, 12);
};

// Market risk from recorded holdings and delayed public market data.
const buildMarketRisk = (raw = {}) => {
  const portfolio = raw.portfolio || null;
  const overview = raw.marketOverview || null;
  const holdings = Array.isArray(portfolio?.holdings) ? portfolio.holdings : [];
  const indices = (Array.isArray(overview?.indices) ? overview.indices : []).map((index) => {
    const price = Number(index?.price);
    const changePercent = Number(index?.changePercent);
    return {
      label: index?.label || index?.symbol || "Index",
      available: Boolean(index?.available),
      price: index?.price !== null && index?.price !== undefined && Number.isFinite(price) ? price : null,
      changePercent:
        index?.changePercent !== null &&
        index?.changePercent !== undefined &&
        Number.isFinite(changePercent)
          ? changePercent
          : null,
    };
  });

  const emptyPortfolio = {
    holdingCount: 0,
    pricedHoldings: 0,
    unpricedHoldings: 0,
    invested: 0,
    pricedInvested: 0,
    currentValue: 0,
    pnl: 0,
    pnlPercent: null,
    dayChange: 0,
    dayChangePercent: null,
    topHolding: null,
    stockShare: null,
    fundShare: null,
  };

  if (!portfolio) {
    return {
      available: false,
      level: "unknown",
      summary: "Investment data could not be loaded, so market risk is not included for this report.",
      portfolio: emptyPortfolio,
      indices,
      factors: [],
      tips: [],
      dataNotes: ["Market data uses delayed public quotes and is not investment advice."],
    };
  }

  if (holdings.length === 0) {
    return {
      available: false,
      level: "none",
      summary: "No investments are recorded, so portfolio market risk is not measured. Add holdings in Investments to include market exposure.",
      portfolio: emptyPortfolio,
      indices,
      factors: [],
      tips: [
        "Record stocks and funds in Investments so the report can measure market exposure and concentration.",
      ],
      dataNotes: ["No market data was needed because no holdings are recorded."],
    };
  }

  const priced = holdings.filter(
    (holding) => holding?.currentValue !== null && holding?.currentValue !== undefined && Number.isFinite(Number(holding.currentValue)),
  );
  const unpricedCount = holdings.length - priced.length;
  const investedAll = holdings.reduce(
    (sum, holding) =>
      sum + num(holding.invested, num(holding.units) * num(holding.avgCost)),
    0,
  );
  const pricedInvested = priced.reduce(
    (sum, holding) =>
      sum + num(holding.invested, num(holding.units) * num(holding.avgCost)),
    0,
  );
  const currentValue = priced.reduce((sum, holding) => sum + num(holding.currentValue), 0);
  const pnl = currentValue - pricedInvested;
  const pnlPercent = pricedInvested > 0 ? (pnl / pricedInvested) * 100 : null;
  let dayChange = 0;
  let hasDayChangeQuote = false;
  priced.forEach((holding) => {
    const change = Number(holding?.quote?.change);
    if (Number.isFinite(change)) {
      hasDayChangeQuote = true;
      dayChange += change * num(holding.units);
    }
  });
  const previousValue = currentValue - dayChange;
  const dayChangePercent =
    hasDayChangeQuote && previousValue > 0 ? (dayChange / previousValue) * 100 : null;
  const stockValue = priced
    .filter((holding) => holding.kind === "STOCK")
    .reduce((sum, holding) => sum + num(holding.currentValue), 0);
  const fundValue = priced
    .filter((holding) => holding.kind === "FUND")
    .reduce((sum, holding) => sum + num(holding.currentValue), 0);
  const sortedPriced = [...priced].sort(
    (first, second) => num(second.currentValue) - num(first.currentValue),
  );
  const top = sortedPriced[0] || null;
  const topShare = top && currentValue > 0 ? (num(top.currentValue) / currentValue) * 100 : null;

  const factors = [];
  if (priced.length === 0) {
    factors.push({
      level: "info",
      title: "No live rupee price is available for the recorded holdings",
      detail: `${holdings.length} holding(s) are recorded, but live quotes are unavailable. Market value and profit or loss cannot be measured.`,
      action: "Retry later or fix the stored symbol in Investments.",
    });
  } else if (top && topShare !== null) {
    factors.push({
      level: topShare >= 60 ? "high" : topShare >= 40 ? "medium" : "low",
      title: `${top.name} is ${pct(topShare, 1)} of market value`,
      detail: `Largest holding: ${top.name} (${top.symbol || "symbol not set"}) at ${inr(top.currentValue)} of ${inr(currentValue)} priced market value.`,
      action:
        topShare >= 40
          ? "Consider spreading new investments across other holdings or a broad index fund to reduce single-holding risk."
          : "Keep watching the largest holding share as prices change.",
    });
  }

  if (dayChangePercent !== null) {
    const move = Math.abs(dayChangePercent);
    factors.push({
      level: move >= 3 ? "high" : move >= 1.5 ? "medium" : "low",
      title: `Priced portfolio moved ${pct(dayChangePercent, 1)} today`,
      detail: `Observed day change is ${inr(dayChange)} across priced holdings.`,
      action: "A single-day move is normal market variation; check your goal and time horizon before changing holdings.",
    });
  }

  const withChange = indices.filter((index) => index.available && index.changePercent !== null);
  if (withChange.length > 0) {
    const worst = [...withChange].sort(
      (first, second) => first.changePercent - second.changePercent,
    )[0];
    factors.push({
      level: worst.changePercent <= -2 ? "high" : worst.changePercent <= -1 ? "medium" : "low",
      title: `Market index check: ${worst.label} ${pct(worst.changePercent, 1)}`,
      detail: withChange
        .map((index) => `${index.label} ${index.changePercent >= 0 ? "+" : ""}${pct(index.changePercent, 1)}`)
        .join(", "),
      action: "Broad market moves affect market-linked holdings; review long-term goals instead of reacting to one day.",
    });
  } else if (indices.length > 0) {
    factors.push({
      level: "info",
      title: "Market index data is unavailable",
      detail: "Index moves could not be fetched, so market-wide context is not included.",
      action: "Retry the report later for market index context.",
    });
  }

  if (Number.isFinite(pnlPercent) && pnlPercent <= -10) {
    factors.push({
      level: pnlPercent <= -20 ? "high" : "medium",
      title: `Unrealized loss of ${pct(Math.abs(pnlPercent), 1)} on priced holdings`,
      detail: `Priced market value ${inr(currentValue)} against cost ${inr(pricedInvested)} gives an unrealized profit or loss of ${inr(pnl)}.`,
      action: "Check whether each holding still fits your goal and time horizon before deciding to sell or hold.",
    });
  }

  if (unpricedCount > 0) {
    factors.push({
      level: "info",
      title: `${unpricedCount} holding${unpricedCount === 1 ? "" : "s"} without a live rupee price`,
      detail: "Market value, day change and profit or loss cover priced holdings only.",
      action: "Retry later or fix the stored symbol in Investments.",
    });
  }

  const levels = factors.map((factor) => factor.level);
  const level = priced.length === 0
    ? "unknown"
    : levels.includes("high")
      ? "high"
      : levels.includes("medium")
        ? "medium"
        : "low";

  const summary =
    level === "unknown"
      ? "Holdings are recorded, but no live rupee price is available, so market risk could not be measured."
      : level === "high"
        ? "Market-risk signals are high in your portfolio. Review concentration and recent price moves before adding exposure."
        : level === "medium"
          ? "Some market-risk signals need attention. Review the factors and tips below."
          : "No major concentration or one-day price stress is visible in your priced portfolio.";

  const tips = [];
  if (top && topShare !== null && topShare >= 40) {
    tips.push(
      `${top.name} is ${pct(topShare, 1)} of priced market value. Spread new investments across other holdings to reduce single-holding risk.`,
    );
  }
  if (unpricedCount > 0) {
    tips.push("Fix or retry unpriced holdings so the report can value your full portfolio.");
  }
  if (withChange.some((index) => index.changePercent <= -1)) {
    tips.push("A broad market fall affects many holdings at once. Keep your goal horizon in view before acting on one day.");
  }
  tips.push("Market quotes are delayed public data and are not investment advice.");

  const dataNotes = [
    `Quotes and indices use delayed public data${overview?.source ? ` (${overview.source})` : ""}.`,
    "Unrealized profit or loss compares live priced holdings with their recorded cost. Unpriced holdings are excluded from market value and profit or loss.",
    "Market risk is based only on your recorded holdings and observed market moves; it is not investment advice or a prediction.",
  ];

  return {
    available: true,
    level,
    summary,
    portfolio: {
      holdingCount: holdings.length,
      pricedHoldings: priced.length,
      unpricedHoldings: unpricedCount,
      invested: Math.round(investedAll * 100) / 100,
      pricedInvested: Math.round(pricedInvested * 100) / 100,
      currentValue: Math.round(currentValue * 100) / 100,
      pnl: Math.round(pnl * 100) / 100,
      pnlPercent: pnlPercent === null ? null : round1(pnlPercent),
      dayChange: Math.round(dayChange * 100) / 100,
      dayChangePercent: dayChangePercent === null ? null : round1(dayChangePercent),
      topHolding: top
        ? {
            name: top.name || "Holding",
            symbol: top.symbol || null,
            share: topShare === null ? null : round1(topShare),
          }
        : null,
      stockShare: currentValue > 0 ? round1((stockValue / currentValue) * 100) : null,
      fundShare: currentValue > 0 ? round1((fundValue / currentValue) * 100) : null,
    },
    indices,
    factors,
    tips,
    dataNotes,
  };
};

// Cash-flow outlook from the existing financial forecasting module.
const buildCashFlowOutlook = (raw = {}) => {
  const forecast = raw.forecast || null;
  const empty = {
    available: false,
    level: "unknown",
    summary: "A cash-flow outlook could not be generated for this report.",
    horizonMonths: FORECAST_HORIZON_MONTHS,
    openingCash: 0,
    period: null,
    baseline: null,
    confidence: null,
    expected: null,
    best: null,
    worst: null,
    monthly: [],
    risks: [],
    tips: [],
    warnings: [],
    dataNotes: [
      "FinTrack does not store your cash balance, so the outlook starts from zero opening cash and shows projected net cash flow.",
    ],
  };

  if (!forecast || !forecast.scenarios) return empty;

  const scenarioDefs = [
    ["expected", "Expected"],
    ["best", "Best case"],
    ["worst", "Worst case"],
  ];
  const scenarios = {};

  for (const [key, label] of scenarioDefs) {
    const source = forecast.scenarios[key];
    if (!source || !Array.isArray(source.monthly)) {
      scenarios[key] = null;
      continue;
    }

    const monthly = source.monthly.map((month) => ({
      month: month.month || null,
      label: monthLabel(month.month || ""),
      totalIncome: num(month.totalIncome),
      totalExpenses: num(month.totalExpenses),
      netCashFlow: num(month.netCashFlow),
      closingBalance: num(month.closingBalance),
      pendingBills: num(month.pendingBills),
      scheduledIncome: num(month.scheduledIncome),
      scheduledExpenses: num(month.scheduledExpenses),
    }));

    scenarios[key] = {
      label,
      description: source.description || "",
      totalIncome: num(source.totalIncome),
      totalExpenses: num(source.totalExpenses),
      netCashFlow: num(source.netCashFlow),
      closingBalance: num(source.closingBalance),
      monthly,
    };
  }

  const expected = scenarios.expected;
  if (!expected || expected.monthly.length === 0) {
    return {
      ...empty,
      summary: "The forecast did not return any monthly projection.",
    };
  }

  const negativeMonths = (scenario) =>
    scenario ? scenario.monthly.filter((month) => month.closingBalance < 0) : [];
  const lowest = (scenario) =>
    scenario.monthly.reduce(
      (min, month) => Math.min(min, month.closingBalance),
      scenario.monthly[0].closingBalance,
    );
  const expectedNegative = negativeMonths(expected);
  const worstNegative = negativeMonths(scenarios.worst);
  const minExpected = lowest(expected);
  const minWorst = scenarios.worst ? lowest(scenarios.worst) : null;
  const risks = [];

  if (expectedNegative.length > 0) {
    const first = expectedNegative[0];
    risks.push({
      level: "high",
      title: `Projected negative balance in ${expectedNegative.length} of ${expected.monthly.length} month(s)`,
      detail: `Expected closing cash flow falls to ${inr(minExpected)} in ${first.label}. Projected income is ${inr(expected.totalIncome)} against projected expenses of ${inr(expected.totalExpenses)}.`,
      action: `Reduce planned spending or move income earlier before ${first.label} to cover the projected shortfall of ${inr(Math.abs(minExpected))}.`,
    });
  } else if (worstNegative.length > 0) {
    risks.push({
      level: "medium",
      title: `Worst-case outlook turns negative in ${worstNegative.length} month(s)`,
      detail: `The illustrative worst case closes at ${inr(minWorst)} in ${worstNegative[0].label}. The expected case stays at or above zero.`,
      action: "Keep a cash buffer and review variable spending so a bad month does not push the balance below zero.",
    });
  } else {
    risks.push({
      level: "low",
      title: "No negative balance projected",
      detail: `Expected closing cash flow stays at or above zero across the ${expected.monthly.length}-month outlook; the lowest point is ${inr(minExpected)}.`,
      action: "Keep the buffer in place and update the outlook when income, bills or recurring plans change.",
    });
  }

  const tips = [];
  if (expectedNegative.length > 0) {
    tips.push(
      `Projected expenses are above projected income in ${expectedNegative.map((month) => month.label).join(", ")}. Cut optional costs or move income earlier.`,
    );
  }
  if (scenarios.worst && minWorst !== null && minWorst < 0) {
    tips.push(
      "The worst-case scenario also falls below zero. Build an emergency buffer before adding new recurring costs.",
    );
  }
  tips.push("Forecast results are estimates from recent history and known bills, not guarantees.");

  const level = expectedNegative.length > 0 ? "high" : worstNegative.length > 0 ? "medium" : "low";
  const summary =
    level === "high"
      ? "Projected spending is above projected income in one or more months. Review the size and timing of upcoming costs."
      : level === "medium"
        ? "The expected outlook stays at or above zero, but the worst-case scenario falls below zero."
        : "Projected income covers projected expenses across the outlook.";

  const warnings = Array.isArray(forecast.warnings)
    ? forecast.warnings.filter(Boolean)
    : [];
  const dataNotes = [
    "FinTrack does not store your cash balance. The outlook starts from zero opening cash, so closing values show cumulative net cash flow, not your bank balance.",
    `The projection uses the last 90 days of non-recurring records, active recurring plans and pending bills over ${expected.monthly.length} month(s).`,
    "Best and worst cases adjust only the historical baseline; they are illustrative and not guarantees.",
  ];

  return {
    available: true,
    level,
    summary,
    horizonMonths: forecast.forecastPeriod?.horizonMonths || FORECAST_HORIZON_MONTHS,
    openingCash: num(forecast.openingCash),
    period: forecast.forecastPeriod
      ? {
          startDate: forecast.forecastPeriod.startDate,
          endDate: forecast.forecastPeriod.endDate,
        }
      : null,
    baseline: forecast.historicalDailyBaseline || null,
    confidence: forecast.dataConfidence || null,
    expected,
    best: scenarios.best,
    worst: scenarios.worst,
    monthly: expected.monthly,
    risks,
    tips,
    warnings,
    dataNotes,
  };
};

// Saved goal progress first, then planning benchmarks when no goals are saved.
const buildGoals = ({
  now,
  savedGoals = [],
  savingsRate,
  balance,
  totalIncome,
  totalExpense,
  activeMonths,
  categories,
  incomeSources,
  budgets,
  overBudgets,
  recurringRatio,
  recurringMonthlyExpense,
  avgMonthlyIncome,
  avgMonthlyExpense,
  marketRisk,
}) => {
  const goals = [];
  const tracked = [];
  const surplus = avgMonthlyIncome - avgMonthlyExpense;
  const monthMs = 30.44 * 24 * 60 * 60 * 1000;

  (Array.isArray(savedGoals) ? savedGoals : []).forEach((item, index) => {
    const name = typeof item?.name === "string" && item.name.trim() ? item.name.trim() : "Goal";
    const target = num(item?.targetAmount);
    const saved = num(item?.savedAmount);
    if (!(target > 0)) return;

    const remaining = Math.max(0, target - saved);
    const progressPct = clampPct((saved / target) * 100);
    const parsedDate = item?.targetDate ? new Date(item.targetDate) : null;
    const targetDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
    const monthsLeft = targetDate
      ? Math.max(0, Math.ceil((targetDate.getTime() - now.getTime()) / monthMs))
      : null;
    const neededMonthly = remaining > 0 && monthsLeft ? remaining / monthsLeft : null;

    let status = "behind";
    if (remaining <= 0) {
      status = "achieved";
    } else if (targetDate && monthsLeft === 0) {
      status = "at-risk";
    } else if (neededMonthly !== null) {
      if (surplus > 0 && neededMonthly <= surplus) status = "on-track";
      else if (surplus > 0 && neededMonthly <= surplus * 1.5) status = "behind";
      else status = "at-risk";
    } else {
      status = progressPct >= 50 ? "on-track" : progressPct > 0 ? "behind" : "at-risk";
    }

    const dateText = targetDate
      ? targetDate.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: "UTC",
        })
      : null;

    const detailParts = [];
    if (remaining <= 0) {
      detailParts.push(`Goal reached: ${inr(saved)} saved of ${inr(target)}.`);
    } else {
      detailParts.push(`${inr(remaining)} left to reach ${inr(target)}.`);
      if (neededMonthly !== null) {
        detailParts.push(
          `Save about ${inr(neededMonthly)} each month for ${monthsLeft} month${monthsLeft === 1 ? "" : "s"} to meet ${dateText}.`,
        );
      } else if (targetDate) {
        detailParts.push(`The target date ${dateText} has passed.`);
      } else {
        detailParts.push("No target date is set, so the report shows saved progress only.");
      }
    }

    const tips = [];
    if (remaining <= 0) {
      tips.push("Goal reached. Keep the amount in a separate account or set a larger target.");
    } else {
      if (neededMonthly !== null) {
        tips.push(`Set aside about ${inr(neededMonthly)} each month for ${name}.`);
      }
      if (surplus > 0) {
        tips.push(`Your average monthly surplus is ${inr(surplus)}. Direct part of it to ${name} before variable spending.`);
      } else {
        tips.push(`Reduce expenses to create a monthly surplus for ${name}.`);
      }
      if (String(item?.type).toUpperCase() === "EMERGENCY_FUND") {
        tips.push("Keep the emergency fund in a separate account you can reach quickly.");
      }
    }

    tracked.push({
      id: `saved-goal-${item?._id ? String(item._id) : index + 1}`,
      title: name,
      type: item?.type || "SAVINGS",
      tracked: true,
      target: `${inr(target)}${dateText ? ` by ${dateText}` : ""}`,
      current: `${inr(saved)} (${pct(progressPct, 1)})`,
      progressPct: round1(progressPct),
      status,
      detail: detailParts.join(" "),
      tips,
    });
  });

  if (tracked.length > 0) {
    return tracked;
  }

  if (savingsRate === null) {
    goals.push({
      id: "savings-rate",
      title: "Savings rate",
      target: "20% of income",
      current: "Not measured",
      progressPct: null,
      status: "no-data",
      detail: "Record income to measure how much of it remains after expenses.",
      tips: ["Add income records so the report can size a savings target."],
    });
  } else {
    const gap = Math.max(0, 0.2 * totalIncome - balance);
    const monthlyGap = activeMonths > 0 ? gap / activeMonths : gap;
    goals.push({
      id: "savings-rate",
      title: "Savings rate",
      target: "20% of income",
      current: pct(savingsRate, 1),
      progressPct: clampPct((savingsRate / 20) * 100),
      status: savingsRate >= 20 ? "on-track" : savingsRate >= 10 ? "behind" : "at-risk",
      detail:
        gap > 0
          ? `Save ${inr(gap)} more over the recorded period (about ${inr(monthlyGap)} per month) to reach 20% of income.`
          : "You meet the 20% planning target.",
      tips:
        gap > 0
          ? [
              `Set aside about ${inr(monthlyGap)} each month from income before variable spending.`,
              ...(categories[0] && categories[0].share >= 40
                ? [`Start with ${categories[0].name}; it is ${pct(categories[0].share)} of your expenses.`]
                : []),
            ]
          : ["Keep the 20% target as income and expenses change."],
    });
  }

  const emergencyTarget = avgMonthlyExpense * 6;
  goals.push({
    id: "emergency-fund",
    title: "Emergency fund",
    target: `6 months of expenses (${inr(emergencyTarget)})`,
    current: "Not tracked",
    progressPct: null,
    status: "not-tracked",
    detail:
      "FinTrack does not store your cash balance, so it cannot measure progress. Six months of your average monthly spending is the planning target.",
    tips: [
      surplus > 0
        ? `Your average monthly surplus is ${inr(surplus)}. Move part of it into a separate liquid emergency fund.`
        : "Reduce expenses to create a monthly surplus for the emergency fund.",
      "Keep the emergency fund in a separate account you can reach quickly.",
    ],
  });

  if (budgets.length > 0) {
    const within = budgets.filter((budget) => num(budget.utilizationPct) <= 100);
    const totalOver = overBudgets.reduce(
      (sum, budget) => sum + Math.max(0, num(budget.spending) - num(budget.budget)),
      0,
    );
    goals.push({
      id: "budgets",
      title: "Budget limits",
      target: "All budgets at or under 100%",
      current: `${within.length} of ${budgets.length} within limit`,
      progressPct: clampPct((within.length / budgets.length) * 100),
      status:
        overBudgets.length === 0
          ? "on-track"
          : overBudgets.some((budget) => num(budget.utilizationPct) >= 120)
            ? "at-risk"
            : "behind",
      detail:
        overBudgets.length > 0
          ? `Over limit: ${overBudgets.map((budget) => budget.category).slice(0, 4).join(", ")}.`
          : "Every budget is within its configured limit.",
      tips:
        overBudgets.length > 0
          ? [
              `Reduce spending in over-limit categories by about ${inr(totalOver)} in total to return to the limits.`,
            ]
          : ["Review budget limits before the next period starts."],
    });
  } else {
    goals.push({
      id: "budgets",
      title: "Budget limits",
      target: "At least one active budget",
      current: "No budgets set",
      progressPct: null,
      status: "no-data",
      detail: "No budget limits are configured, so spending cannot be checked against them.",
      tips: ["Set a monthly budget for your largest spending categories."],
    });
  }

  if (Number.isFinite(recurringRatio)) {
    const excess = Math.max(0, recurringMonthlyExpense - 0.4 * avgMonthlyIncome);
    goals.push({
      id: "recurring-commitments",
      title: "Recurring commitments",
      target: "At or below 40% of monthly income",
      current: `${pct(recurringRatio * 100)} of monthly income`,
      progressPct: recurringRatio > 0 ? clampPct((0.4 / recurringRatio) * 100) : 100,
      status: recurringRatio <= 0.4 ? "on-track" : recurringRatio <= 0.6 ? "behind" : "at-risk",
      detail: `Active recurring plans cost about ${inr(recurringMonthlyExpense)} each month.`,
      tips:
        excess > 0
          ? [
              `Cancel or renegotiate at least ${inr(excess)} of monthly recurring costs to reach the 40% ceiling.`,
              "Review subscriptions and regular plans every month.",
            ]
          : ["Review active recurring plans each month and cancel unused ones."],
    });
  } else {
    goals.push({
      id: "recurring-commitments",
      title: "Recurring commitments",
      target: "At or below 40% of monthly income",
      current: "Not measured",
      progressPct: null,
      status: "no-data",
      detail: "Monthly-equivalent income is needed to measure recurring commitments.",
      tips: ["Add income records to measure recurring commitments."],
    });
  }

  if (categories.length > 0) {
    const top = categories[0];
    const excess = Math.max(0, num(top.amount) - totalExpense * 0.4);
    goals.push({
      id: "spending-concentration",
      title: "Spending concentration",
      target: "No category above 40% of spending",
      current: `${top.name}: ${pct(top.share, 1)}`,
      progressPct: top.share > 0 ? clampPct((40 / top.share) * 100) : 100,
      status: top.share <= 40 ? "on-track" : top.share <= 60 ? "behind" : "at-risk",
      detail: `${inr(top.amount)} spent in ${top.name}.`,
      tips:
        excess > 0
          ? [`Reduce ${top.name} spending by about ${inr(excess)} to bring it below 40% of total spending.`]
          : ["Keep your largest category below 40% of spending."],
    });
  }

  if (incomeSources.length > 0 && totalIncome > 0) {
    const top = incomeSources[0];
    goals.push({
      id: "income-diversification",
      title: "Income diversification",
      target: "No income source above 60% of income",
      current: `${top.name}: ${pct(top.share, 1)}`,
      progressPct: top.share > 0 ? clampPct((60 / top.share) * 100) : 100,
      status: top.share <= 60 ? "on-track" : top.share <= 80 ? "behind" : "at-risk",
      detail: `${top.name} provides ${inr(top.amount)} of recorded income.`,
      tips:
        top.share > 60
          ? ["Build a second income source or hold a larger emergency fund while one source provides most income."]
          : ["Keep income records complete to track diversification."],
    });
  }

  if (marketRisk?.available && marketRisk.portfolio?.topHolding?.share !== null && marketRisk.portfolio?.topHolding?.share !== undefined) {
    const top = marketRisk.portfolio.topHolding;
    goals.push({
      id: "investment-diversification",
      title: "Investment diversification",
      target: "No holding above 60% of market value",
      current: `${top.name}: ${pct(top.share, 1)}`,
      progressPct: top.share > 0 ? clampPct((60 / top.share) * 100) : 100,
      status: top.share <= 60 ? "on-track" : top.share <= 75 ? "behind" : "at-risk",
      detail: `Largest holding share of priced market value (${inr(marketRisk.portfolio.currentValue)}).`,
      tips:
        top.share > 60
          ? [`Avoid adding more to ${top.name}; spread new investments across other holdings or a broad index fund.`]
          : ["Keep reviewing holding concentration as prices change."],
    });
  }

  return goals;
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
  const monthlyIncomeAverage = totalIncome / activeMonths;
  const monthlyExpenseAverage = totalExpense / activeMonths;

  const marketRisk = buildMarketRisk(raw);
  const cashFlowOutlook = buildCashFlowOutlook(raw);
  const riskRegister = buildRiskRegister({
    now,
    savingsRate,
    expenseRatio,
    balance,
    totalIncome,
    totalExpense,
    activeMonths,
    monthly,
    categoryRows: categories,
    incomeSources,
    budgets,
    overBudgets,
    anomalies,
    pendingBills,
    recurringRatio,
    recurringMonthlyExpense,
    avgMonthlyIncome: monthlyIncomeAverage,
    comparison,
    dataConfidence,
    intelligence,
  });
  const goals = buildGoals({
    now,
    savedGoals: Array.isArray(raw.savedGoals) ? raw.savedGoals : [],
    savingsRate,
    balance,
    totalIncome,
    totalExpense,
    activeMonths,
    categories,
    incomeSources,
    budgets,
    overBudgets,
    recurringRatio,
    recurringMonthlyExpense,
    avgMonthlyIncome: monthlyIncomeAverage,
    avgMonthlyExpense: monthlyExpenseAverage,
    marketRisk,
  });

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
  for (const tip of [
    ...(cashFlowOutlook.tips || []),
    ...goals.flatMap((goal) => goal.tips || []),
    ...(marketRisk.tips || []),
  ]) {
    if (tip && !tips.includes(tip)) tips.push(tip);
  }
  const uniqueTips = [...new Set(tips)].slice(0, 12);

  const latest = (raw.recentExpenses || []).map((expense, index) => ({
    id: expense?._id ? String(expense._id) : `${index}`,
    description:
      typeof expense?.description === "string" && expense.description.trim()
        ? expense.description
        : "Expense",
    amount: num(expense?.amount),
    date: expense?.date || null,
  }));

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
    riskRegister,
    marketRisk,
    cashFlowOutlook,
    goals,
    anomalies,
    recommendations,
    records: {
      count: expenseCount,
      showing: Math.min(latest.length, PDF_RECORD_ROWS),
      detailLimit: DETAIL_LIMIT,
      latest: latest.slice(0, PDF_RECORD_ROWS),
    },
    tips: uniqueTips,
    confidence: dataConfidence
      ? {
          level: dataConfidence.level || "low",
          limitations: Array.isArray(dataConfidence.limitations) ? dataConfidence.limitations : [],
        }
      : null,
    intelligenceAvailable: Boolean(intelligence),
  };
};

const collectInvestmentData = async (userId) => {
  try {
    const portfolio = await investmentService.getPortfolio(userId);
    let marketOverview = null;

    if (Array.isArray(portfolio?.holdings) && portfolio.holdings.length > 0) {
      try {
        marketOverview = await marketDataService.marketOverview();
      } catch {
        marketOverview = null;
      }
    }

    return { portfolio, marketOverview };
  } catch {
    return { portfolio: null, marketOverview: null };
  }
};

const collectGoalData = async (userId) => {
  try {
    return await GoalModel.find({ userID: userId })
      .sort({ createdAt: 1 })
      .select("name type targetAmount savedAmount targetDate notes")
      .lean();
  } catch {
    return [];
  }
};

const collectForecastData = async (userId, now) => {
  try {
    return await generateFinancialForecast({
      userId,
      openingCash: 0,
      horizonMonths: FORECAST_HORIZON_MONTHS,
      now,
    });
  } catch {
    return null;
  }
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
    investmentData,
    savedGoals,
    forecast,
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
    collectInvestmentData(objectId),
    collectGoalData(objectId),
    collectForecastData(objectId, now),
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
    portfolio: investmentData.portfolio,
    marketOverview: investmentData.marketOverview,
    savedGoals,
    forecast,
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

  // Detailed risk register
  if (Array.isArray(report.riskRegister) && report.riskRegister.length) {
    ensureSpace(doc, 90);
    drawSectionTitle(doc, "Detailed risk register", "Each finding shows the evidence and a practical action.");
    drawBulletCards(
      doc,
      report.riskRegister.map((risk) => ({
        title: `${risk.title} (${String(risk.level).toUpperCase()})`,
        detail: [
          risk.evidence,
          risk.impact ? `Impact: ${risk.impact}` : "",
          risk.action ? `Action: ${risk.action}` : "",
        ]
          .filter(Boolean)
          .join(" "),
        tone:
          risk.level === "high"
            ? NEGATIVE
            : risk.level === "medium"
              ? WARNING
              : risk.level === "low"
                ? POSITIVE
                : PRIMARY,
      })),
    );
  }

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

  // Cash-flow outlook
  const outlook = report.cashFlowOutlook || {};
  ensureSpace(doc, 110);
  drawSectionTitle(doc, "Cash-flow outlook", "Projected income, expenses and negative balance risks from the forecasting module.");
  if (!outlook.available) {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(
      String(outlook.summary || "A cash-flow outlook could not be generated for this report."),
      PAGE_MARGIN,
      doc.y,
      { width: CONTENT_WIDTH },
    );
    doc.y += 10;
  } else {
    const expected = outlook.expected || {};
    const outlookTone =
      outlook.level === "high" ? NEGATIVE : outlook.level === "medium" ? WARNING : outlook.level === "low" ? POSITIVE : MUTED;
    drawStatTiles(doc, [
      { label: "Projected income", value: inr(expected.totalIncome), color: POSITIVE, hint: `${num(outlook.horizonMonths)} month outlook` },
      { label: "Projected expenses", value: inr(expected.totalExpenses), color: NEGATIVE },
      {
        label: "Net cash flow",
        value: inr(expected.netCashFlow),
        color: num(expected.netCashFlow) < 0 ? NEGATIVE : POSITIVE,
        hint: "Starts from zero opening cash",
      },
      {
        label: "Closing flow",
        value: inr(expected.closingBalance),
        color: num(expected.closingBalance) < 0 ? NEGATIVE : POSITIVE,
        hint: "Cumulative net flow, not a bank balance",
      },
    ]);
    doc.font("Helvetica-Bold").fontSize(9).fillColor(outlookTone).text(
      `Outlook risk level: ${String(outlook.level || "unknown").toUpperCase()}`,
      PAGE_MARGIN,
      doc.y,
    );
    doc.y += 2;
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(String(outlook.summary || ""), PAGE_MARGIN, doc.y, {
      width: CONTENT_WIDTH,
    });
    doc.y += 8;

    if (Array.isArray(outlook.monthly) && outlook.monthly.length) {
      drawKeyValueRows(
        doc,
        outlook.monthly.map((month) => ({
          label: month.label || month.month,
          value: `Income ${inr(month.totalIncome)} · Expenses ${inr(month.totalExpenses)} · Net ${inr(month.netCashFlow)} · Closing ${inr(month.closingBalance)}`,
          color: month.closingBalance < 0 ? NEGATIVE : INK,
        })),
      );
    }

    drawBulletCards(
      doc,
      (outlook.risks || []).map((risk) => ({
        title: `${risk.title} (${String(risk.level).toUpperCase()})`,
        detail: [risk.detail, risk.action ? `Action: ${risk.action}` : ""].filter(Boolean).join(" "),
        tone:
          risk.level === "high" ? NEGATIVE : risk.level === "medium" ? WARNING : risk.level === "low" ? POSITIVE : PRIMARY,
      })),
    );
    if (Array.isArray(outlook.tips) && outlook.tips.length) {
      drawBulletCards(
        doc,
        outlook.tips.map((tip) => ({ title: tip })),
        { color: PRIMARY },
      );
    }
    if (Array.isArray(outlook.warnings) && outlook.warnings.length) {
      drawBulletCards(
        doc,
        outlook.warnings.map((warning) => ({ title: `Forecast note: ${warning}` })),
        { color: WARNING },
      );
    }
    if (Array.isArray(outlook.dataNotes) && outlook.dataNotes.length) {
      doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(outlook.dataNotes.join(" "), PAGE_MARGIN, doc.y, {
        width: CONTENT_WIDTH,
      });
      doc.y += 12;
    }
  }

  // Market risk
  const marketRisk = report.marketRisk || {};
  const marketPortfolio = marketRisk.portfolio || {};
  ensureSpace(doc, 100);
  drawSectionTitle(doc, "Market risk and investments", "Market exposure from your recorded holdings and public quotes.");
  if (!marketRisk.available) {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(
      String(marketRisk.summary || "No investments are recorded, so market risk is not measured."),
      PAGE_MARGIN,
      doc.y,
      { width: CONTENT_WIDTH },
    );
    doc.y += 10;
  } else {
    const marketTone =
      marketRisk.level === "high" ? NEGATIVE : marketRisk.level === "medium" ? WARNING : marketRisk.level === "low" ? POSITIVE : MUTED;
    drawStatTiles(doc, [
      {
        label: "Priced market value",
        value: inr(marketPortfolio.currentValue),
        color: INK,
        hint: `${num(marketPortfolio.pricedHoldings)} priced / ${num(marketPortfolio.holdingCount)} holdings`,
      },
      {
        label: "Priced cost",
        value: inr(marketPortfolio.pricedInvested),
        hint: `All holdings cost ${inr(marketPortfolio.invested)}`,
      },
      {
        label: "Unrealized P/L",
        value: inr(marketPortfolio.pnl),
        color: num(marketPortfolio.pnl) < 0 ? NEGATIVE : POSITIVE,
        hint:
          marketPortfolio.pnlPercent === null || marketPortfolio.pnlPercent === undefined
            ? "Priced holdings only"
            : pct(marketPortfolio.pnlPercent, 1),
      },
      {
        label: "Day change",
        value: inr(marketPortfolio.dayChange),
        color: num(marketPortfolio.dayChange) < 0 ? NEGATIVE : POSITIVE,
        hint:
          marketPortfolio.dayChangePercent === null || marketPortfolio.dayChangePercent === undefined
            ? "Observed day move"
            : pct(marketPortfolio.dayChangePercent, 1),
      },
    ]);
    doc.font("Helvetica-Bold").fontSize(9).fillColor(marketTone).text(
      `Market risk level: ${String(marketRisk.level || "unknown").toUpperCase()}`,
      PAGE_MARGIN,
      doc.y,
    );
    doc.y += 2;
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(String(marketRisk.summary || ""), PAGE_MARGIN, doc.y, {
      width: CONTENT_WIDTH,
    });
    doc.y += 10;

    const availableIndices = (Array.isArray(marketRisk.indices) ? marketRisk.indices : []).filter(
      (index) => index.available,
    );
    if (availableIndices.length) {
      drawKeyValueRows(
        doc,
        availableIndices.map((index) => ({
          label: index.label,
          value: `${index.price === null || index.price === undefined ? "—" : index.price.toLocaleString("en-IN")} · ${
            index.changePercent === null || index.changePercent === undefined
              ? "—"
              : `${index.changePercent >= 0 ? "+" : ""}${pct(index.changePercent, 1)}`
          }`,
          color: num(index.changePercent) < 0 ? NEGATIVE : POSITIVE,
        })),
      );
    }

    drawBulletCards(
      doc,
      (marketRisk.factors || []).map((factor) => ({
        title: factor.title,
        detail: [factor.detail, factor.action ? `Action: ${factor.action}` : ""].filter(Boolean).join(" "),
        tone:
          factor.level === "high"
            ? NEGATIVE
            : factor.level === "medium"
              ? WARNING
              : factor.level === "low"
                ? POSITIVE
                : PRIMARY,
      })),
    );
    if (Array.isArray(marketRisk.tips) && marketRisk.tips.length) {
      drawBulletCards(
        doc,
        marketRisk.tips.map((tip) => ({ title: tip })),
        { color: PRIMARY },
      );
    }
    if (Array.isArray(marketRisk.dataNotes) && marketRisk.dataNotes.length) {
      doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(marketRisk.dataNotes.join(" "), PAGE_MARGIN, doc.y, {
        width: CONTENT_WIDTH,
      });
      doc.y += 12;
    }
  }

  // Goals and improvement tips
  if (Array.isArray(report.goals) && report.goals.length) {
    ensureSpace(doc, 90);
    drawSectionTitle(doc, "Goals and improvement tips", "Progress against your saved goals, or planning targets when none are saved.");
    drawBulletCards(
      doc,
      report.goals.map((goal) => ({
        title: `${goal.title} · ${String(goal.status || "").replace(/-/g, " ")}`,
        detail: [
          `Current: ${goal.current} | Target: ${goal.target}`,
          goal.detail,
          ...(Array.isArray(goal.tips) ? goal.tips.map((tip) => `Tip: ${tip}`) : []),
        ]
          .filter(Boolean)
          .join(" "),
        tone:
          goal.status === "at-risk"
            ? NEGATIVE
            : goal.status === "behind"
              ? WARNING
              : goal.status === "on-track" || goal.status === "achieved"
                ? POSITIVE
                : PRIMARY,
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
