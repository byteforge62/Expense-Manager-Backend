jest.mock("../../src/models/BudgetModel", () => ({
  create: jest.fn(),
  findOneAndDelete: jest.fn(),
  exists: jest.fn(),
}));
jest.mock("../../src/models/BudgetUtilizationModel", () => ({
  deleteMany: jest.fn(),
}));
jest.mock("../../src/models/BillModel", () => ({
  create: jest.fn(),
  findOneAndDelete: jest.fn(),
  exists: jest.fn(),
}));
jest.mock("../../src/infrastructure/audit.service", () => ({
  record: jest.fn(),
}));

const BudgetModel = require("../../src/models/BudgetModel");
const BillModel = require("../../src/models/BillModel");
const cache = require("../../src/infrastructure/memory-cache");
const overviewCache = require("../../src/modules/financial-intelligence/financial-intelligence.cache");
const budgetService = require("../../src/services/budget.service");
const billService = require("../../src/services/bill.service");

const paramsFor = (userId) => ({
  userId,
  startDate: undefined,
  endDate: undefined,
});

describe("budget and bill writes invalidate the cached overview", () => {
  let compute;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    cache.clear();
    jest.clearAllMocks();

    compute = jest.fn(async (params) => ({ computedFor: params.userId }));

    BudgetModel.create.mockResolvedValue({ _id: "budget-1" });
    BudgetModel.findOneAndDelete.mockResolvedValue({ _id: "budget-1" });
    BillModel.create.mockResolvedValue({ _id: "bill-1" });
    BillModel.findOneAndDelete.mockResolvedValue({ _id: "bill-1" });
  });

  afterEach(() => {
    cache.clear();
    jest.useRealTimers();
  });

  const primeBothUsers = async () => {
    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);
  };

  test.each([
    ["creating a budget", () => budgetService.addBudget({ amount: 100 }, "user-a")],
    ["deleting a budget", () => budgetService.deleteBudget("budget-1", "user-a")],
    ["creating a bill", () => billService.addBill({ name: "Rent" }, "user-a")],
    ["deleting a bill", () => billService.deleteBill("bill-1", "user-a")],
  ])("%s drops only that user's entry", async (_label, write) => {
    await primeBothUsers();

    await write();

    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);

    expect(compute).toHaveBeenCalledTimes(3);
  });
});
