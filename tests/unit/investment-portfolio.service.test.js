const mongoose = require("mongoose");

const InvestmentModel = require("../../src/modules/investments/models/InvestmentModel");
const market = require("../../src/modules/investments/market-data.service");
const service = require("../../src/modules/investments/investment.service");

jest.setTimeout(30000);

const QUOTES = {
  "RELIANCE.NS": { price: 1387.9, change: 8.7, currency: "INR" },
  "118989": { price: 46.2, change: -0.4, currency: "INR" },
  // A provider answer for the same instrument style, priced in dollars.
  "USDX.NS": { price: 200, change: 5, currency: "USD" },
  "TCS.NS": { price: 3900, change: 10, currency: "INR" },
  "HDFCBANK.BO": { price: 1600, change: 4, currency: "INR" },
};

/**
 * Portfolio valuation: totals come from the user's units and average cost, and
 * one unreachable symbol must not take the page down with it.
 */
describe("Investment portfolio valuation", () => {
  const ownerID = new mongoose.Types.ObjectId();
  const otherUserID = new mongoose.Types.ObjectId();
  let quoteSpy;

  beforeEach(async () => {
    await InvestmentModel.deleteMany({
      userID: { $in: [ownerID, otherUserID] },
    });

    quoteSpy = jest
      .spyOn(market, "quote")
      .mockImplementation(async (holding) => {
        if (holding.symbol === "BROKEN.NS") {
          throw new Error("upstream unavailable");
        }

        return QUOTES[String(holding.symbol).trim().toUpperCase()];
      });
  });

  afterEach(() => {
    quoteSpy.mockRestore();
  });

  afterAll(async () => {
    await InvestmentModel.deleteMany({
      userID: { $in: [ownerID, otherUserID] },
    });
  });

  const seedMixedPortfolio = () =>
    InvestmentModel.create([
      {
        userID: ownerID,
        kind: "STOCK",
        symbol: "RELIANCE.NS",
        name: "Reliance Industries",
        units: 10,
        avgCost: 1300,
      },
      {
        userID: ownerID,
        kind: "FUND",
        symbol: "118989",
        name: "HDFC Index Fund",
        units: 100,
        avgCost: 50,
      },
      {
        userID: ownerID,
        kind: "STOCK",
        symbol: "BROKEN.NS",
        name: "Delisted Corp",
        units: 5,
        avgCost: 200,
      },
    ]);

  test("returns zero totals for an empty portfolio", async () => {
    const portfolio = await service.getPortfolio(ownerID);

    expect(portfolio.holdings).toEqual([]);
    expect(portfolio.allocation).toEqual([]);
    expect(portfolio.totals).toMatchObject({
      invested: 0,
      currentValue: 0,
      pnl: 0,
      pnlPercent: null,
      dayChange: 0,
      holdingCount: 0,
      pricedHoldings: 0,
      unpricedHoldings: 0,
    });
  });

  test("never values another user's holdings", async () => {
    await InvestmentModel.create({
      userID: otherUserID,
      kind: "STOCK",
      symbol: "RELIANCE.NS",
      name: "Reliance Industries",
      units: 1,
      avgCost: 100,
    });

    const portfolio = await service.getPortfolio(ownerID);

    expect(portfolio.totals.holdingCount).toBe(0);
  });

  test("keeps a holding that fails to price and values the rest", async () => {
    await seedMixedPortfolio();

    const portfolio = await service.getPortfolio(ownerID);
    const bySymbol = Object.fromEntries(
      portfolio.holdings.map((row) => [row.symbol, row]),
    );

    const reliance = bySymbol["RELIANCE.NS"];
    expect(reliance.invested).toBe(13000);
    expect(reliance.currentValue).toBe(13879);
    expect(reliance.pnl).toBe(879);
    expect(reliance.pnlPercent).toBe(6.76);
    expect(reliance.priceUnavailable).toBe(false);
    expect(reliance.priceUnavailableReason).toBeNull();

    const broken = bySymbol["BROKEN.NS"];
    expect(broken.invested).toBe(1000);
    expect(broken.quote).toBeNull();
    expect(broken.currentValue).toBeNull();
    expect(broken.pnl).toBeNull();
    expect(broken.pnlPercent).toBeNull();
    expect(broken.priceUnavailable).toBe(true);
    // A supported listing with no answer is an upstream problem, not a symbol
    // the user can correct.
    expect(broken.priceUnavailableReason).toBe("NO_QUOTE");

    // The unpriced holding keeps its cost in `invested` but contributes
    // nothing to `currentValue`, `dayChange` or `allocation`.
    expect(portfolio.totals).toMatchObject({
      invested: 19000,
      currentValue: 18499,
      pnl: -501,
      pnlPercent: -2.64,
      dayChange: 47,
      holdingCount: 3,
      pricedHoldings: 2,
      unpricedHoldings: 1,
    });
  });

  test("builds allocation shares from priced holdings only", async () => {
    await seedMixedPortfolio();

    const { allocation } = await service.getPortfolio(ownerID);

    expect(allocation.map((row) => row.symbol)).toEqual([
      "RELIANCE.NS",
      "118989",
    ]);
    expect(allocation[0].value).toBe(13879);
    expect(allocation[0].share).toBe(75.03);
    expect(allocation[1].value).toBe(4620);
    expect(allocation[1].share).toBe(24.97);
  });

  test("treats a quote in another currency as unavailable", async () => {
    await InvestmentModel.create({
      userID: ownerID,
      kind: "STOCK",
      symbol: "USDX.NS",
      name: "Dollar Denominated Listing",
      units: 4,
      avgCost: 250,
    });

    const portfolio = await service.getPortfolio(ownerID);
    const [holding] = portfolio.holdings;

    // The dollar price must not be multiplied by units and added to a rupee
    // total: the holding is reported exactly like an unreachable quote.
    expect(holding.quote).toBeNull();
    expect(holding.currentValue).toBeNull();
    expect(holding.pnl).toBeNull();
    expect(holding.priceUnavailable).toBe(true);
    expect(holding.priceUnavailableReason).toBe("NO_QUOTE");
    expect(portfolio.allocation).toEqual([]);
    expect(portfolio.totals).toMatchObject({
      invested: 1000,
      currentValue: 0,
      dayChange: 0,
      pricedHoldings: 0,
      unpricedHoldings: 1,
    });
  });

  test("still prices stored NSE and BSE holdings saved in another case", async () => {
    await InvestmentModel.create([
      {
        userID: ownerID,
        kind: "STOCK",
        symbol: "tcs.ns",
        name: "Tata Consultancy Services",
        units: 2,
        avgCost: 3000,
      },
      {
        userID: ownerID,
        kind: "STOCK",
        symbol: "HDFCBANK.BO",
        name: "HDFC Bank",
        units: 5,
        avgCost: 1500,
      },
    ]);

    const portfolio = await service.getPortfolio(ownerID);

    // The listing gate must accept what the market data layer accepts: a
    // lower-case suffix saved before symbols were normalised is still Indian,
    // and the BSE suffix is as valid as NSE.
    expect(quoteSpy).toHaveBeenCalledTimes(2);
    expect(portfolio.totals).toMatchObject({
      currentValue: 15800,
      pricedHoldings: 2,
      unpricedHoldings: 0,
    });
  });

  test("never prices a stored symbol outside the Indian listing contract", async () => {
    await InvestmentModel.create({
      userID: ownerID,
      kind: "STOCK",
      symbol: "AAPL",
      name: "Saved Before Validation",
      units: 2,
      avgCost: 500,
    });

    const portfolio = await service.getPortfolio(ownerID);

    expect(quoteSpy).not.toHaveBeenCalled();
    expect(portfolio.holdings[0].priceUnavailable).toBe(true);
    // The reason tells the user this is a stored-symbol problem they can fix,
    // not a temporarily unreachable quote.
    expect(portfolio.holdings[0].priceUnavailableReason).toBe("FOREIGN_SYMBOL");
    expect(portfolio.holdings[0].currentValue).toBeNull();
    expect(portfolio.totals).toMatchObject({
      invested: 1000,
      currentValue: 0,
      pricedHoldings: 0,
    });
  });

  test("prices a holding once its stored foreign symbol is corrected", async () => {
    const holding = await InvestmentModel.create({
      userID: ownerID,
      kind: "STOCK",
      symbol: "AAPL",
      name: "Apple Inc.",
      units: 2,
      avgCost: 1000,
    });

    const before = await service.getPortfolio(ownerID);
    expect(before.holdings[0].priceUnavailableReason).toBe("FOREIGN_SYMBOL");
    expect(before.totals.currentValue).toBe(0);

    await service.updateHolding(
      holding._id,
      { symbol: "RELIANCE.NS", name: "Reliance Industries" },
      ownerID,
    );

    const after = await service.getPortfolio(ownerID);
    expect(after.holdings[0]).toMatchObject({
      symbol: "RELIANCE.NS",
      name: "Reliance Industries",
      priceUnavailable: false,
      priceUnavailableReason: null,
      currentValue: 2775.8,
    });
    // The rupee totals follow the corrected price; units and cost basis did not
    // change, so the invested total is untouched.
    expect(after.totals).toMatchObject({
      invested: 2000,
      currentValue: 2775.8,
      pricedHoldings: 1,
      unpricedHoldings: 0,
    });
  });

  test("reports no profit percentage when the cost basis is zero", async () => {
    await InvestmentModel.create({
      userID: ownerID,
      kind: "STOCK",
      symbol: "RELIANCE.NS",
      name: "Reliance Industries",
      units: 10,
      avgCost: 0,
    });

    const portfolio = await service.getPortfolio(ownerID);
    const [holding] = portfolio.holdings;

    expect(holding.invested).toBe(0);
    expect(holding.currentValue).toBe(13879);
    expect(holding.pnl).toBe(13879);
    expect(holding.pnlPercent).toBeNull();
    expect(portfolio.totals.pnlPercent).toBeNull();
  });
});
