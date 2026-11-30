jest.mock(
  "../../src/modules/financial-intelligence/services/financial-intelligence.service",
  () => ({
    generateFinancialIntelligence: jest.fn(async () => ({ overallScore: 72 })),
  }),
);

const service = require("../../src/modules/financial-intelligence/services/financial-intelligence.service");
const cache = require("../../src/infrastructure/memory-cache");
const router = require("../../src/modules/financial-intelligence/financial-intelligence.routes");

const overviewLayer = router.stack.find(
  (layer) => layer.route && layer.route.path === "/overview",
);
// The route stack ends with the asyncHandler-wrapped controller.
const handler = overviewLayer.route.stack.at(-1).handle;

const response = () => ({
  statusCode: 200,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

describe("financial intelligence overview route", () => {
  beforeEach(() => {
    cache.clear();
    service.generateFinancialIntelligence.mockClear();
  });

  afterEach(() => {
    cache.clear();
  });

  test("serves repeat requests from the cache and keeps users apart", async () => {
    const next = jest.fn();

    const first = response();
    await handler({ user: { id: "user-a" }, query: {} }, first, next);

    const second = response();
    await handler({ user: { id: "user-a" }, query: {} }, second, next);

    const otherUser = response();
    await handler({ user: { id: "user-b" }, query: {} }, otherUser, next);

    expect(next).not.toHaveBeenCalled();
    expect(service.generateFinancialIntelligence).toHaveBeenCalledTimes(2);
    expect(first.body.success).toBe(true);
    expect(second.body).toEqual(first.body);
    expect(service.generateFinancialIntelligence).toHaveBeenCalledWith({
      userId: "user-a",
      startDate: undefined,
      endDate: undefined,
    });
  });
});
