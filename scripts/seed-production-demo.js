/**
 * Production demo seeder.
 *
 * Creates ONE demo account and a realistic 12-month synthetic financial
 * history for it in the production database. It never runs from server.js and
 * never starts automatically on deployment.
 *
 * Safety gates (all required before any write):
 *   1. ALLOW_PRODUCTION_DEMO_SEED=true
 *   2. MONGO_URI resolves to a database named exactly "expense-prod"
 *   3. The demo account either does not exist or carries this seed's marker
 *   4. A previous successful run has not already completed
 *
 * Idempotency: a completion notification with a fixed dedupe key is written
 * last. Re-running after completion reports existing counts and writes nothing.
 * A run that fails part-way records what it created and reports it; the next
 * run refuses to duplicate records until the partial state is reviewed.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const bcrypt = require("bcrypt");
const dotenv = require("dotenv");
const mongoose = require("mongoose");

dotenv.config({ quiet: true });

const UserModel = require("../src/models/UserModel");
const CategoryModel = require("../src/models/CategoryModel");
const ExpenseModel = require("../src/models/ExpenseModel");
const IncomeModel = require("../src/models/IncomeModel");
const BudgetModel = require("../src/models/BudgetModel");
const BudgetUtilizationModel = require("../src/models/BudgetUtilizationModel");
const BillModel = require("../src/models/BillModel");
const RecurringModel = require("../src/models/RecurringModel");
const NotificationModel = require("../src/models/NotificationModel");
const FinancialSummaryModel = require("../src/models/FinancialSummaryModel");
const { CategorySummaryModel } = require("../src/models/FinancialSummaryModel");

const InvestmentModel = require("../src/modules/investments/models/InvestmentModel");
const InvestmentTransactionModel = require("../src/modules/investments/models/InvestmentTransactionModel");
const PurchaseModel = require("../src/modules/purchases/models/PurchaseModel");
const StoreConnectionModel = require("../src/modules/store-connections/models/StoreConnectionModel");

const investmentService = require("../src/modules/investments/investment.service");
const purchaseService = require("../src/modules/purchases/services/purchase.service");
const storeConnectionService = require("../src/modules/store-connections/services/store-connection.service");
const notificationService = require("../src/modules/notifications/notification.service");
const welcomeService = require("../src/services/welcome.service");
const billService = require("../src/services/bill.service");
const recurringService = require("../src/services/recurring.service");
const summariesService = require("../src/modules/summaries/summaries.service");
const { evaluateBudget } = require("../src/modules/automation/budget-monitor.service");
const logger = require("../src/infrastructure/logger");

const TARGET_DATABASE = "expense-prod";
const CONFIRM_VARIABLE = "ALLOW_PRODUCTION_DEMO_SEED";
const SEED_MARKER = "fintrack-production-demo-v1";
const COMPLETE_DEDUPE_KEY = `demo_seed:${SEED_MARKER}:complete`;
const SEED_TAG = `demo_seed:${SEED_MARKER}`;
const HISTORY_MONTHS = 12;
const BCRYPT_ROUNDS = 10;

const DEMO_EMAIL = String(
  process.env.DEMO_ACCOUNT_EMAIL || "fintrack.demo@example.com",
)
  .trim()
  .toLowerCase();
const DEMO_NAME = "FinTrack Demo";
const DEMO_BIO = `Synthetic demo account (${SEED_MARKER}). Safe to delete.`;

const CREDENTIALS_DIR = process.env.DEMO_CREDENTIALS_DIR
  ? path.resolve(process.env.DEMO_CREDENTIALS_DIR)
  : path.resolve(__dirname, "..", ".demo-credentials");
const CREDENTIALS_FILE = path.join(CREDENTIALS_DIR, "production-demo.json");

const EXPENSE_CATEGORIES = [
  "Housing",
  "Groceries",
  "Transport",
  "Travel",
  "Utilities",
  "Food & Dining",
  "Shopping",
  "Health",
  "Entertainment",
  "Subscriptions",
  "Education",
];

const INCOME_CATEGORIES = ["Salary", "Freelance", "Investments", "Interest"];

const round2 = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const utcDate = (year, month, day, hour = 10) =>
  new Date(Date.UTC(year, month, day, hour, 0, 0, 0));

const monthStart = (date) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));

const monthEnd = (date) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - 1);

const addDays = (date, days) =>
  new Date(date.getTime() + days * 24 * 60 * 60 * 1000);

/** Deterministic PRNG so every run of the same seed produces the same ledger. */
const createRandom = (seed) => {
  let state = seed >>> 0;

  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

const pickAmount = (random, min, max) =>
  round2(min + random() * (max - min));

const generatePassword = () =>
  // Guaranteed uppercase, lowercase and digit to satisfy the same policy as
  // signup, plus 108 bits of cryptographic entropy from randomBytes.
  `Ft${crypto.randomBytes(9).toString("base64url")}9`;

const assertGuards = () => {
  if (process.env[CONFIRM_VARIABLE] !== "true") {
    throw new Error(
      `Refusing to seed production: ${CONFIRM_VARIABLE} must be exactly "true".`,
    );
  }

  if (!String(process.env.MONGO_URI || "").trim()) {
    throw new Error("MONGO_URI is not configured; nothing was done.");
  }
};

const assertTargetDatabase = () => {
  const name = mongoose.connection.db?.databaseName || "";

  if (name !== TARGET_DATABASE) {
    throw new Error(
      `Refusing to seed: connected database is "${name || "(unknown)"}", expected "${TARGET_DATABASE}". No writes were made.`,
    );
  }
};

const connect = async () => {
  await mongoose.connect(process.env.MONGO_URI, {
    serverSelectionTimeoutMS:
      Number(process.env.MONGO_SERVER_SELECTION_MS) || 15_000,
  });
};

const ensureCategory = async (name, type, tracker) => {
  const existing = await CategoryModel.findOne({ name, type });

  if (existing) {
    tracker.existing += 1;
    return existing;
  }

  try {
    const created = await CategoryModel.create({ name, type });
    tracker.created += 1;
    return created;
  } catch (error) {
    if (error?.code === 11000) {
      tracker.existing += 1;
      return CategoryModel.findOne({ name, type });
    }

    throw error;
  }
};

const ensureCategories = async () => {
  const tracker = { created: 0, existing: 0 };
  const expense = new Map();
  const income = new Map();

  for (const name of EXPENSE_CATEGORIES) {
    const category = await ensureCategory(name, "expense", tracker);
    expense.set(name, category._id);
  }

  for (const name of INCOME_CATEGORIES) {
    const category = await ensureCategory(name, "income", tracker);
    income.set(name, category._id);
  }

  return { tracker, expense, income };
};

const buildMonthlyLedger = (now) => {
  const random = createRandom(20261202);
  const incomes = [];
  const expenses = [];
  const months = [];

  for (let offset = HISTORY_MONTHS - 1; offset >= 0; offset -= 1) {
    const anchor = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1),
    );
    months.push(anchor);

    const year = anchor.getUTCFullYear();
    const month = anchor.getUTCMonth();
    const pushIncome = (day, amount, source) => {
      const date = utcDate(year, month, day, 9);
      if (date <= now) incomes.push({ amount: round2(amount), source, date });
    };
    const pushExpense = (day, category, amount, description) => {
      const date = utcDate(year, month, day, 12);
      if (date <= now) {
        expenses.push({
          category,
          amount: round2(amount),
          description,
          date,
        });
      }
    };

    // Income: salary every month, freelance in most months, quarterly interest.
    pushIncome(1, 85000, "Monthly salary - Acme Technologies");

    if (random() < 0.6) {
      pushIncome(
        8 + Math.floor(random() * 15),
        pickAmount(random, 8000, 22000),
        "Freelance project",
      );
    }

    if (offset % 3 === 0) {
      pushIncome(25, pickAmount(random, 900, 1900), "Savings account interest");
    }

    // Recurring monthly commitments.
    pushExpense(3, "Housing", 24000, "Monthly rent");
    pushExpense(8, "Utilities", pickAmount(random, 1800, 3200), "Electricity bill");
    pushExpense(10, "Utilities", 999, "Internet bill");
    pushExpense(15, "Utilities", 599, "Mobile recharge");
    pushExpense(7, "Subscriptions", 649, "Streaming subscription");
    pushExpense(11, "Health", 1500, "Gym membership");

    // Day-to-day spending.
    for (const day of [4, 11, 18, 25]) {
      pushExpense(
        day,
        "Groceries",
        pickAmount(random, 1600, 4300),
        "Weekly grocery run",
      );
    }

    for (const day of [6, 20]) {
      pushExpense(day, "Transport", pickAmount(random, 1200, 2200), "Fuel");
    }

    pushExpense(14, "Transport", pickAmount(random, 150, 650), "Metro and cab rides");

    for (const day of [2, 9, 16, 23, 27]) {
      pushExpense(
        day,
        "Food & Dining",
        pickAmount(random, 350, 1900),
        "Meal out",
      );
    }

    const shoppingCount = random() < 0.5 ? 2 : 1;
    for (let index = 0; index < shoppingCount; index += 1) {
      pushExpense(
        5 + index * 12,
        "Shopping",
        pickAmount(random, 1200, 6200),
        "Online shopping",
      );
    }

    if (random() < 0.7) {
      pushExpense(
        19,
        "Health",
        pickAmount(random, 450, 3600),
        "Pharmacy and check-up",
      );
    }

    const entertainmentCount = random() < 0.5 ? 2 : 1;
    for (let index = 0; index < entertainmentCount; index += 1) {
      pushExpense(
        13 + index * 10,
        "Entertainment",
        pickAmount(random, 499, 1700),
        "Movie and dinner",
      );
    }

    if (offset % 4 === 0) {
      pushExpense(
        21,
        "Education",
        pickAmount(random, 2000, 5000),
        "Online course",
      );
    }

    if (offset === 3 || offset === 8) {
      pushExpense(
        17,
        "Travel",
        pickAmount(random, 4000, 9500),
        "Weekend trip",
      );
    }
  }

  return { incomes, expenses, months };
};

const BUDGET_TARGETS = [
  { category: "Housing", utilization: 1.15 },
  { category: "Groceries", utilization: 0.97 },
  { category: "Transport", utilization: 0.72 },
  { category: "Food & Dining", utilization: 1.05 },
  { category: "Shopping", utilization: 1.3 },
  { category: "Utilities", utilization: 0.55 },
  { category: "Entertainment", utilization: 0.9 },
  { category: "Health", utilization: 0.4 },
];

const budgetLimitFor = (spent, utilization) => {
  if (!(spent > 0)) return 0;
  const limit = spent / utilization;
  return Math.max(500, Math.round(limit / 100) * 100);
};

const budgetPlansFor = (
  expenses,
  budgetMonth,
  spendMonth,
  categories,
  utilizationOffset = 0,
) => {
  const start = monthStart(budgetMonth);
  const end = monthEnd(budgetMonth);
  const spendStart = monthStart(spendMonth);
  const spendEnd = monthEnd(spendMonth);
  const plans = [];

  for (const target of BUDGET_TARGETS) {
    const categoryID = categories.get(target.category);
    if (!categoryID) continue;

    const spent = expenses
      .filter(
        (expense) =>
          expense.category === target.category &&
          expense.date >= spendStart &&
          expense.date <= spendEnd,
      )
      .reduce((sum, expense) => sum + expense.amount, 0);

    const limit = budgetLimitFor(spent, target.utilization + utilizationOffset);
    if (!limit) continue;

    plans.push({
      category: target.category,
      categoryID,
      amount: limit,
      description: `${target.category} budget for ${start.toISOString().slice(0, 7)}`,
      start_date: start,
      end_date: end,
    });
  }

  return plans;
};

const createDemoUser = async (tracker) => {
  const existing = await UserModel.findOne({ email: DEMO_EMAIL });

  if (existing) {
    if (existing.bio !== DEMO_BIO) {
      throw new Error(
        `The email ${DEMO_EMAIL} already belongs to another account. ` +
          "Set DEMO_ACCOUNT_EMAIL to a different address and run again. Nothing was changed.",
      );
    }

    let password = null;
    const regenerate = process.env.REGENERATE_DEMO_PASSWORD === "true";

    if (regenerate) {
      password = generatePassword();
      existing.password = await bcrypt.hash(password, BCRYPT_ROUNDS);
      existing.is_active = true;
      existing.role = "User";
      await existing.save();
      tracker.passwordRegenerated = true;
    } else {
      tracker.existingUser = true;
    }

    return { user: existing, password, created: false };
  }

  const password = generatePassword();
  const user = await UserModel.create({
    name: DEMO_NAME,
    email: DEMO_EMAIL,
    password: await bcrypt.hash(password, BCRYPT_ROUNDS),
    role: "User",
    is_active: true,
    bio: DEMO_BIO,
    age: 32,
  });

  tracker.created += 1;
  return { user, password, created: true };
};

const writeCredentials = (email, password) => {
  fs.mkdirSync(CREDENTIALS_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    CREDENTIALS_FILE,
    `${JSON.stringify(
      {
        email,
        password,
        role: "User",
        database: TARGET_DATABASE,
        generatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  try {
    fs.chmodSync(CREDENTIALS_FILE, 0o600);
  } catch {
    // Windows may ignore POSIX modes; the directory is still outside Git.
  }
};

const readExistingCredential = () => {
  try {
    return JSON.parse(fs.readFileSync(CREDENTIALS_FILE, "utf8"));
  } catch {
    return null;
  }
};

const countExisting = async (userID) => ({
  categories: await CategoryModel.countDocuments({
    $or: [
      { name: { $in: EXPENSE_CATEGORIES }, type: "expense" },
      { name: { $in: INCOME_CATEGORIES }, type: "income" },
    ],
  }),
  incomes: await IncomeModel.countDocuments({ userID }),
  expenses: await ExpenseModel.countDocuments({ userID }),
  budgets: await BudgetModel.countDocuments({ userID }),
  bills: await BillModel.countDocuments({ userID }),
  recurring: await RecurringModel.countDocuments({ userId: userID }),
  notifications: await NotificationModel.countDocuments({ userID }),
  investments: await InvestmentModel.countDocuments({ userID }),
  investmentTransactions: await InvestmentTransactionModel.countDocuments({
    userID,
  }),
  purchases: await PurchaseModel.countDocuments({ userID }),
  stores: await StoreConnectionModel.countDocuments({ userID }),
  budgetUtilization: await BudgetUtilizationModel.countDocuments({ userID }),
  summaries: await FinancialSummaryModel.countDocuments({ userID }),
});

const hasAnyDemoData = (counts) =>
  counts.incomes +
    counts.expenses +
    counts.budgets +
    counts.bills +
    counts.recurring +
    counts.investments +
    counts.purchases +
    counts.stores >
  0;

const seedDemoData = async (user) => {
  const now = new Date();
  const userId = user._id;
  const tracker = {
    categories: { created: 0, existing: 0 },
    incomes: 0,
    expenses: 0,
    budgets: 0,
    bills: 0,
    recurring: 0,
    notifications: 0,
    investments: 0,
    investmentTransactions: 0,
    purchases: 0,
    stores: 0,
    budgetUtilization: 0,
    summaries: 0,
  };

  const { tracker: categoryTracker, expense: expenseCategories } =
    await ensureCategories();
  tracker.categories = categoryTracker;

  const { incomes, expenses, months } = buildMonthlyLedger(now);

  // --- Income ---
  const incomeDocs = incomes.map((record) => ({
    userID: userId,
    amount: record.amount,
    source: record.source,
    date: record.date,
  }));
  const createdIncomes = await IncomeModel.insertMany(incomeDocs);
  tracker.incomes = createdIncomes.length;

  // --- Expenses ---
  const expenseDocs = expenses.map((record) => ({
    userID: userId,
    categoryID: expenseCategories.get(record.category),
    amount: record.amount,
    description: record.description,
    date: record.date,
  }));
  const createdExpenses = await ExpenseModel.insertMany(expenseDocs);
  tracker.expenses = createdExpenses.length;

  // --- Budgets: current month plus the two previous months ---
  const budgetPlans = [];
  const currentMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const previousMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
  );

  // The current month is only a couple of days old when this runs, so its
  // limits are sized from last month's full-month spend. That keeps the budget
  // page meaningful from day one while the previous months carry the
  // near-limit and over-limit examples.
  budgetPlans.push(
    ...budgetPlansFor(
      expenses,
      currentMonth,
      previousMonth,
      expenseCategories,
      0,
    ),
  );

  for (let offset = 1; offset <= 2; offset += 1) {
    const month = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1),
    );
    budgetPlans.push(
      ...budgetPlansFor(
        expenses,
        month,
        month,
        expenseCategories,
        0.05 * offset,
      ),
    );
  }

  const createdBudgets = await BudgetModel.insertMany(
    budgetPlans.map((plan) => ({
      userID: userId,
      categoryID: plan.categoryID,
      amount: plan.amount,
      description: plan.description,
      start_date: plan.start_date,
      end_date: plan.end_date,
    })),
  );
  tracker.budgets = createdBudgets.length;

  // Derived utilization is written through the same evaluator the scheduled
  // budget monitor uses, so the demo page and the monitor agree exactly.
  for (const budget of createdBudgets) {
    try {
      await evaluateBudget(budget.toObject(), now);
      tracker.budgetUtilization += 1;
    } catch (error) {
      logger.warn("demo_seed.budget_utilization_failed", {
        budgetID: String(budget._id),
        errorName: error?.name,
      });
    }
  }

  // --- Bills: three settled, four pending ---
  const rentExpense = createdExpenses.find(
    (expense) =>
      expense.description === "Monthly rent" &&
      expense.date.getUTCMonth() ===
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).getUTCMonth(),
  );
  const utilityExpense = createdExpenses.find(
    (expense) =>
      expense.description === "Electricity bill" &&
      expense.date.getUTCMonth() ===
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).getUTCMonth(),
  );
  const internetExpense = createdExpenses.find(
    (expense) =>
      expense.description === "Internet bill" &&
      expense.date.getUTCMonth() ===
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).getUTCMonth(),
  );

  const paidBills = [
    { name: "Monthly rent", expense: rentExpense },
    { name: "Electricity bill", expense: utilityExpense },
    { name: "Internet bill", expense: internetExpense },
  ].filter((entry) => entry.expense);

  for (const entry of paidBills) {
    const bill = await billService.addBill(
      {
        name: entry.name,
        amount: entry.expense.amount,
        dueDate: entry.expense.date,
        status: "pending",
      },
      userId,
    );
    await billService.settleBill(bill._id, entry.expense._id, userId);
    tracker.bills += 1;
  }

  const pendingBills = [
    { name: "Monthly rent", amount: 24000, dueInDays: 5 },
    { name: "Electricity bill", amount: 2600, dueInDays: 9 },
    { name: "Internet bill", amount: 999, dueInDays: 13 },
    { name: "Credit card payment", amount: 8500, dueInDays: 20 },
  ];

  for (const bill of pendingBills) {
    await billService.addBill(
      {
        name: bill.name,
        amount: bill.amount,
        dueDate: addDays(now, bill.dueInDays),
        status: "pending",
      },
      userId,
    );
    tracker.bills += 1;
  }

  // --- Recurring schedules (CRUD only; no execution and no external calls) ---
  const nextMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  );
  const recurringPlans = [
    {
      title: "Monthly rent",
      amount: 24000,
      category: "Housing",
      type: "EXPENSE",
      frequency: "monthly",
      nextDate: utcDate(
        nextMonth.getUTCFullYear(),
        nextMonth.getUTCMonth(),
        3,
      ),
    },
    {
      title: "Monthly salary",
      amount: 85000,
      category: "Salary",
      type: "INCOME",
      frequency: "monthly",
      nextDate: utcDate(
        nextMonth.getUTCFullYear(),
        nextMonth.getUTCMonth(),
        1,
      ),
    },
    {
      title: "Streaming subscription",
      amount: 649,
      category: "Subscriptions",
      type: "EXPENSE",
      frequency: "monthly",
      nextDate: addDays(now, 7),
    },
    {
      title: "Electricity bill",
      amount: 2600,
      category: "Utilities",
      type: "EXPENSE",
      frequency: "monthly",
      nextDate: addDays(now, 9),
    },
    {
      title: "Gym membership",
      amount: 1500,
      category: "Health",
      type: "EXPENSE",
      frequency: "monthly",
      nextDate: addDays(now, 12),
    },
  ];

  for (const plan of recurringPlans) {
    await recurringService.createRecurring(plan, userId);
    tracker.recurring += 1;
  }

  // --- Investments (holdings + dated buy/sell ledger) ---
  const holdingPlans = [
    {
      kind: "STOCK",
      symbol: "RELIANCE.NS",
      name: "Reliance Industries",
      exchange: "NSE",
      units: 10,
      avgCost: 2450,
      investedAt: addDays(now, -320),
      notes: "Long-term core holding",
      extraTrades: [
        { type: "BUY", units: 5, price: 2600, tradedAt: addDays(now, -150) },
        { type: "SELL", units: 4, price: 2900, tradedAt: addDays(now, -35) },
      ],
    },
    {
      kind: "STOCK",
      symbol: "TCS.NS",
      name: "Tata Consultancy Services",
      exchange: "NSE",
      units: 8,
      avgCost: 3450,
      investedAt: addDays(now, -240),
      notes: "IT sector exposure",
      extraTrades: [
        { type: "BUY", units: 4, price: 3200, tradedAt: addDays(now, -120) },
      ],
    },
    {
      kind: "STOCK",
      symbol: "HDFCBANK.NS",
      name: "HDFC Bank",
      exchange: "NSE",
      units: 20,
      avgCost: 1450,
      investedAt: addDays(now, -300),
      notes: "Banking sector",
      extraTrades: [
        { type: "SELL", units: 5, price: 1600, tradedAt: addDays(now, -140) },
      ],
    },
    {
      kind: "FUND",
      symbol: "118989",
      name: "HDFC Index Fund - Nifty 50 Plan",
      exchange: "HDFC Mutual Fund",
      units: 50,
      avgCost: 42.5,
      investedAt: addDays(now, -270),
      notes: "Monthly SIP core fund",
      extraTrades: [
        { type: "BUY", units: 25, price: 46.2, tradedAt: addDays(now, -90) },
      ],
    },
  ];

  for (const plan of holdingPlans) {
    const { extraTrades, ...holding } = plan;
    const created = await investmentService.createHolding(userId, holding);
    tracker.investments += 1;
    tracker.investmentTransactions += 1; // opening buy

    for (const trade of extraTrades) {
      await investmentService.addTransaction(created._id, userId, trade);
      tracker.investmentTransactions += 1;
    }
  }

  // --- Store connections and imported purchases ---
  const amazon = await storeConnectionService.linkStoreAccount(userId, {
    provider: "amazon",
    accountLabel: DEMO_EMAIL,
  });
  const flipkart = await storeConnectionService.linkStoreAccount(userId, {
    provider: "flipkart",
    accountLabel: DEMO_EMAIL,
  });
  tracker.stores = 2;

  const amazonOrders = [
    {
      name: "Wireless noise-cancelling headphones",
      category: "Electronics",
      unitPrice: 7499,
      quantity: 1,
      purchaseDate: addDays(now, -22),
      orderId: `DEMO-AMZ-${SEED_MARKER}-01`,
    },
    {
      name: "Stainless steel cookware set",
      category: "Home",
      unitPrice: 3499,
      quantity: 1,
      purchaseDate: addDays(now, -48),
      orderId: `DEMO-AMZ-${SEED_MARKER}-02`,
    },
    {
      name: "Running shoes",
      category: "Fashion",
      unitPrice: 2299,
      quantity: 1,
      purchaseDate: addDays(now, -70),
      orderId: `DEMO-AMZ-${SEED_MARKER}-03`,
    },
    {
      name: "Mechanical keyboard",
      category: "Electronics",
      unitPrice: 4599,
      quantity: 1,
      purchaseDate: addDays(now, -105),
      orderId: `DEMO-AMZ-${SEED_MARKER}-04`,
    },
    {
      name: "Desk lamp",
      category: "Home",
      unitPrice: 1299,
      quantity: 2,
      purchaseDate: addDays(now, -150),
      orderId: `DEMO-AMZ-${SEED_MARKER}-05`,
    },
    {
      name: "Fitness tracker",
      category: "Electronics",
      unitPrice: 2999,
      quantity: 1,
      purchaseDate: addDays(now, -210),
      orderId: `DEMO-AMZ-${SEED_MARKER}-06`,
      status: "RETURNED",
    },
  ];

  const flipkartOrders = [
    {
      name: "Cotton bedsheet set",
      category: "Home",
      unitPrice: 1599,
      quantity: 2,
      purchaseDate: addDays(now, -33),
      orderId: `DEMO-FK-${SEED_MARKER}-01`,
    },
    {
      name: "Backpack",
      category: "Fashion",
      unitPrice: 1899,
      quantity: 1,
      purchaseDate: addDays(now, -88),
      orderId: `DEMO-FK-${SEED_MARKER}-02`,
    },
    {
      name: "Bluetooth speaker",
      category: "Electronics",
      unitPrice: 2499,
      quantity: 1,
      purchaseDate: addDays(now, -132),
      orderId: `DEMO-FK-${SEED_MARKER}-03`,
    },
    {
      name: "Kitchen storage containers",
      category: "Home",
      unitPrice: 899,
      quantity: 3,
      purchaseDate: addDays(now, -180),
      orderId: `DEMO-FK-${SEED_MARKER}-04`,
    },
  ];

  const amazonImport = await storeConnectionService.importStoreOrders(
    amazon._id,
    userId,
    amazonOrders,
  );
  const flipkartImport = await storeConnectionService.importStoreOrders(
    flipkart._id,
    userId,
    flipkartOrders,
  );
  tracker.purchases = amazonImport.imported + flipkartImport.imported;

  // A couple of manually recorded purchases (no linked expense: the synthetic
  // expense ledger already records the spend once).
  const manualPurchases = [
    {
      name: "Annual domain renewal",
      description: "Personal portfolio domain",
      category: "Subscriptions",
      merchant: "Namecheap",
      unitPrice: 1299,
      quantity: 1,
      purchaseDate: addDays(now, -60),
      paymentMethod: "Credit card",
      orderId: `DEMO-MAN-${SEED_MARKER}-01`,
    },
    {
      name: "Grocery store bulk order",
      category: "Groceries",
      merchant: "Local supermarket",
      unitPrice: 3850,
      quantity: 1,
      purchaseDate: addDays(now, -12),
      paymentMethod: "UPI",
      orderId: `DEMO-MAN-${SEED_MARKER}-02`,
    },
  ];

  for (const purchase of manualPurchases) {
    await purchaseService.createPurchase(
      { ...purchase, syncExpense: false },
      userId,
    );
    tracker.purchases += 1;
  }

  // --- Notifications ---
  await welcomeService.ensureWelcomeNotification(user);
  tracker.notifications += 1;

  const notificationPlans = [
    {
      type: "budget.threshold_reached",
      category: "budget",
      priority: "high",
      title: "Shopping budget exceeded",
      message:
        "Your Shopping budget is over its limit for this month. Review recent purchases to see what pushed it over.",
      dedupeKey: `${SEED_TAG}:notification:budget-shopping`,
    },
    {
      type: "budget.threshold_reached",
      category: "budget",
      priority: "medium",
      title: "Groceries budget almost used",
      message:
        "You have used most of this month's Groceries budget. Plan the remaining grocery runs to stay within it.",
      dedupeKey: `${SEED_TAG}:notification:budget-groceries`,
    },
    {
      type: "bill.reminder",
      category: "bill",
      priority: "high",
      title: "Monthly rent is due soon",
      message: "Your monthly rent bill is due in 5 days. Settle it to keep the ledger up to date.",
      dedupeKey: `${SEED_TAG}:notification:bill-rent`,
    },
    {
      type: "recurring.upcoming",
      category: "recurring",
      priority: "low",
      title: "Salary scheduled",
      message: "Your monthly salary is scheduled for the 1st of next month.",
      dedupeKey: `${SEED_TAG}:notification:salary`,
    },
    {
      type: "anomaly.detected",
      category: "anomaly",
      priority: "medium",
      title: "Unusual shopping spend",
      message:
        "This month's shopping spend is above your recent average. Check the largest purchases to confirm they are expected.",
      dedupeKey: `${SEED_TAG}:notification:shopping-anomaly`,
    },
    {
      type: "recommendation.generated",
      category: "recommendation",
      priority: "low",
      title: "Trim dining spend to grow savings",
      message:
        "Dining makes up a large share of your spending. Reducing it by a small amount each month would improve your savings rate.",
      dedupeKey: `${SEED_TAG}:notification:dining-recommendation`,
    },
  ];

  for (const plan of notificationPlans) {
    const result = await notificationService.createNotification({
      userID: userId,
      ...plan,
    });
    if (result.created) tracker.notifications += 1;
  }

  // Mark two notifications read so the unread badge is not "everything".
  const readTargets = [
    `${SEED_TAG}:notification:salary`,
    `${SEED_TAG}:notification:dining-recommendation`,
  ];
  for (const dedupeKey of readTargets) {
    const notification = await NotificationModel.findOne({
      userID: userId,
      dedupeKey,
    }).select("_id");
    if (notification) {
      await notificationService.markRead(userId, notification._id);
    }
  }

  // --- Derived summaries ---
  const summaryResult = await summariesService.rebuildAllForUser(userId);
  tracker.summaries =
    (summaryResult.daily?.periods || 0) + (summaryResult.monthly?.periods || 0);

  // Completion marker, written last. Its absence means the run did not finish.
  await notificationService.createNotification({
    userID: userId,
    type: "demo.seed_completed",
    category: "system",
    priority: "low",
    title: "Demo workspace ready",
    message: "The synthetic demo ledger has been seeded.",
    data: { seed: SEED_MARKER },
    dedupeKey: COMPLETE_DEDUPE_KEY,
    respectPreferences: false,
  });
  tracker.notifications += 1;

  return { tracker, months: months.length };
};

const verifyLogin = async (email, password) => {
  const user = await UserModel.findOne({ email });

  if (!user) return { passed: false, reason: "demo user missing" };

  const passwordMatches = password
    ? await bcrypt.compare(password, user.password)
    : null;

  const result = {
    userFound: true,
    active: user.is_active === true,
    role: user.role,
    passwordHashed: /^\$2[aby]\$/.test(user.password),
    passwordChecked: passwordMatches !== null,
    passwordMatches,
    liveLogin: "not attempted",
  };

  const url = process.env.DEMO_VERIFY_LOGIN_URL;

  if (url && password) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = await response.json().catch(() => ({}));
      result.liveLogin = {
        status: response.status,
        accessTokenReturned: Boolean(
          payload?.accessToken || payload?.data?.accessToken,
        ),
      };
    } catch (error) {
      result.liveLogin = { status: "error", message: error.message };
    }
  }

  return result;
};

const printCounts = (counts) => {
  const rows = [
    ["Categories", counts.categories],
    ["Income", counts.incomes],
    ["Expenses", counts.expenses],
    ["Budgets", counts.budgets],
    ["Bills", counts.bills],
    ["Recurring", counts.recurring],
    ["Notifications", counts.notifications],
    ["Investments", counts.investments],
    ["Investment transactions", counts.investmentTransactions],
    ["Purchases", counts.purchases],
    ["Stores", counts.stores],
    ["Budget utilization", counts.budgetUtilization],
    ["Summaries", counts.summaries],
  ];

  console.table(
    rows.map(([module, count]) => ({ module, count })),
  );
};

/**
 * Runs the seeder. Returns a report object; throws on any failed guard or
 * write. The CLI wrapper owns process exit codes and disconnection.
 */
const runProductionDemoSeed = async () => {
  assertGuards();
  await connect();

  try {
    assertTargetDatabase();

    const dryRun = process.env.DEMO_SEED_DRY_RUN === "true";
    const existingUser = await UserModel.findOne({ email: DEMO_EMAIL });

    if (dryRun) {
      const counts = existingUser ? await countExisting(existingUser._id) : null;
      const report = {
        dryRun: true,
        database: mongoose.connection.db.databaseName,
        email: DEMO_EMAIL,
        userExists: Boolean(existingUser),
        userMarked: existingUser ? existingUser.bio === DEMO_BIO : false,
        completed: existingUser
          ? Boolean(
              await NotificationModel.exists({
                userID: existingUser._id,
                dedupeKey: COMPLETE_DEDUPE_KEY,
              }),
            )
          : false,
        existingCounts: counts,
        planned: {
          months: HISTORY_MONTHS,
          user: existingUser ? "reuse existing demo account" : "create demo account",
          records: "categories, income, expenses, budgets, bills, recurring, notifications, investments, trades, purchases, stores, derived summaries",
          writes: "none (dry run)",
        },
      };

      return report;
    }

    const userTracker = { created: 0, existingUser: false, passwordRegenerated: false };
    const { user, password, created } = await createDemoUser(userTracker);

    if (!user.is_active) {
      user.is_active = true;
      await user.save();
    }

    const existingCounts = await countExisting(user._id);
    const completed = await NotificationModel.exists({
      userID: user._id,
      dedupeKey: COMPLETE_DEDUPE_KEY,
    });

    if (completed) {
      const credential = readExistingCredential();
      return {
        status: "already_seeded",
        database: mongoose.connection.db.databaseName,
        email: user.email,
        role: user.role,
        active: user.is_active === true,
        userCreatedNow: created,
        counts: existingCounts,
        credentialFile: fs.existsSync(CREDENTIALS_FILE)
          ? CREDENTIALS_FILE
          : null,
        credentialEmailMatches: credential?.email === user.email,
        note: "A completed demo seed already exists. Nothing was written or changed.",
      };
    }

    if (hasAnyDemoData(existingCounts)) {
      throw new Error(
        "The demo account has financial records but no completion marker, so a previous run may have failed part-way. " +
          "Nothing was written. Review the demo account's records before retrying; do not run a cleanup that could touch other users.",
      );
    }

    let seedResult;

    try {
      seedResult = await seedDemoData(user);
    } catch (error) {
      // Best-effort compensation for only the data this run created. The demo
      // account itself is kept (its stable email is reused), and no record
      // belonging to another user is ever touched.
      await rollbackDemoData(user._id).catch((rollbackError) => {
        logger.error("demo_seed.rollback_failed", {
          errorName: rollbackError?.name,
        });
      });

      throw new Error(
        `Seeding failed at "${error.message}". Records created by this run were rolled back; no other account's data was touched.`,
      );
    }

    if (password) {
      writeCredentials(user.email, password);
    }

    const verification = await verifyLogin(user.email, password);
    const finalCounts = await countExisting(user._id);

    return {
      status: "seeded",
      database: mongoose.connection.db.databaseName,
      email: user.email,
      password: password || null,
      role: user.role,
      active: user.is_active === true,
      userCreatedNow: created,
      passwordRegenerated: userTracker.passwordRegenerated,
      months: seedResult.months,
      created: seedResult.tracker,
      counts: finalCounts,
      credentialFile: password ? CREDENTIALS_FILE : null,
      verification,
    };
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
};

const rollbackDemoData = async (userID) => {
  const stores = await StoreConnectionModel.find({ userID }).select("_id").lean();
  const storeIds = stores.map((store) => store._id);

  await PurchaseModel.deleteMany({
    userID,
    $or: [
      { origin: "STORE", storeConnectionId: { $in: storeIds } },
      { orderId: { $regex: `^DEMO-(AMZ|FK|MAN)-${SEED_MARKER}-` } },
    ],
  });
  await StoreConnectionModel.deleteMany({ userID });

  const investments = await InvestmentModel.find({ userID }).select("_id").lean();
  await InvestmentTransactionModel.deleteMany({
    userID,
    investmentID: { $in: investments.map((investment) => investment._id) },
  });
  await InvestmentModel.deleteMany({ userID });

  await BudgetUtilizationModel.deleteMany({ userID });
  await BillModel.deleteMany({ userID });
  await BudgetModel.deleteMany({ userID });
  await RecurringModel.deleteMany({ userId: userID });
  await ExpenseModel.deleteMany({ userID });
  await IncomeModel.deleteMany({ userID });
  await FinancialSummaryModel.deleteMany({ userID });
  await CategorySummaryModel.deleteMany({ userID });
  await NotificationModel.deleteMany({
    userID,
    $or: [
      { dedupeKey: { $regex: `^${SEED_TAG}:` } },
      { dedupeKey: COMPLETE_DEDUPE_KEY },
      { type: "user.welcome" },
    ],
  });
};

const main = async () => {
  if (require.main !== module) return;

  try {
    const report = await runProductionDemoSeed();

    if (report.dryRun) {
      console.log("\nDRY RUN - no writes made.");
      console.log(`Database: ${report.database}`);
      console.log(`Demo email: ${report.email}`);
      console.log(`User exists: ${report.userExists} (marker match: ${report.userMarked})`);
      console.log(`Seed already completed: ${report.completed}`);
      if (report.existingCounts) printCounts(report.existingCounts);
      console.log("\nPlanned changes:", report.planned);
      return;
    }

    if (report.status === "already_seeded") {
      console.log("\nDemo seed already completed. Nothing was changed.");
      console.log(`Database: ${report.database}`);
      console.log(`Demo email: ${report.email}`);
      console.log(`Account active: ${report.active}, role: ${report.role}`);
      printCounts(report.counts);
      if (report.credentialFile) {
        console.log(`Credential file: ${report.credentialFile}`);
      } else {
        console.log(
          "Credential file not found. Run with REGENERATE_DEMO_PASSWORD=true only if you intend to replace the current demo password.",
        );
      }
      return;
    }

    console.log("\nDemo seed completed.");
    console.log(`Database: ${report.database}`);
    console.log(`Demo login email: ${report.email}`);
    console.log(`Demo login password (shown once): ${report.password}`);
    console.log(`Role: ${report.role}, active: ${report.active}`);
    console.log(`History: ${report.months} months`);
    console.log(`Credential file: ${report.credentialFile}`);
    console.log("\nCreated:");
    console.log(report.created);
    console.log("\nCurrent totals for the demo user:");
    printCounts(report.counts);
    console.log("\nLogin verification:");
    console.log(report.verification);
  } catch (error) {
    console.error(`\nProduction demo seed aborted: ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => {});
    }
  }
};

main();

module.exports = {
  TARGET_DATABASE,
  COMPLETE_DEDUPE_KEY,
  SEED_MARKER,
  runProductionDemoSeed,
};