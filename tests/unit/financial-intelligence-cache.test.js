const cache = require("../../src/infrastructure/memory-cache");
const events = require("../../src/infrastructure/events/event-bus");
const EVENTS = require("../../src/infrastructure/events/event-names");
const overviewCache = require("../../src/modules/financial-intelligence/financial-intelligence.cache");

const paramsFor = (userId, extra = {}) => ({
  userId,
  startDate: undefined,
  endDate: undefined,
  ...extra,
});

describe("financial intelligence overview cache", () => {
  let compute;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    cache.clear();
    events.clearHandlers();
    compute = jest.fn(async (params) => ({ computedFor: params.userId }));
  });

  afterEach(() => {
    events.clearHandlers();
    cache.clear();
    jest.useRealTimers();
  });

  test("reuses one computation for the same user and window", async () => {
    const params = paramsFor("user-a");

    const first = await overviewCache.getOverview(params, compute);
    const second = await overviewCache.getOverview(params, compute);

    expect(compute).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  test("keeps different users and date windows apart", async () => {
    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);
    await overviewCache.getOverview(
      paramsFor("user-a", { startDate: "2026-02-01T00:00:00.000Z" }),
      compute,
    );

    expect(compute).toHaveBeenCalledTimes(3);
  });

  test("treats equivalent timestamps in different offsets as one window", async () => {
    await overviewCache.getOverview(
      paramsFor("user-a", { startDate: "2026-02-01T00:00:00.000Z" }),
      compute,
    );
    await overviewCache.getOverview(
      paramsFor("user-a", { startDate: "2026-02-01T05:30:00.000+05:30" }),
      compute,
    );

    expect(compute).toHaveBeenCalledTimes(1);
  });

  test("invalidateUser drops only that user's entry", async () => {
    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);

    overviewCache.invalidateUser("user-a");

    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);

    expect(compute).toHaveBeenCalledTimes(3);
  });

  test("recomputes once the TTL has elapsed", async () => {
    await overviewCache.getOverview(paramsFor("user-a"), compute);

    jest.setSystemTime(Date.now() + overviewCache.TTL_MS + 1);

    await overviewCache.getOverview(paramsFor("user-a"), compute);

    expect(compute).toHaveBeenCalledTimes(2);
  });

  test.each([
    EVENTS.EXPENSE_CREATED,
    EVENTS.EXPENSE_UPDATED,
    EVENTS.EXPENSE_DELETED,
    EVENTS.INCOME_CREATED,
    EVENTS.INCOME_DELETED,
    EVENTS.RECURRING_TRANSACTION_PROCESSED,
    EVENTS.BILL_SETTLED,
  ])("%s invalidates the entry of the affected user", async (eventName) => {
    overviewCache.register();
    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);

    const result = await events.dispatch(eventName, { userId: "user-a" });

    expect(result.failed).toEqual([]);
    expect(result.handled).toBe(1);

    await overviewCache.getOverview(paramsFor("user-a"), compute);
    await overviewCache.getOverview(paramsFor("user-b"), compute);

    expect(compute).toHaveBeenCalledTimes(3);
  });

  test("an event without a user id leaves the cache untouched", async () => {
    overviewCache.register();
    await overviewCache.getOverview(paramsFor("user-a"), compute);

    const result = await events.dispatch(EVENTS.EXPENSE_CREATED, {});

    expect(result.failed).toEqual([]);
    await overviewCache.getOverview(paramsFor("user-a"), compute);
    expect(compute).toHaveBeenCalledTimes(1);
  });
});
