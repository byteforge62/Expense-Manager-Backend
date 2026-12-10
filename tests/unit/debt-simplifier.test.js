const {
  computeNetBalances,
  simplifyGroupDebts,
  toPaise,
} = require("../../src/modules/split-groups/services/debtSimplifier.service");

// Pure algorithm tests: no database, no Express.

describe("simplifyGroupDebts", () => {
  test("returns nothing when every balance is zero", () => {
    expect(
      simplifyGroupDebts([
        { userId: "a", netBalance: 0 },
        { userId: "b", netBalance: 0 },
      ]),
    ).toEqual([]);
  });

  test("settles one debtor against one creditor", () => {
    const plan = simplifyGroupDebts([
      { userId: "a", netBalance: 500 },
      { userId: "b", netBalance: -500 },
    ]);

    expect(plan).toEqual([{ fromUser: "b", toUser: "a", amount: 500 }]);
  });

  test("collapses a circular debt to nothing", () => {
    // a paid for b, b paid for c, c paid for a: nobody owes anybody.
    const plan = simplifyGroupDebts([
      { userId: "a", netBalance: 0 },
      { userId: "b", netBalance: 0 },
      { userId: "c", netBalance: 0 },
    ]);

    expect(plan).toEqual([]);
  });

  test("uses at most N-1 edges for a mixed group", () => {
    const plan = simplifyGroupDebts([
      { userId: "a", netBalance: 300 },
      { userId: "b", netBalance: 200 },
      { userId: "c", netBalance: -400 },
      { userId: "d", netBalance: -100 },
    ]);

    // Four members never need more than three edges.
    expect(plan).toHaveLength(3);
    expect(plan).toEqual([
      { fromUser: "c", toUser: "a", amount: 300 },
      { fromUser: "c", toUser: "b", amount: 100 },
      { fromUser: "d", toUser: "b", amount: 100 },
    ]);

    const paid = plan.reduce((total, edge) => total + edge.amount, 0);
    expect(paid).toBe(500);
  });

  test("keeps paise exact instead of drifting on floats", () => {
    const plan = simplifyGroupDebts([
      { userId: "a", netBalance: 0.1 },
      { userId: "b", netBalance: 0.2 },
      { userId: "c", netBalance: -0.3 },
    ]);

    expect(plan).toHaveLength(2);
    expect(plan[0]).toEqual({ fromUser: "c", toUser: "b", amount: 0.2 });
    expect(plan[1]).toEqual({ fromUser: "c", toUser: "a", amount: 0.1 });

    const total = plan.reduce((sum, edge) => sum + toPaise(edge.amount), 0);
    expect(total).toBe(30);
  });

  test("is deterministic when two members owe the same amount", () => {
    const members = [
      { userId: "zoe", netBalance: -100 },
      { userId: "amy", netBalance: -100 },
      { userId: "raj", netBalance: 200 },
    ];

    expect(simplifyGroupDebts(members)).toEqual(simplifyGroupDebts([...members].reverse()));
  });

  test("ignores members without an id", () => {
    const plan = simplifyGroupDebts([
      { userId: "", netBalance: 100 },
      { userId: "b", netBalance: -100 },
    ]);

    expect(plan).toEqual([]);
  });
});

describe("computeNetBalances", () => {
  test("nets paid, owed and settled amounts", () => {
    const balances = computeNetBalances({
      members: [{ userId: "a" }, { userId: "b" }],
      expenses: [
        {
          paidBy: "a",
          totalAmount: 300,
          splits: [
            { userId: "a", owedAmount: 150 },
            { userId: "b", owedAmount: 150 },
          ],
        },
      ],
      settlements: [],
    });

    expect(balances).toEqual([
      { userId: "a", netBalance: 150 },
      { userId: "b", netBalance: -150 },
    ]);
  });

  test("a settlement clears the debt", () => {
    const balances = computeNetBalances({
      members: [{ userId: "a" }, { userId: "b" }],
      expenses: [
        {
          paidBy: "a",
          totalAmount: 300,
          splits: [
            { userId: "a", owedAmount: 150 },
            { userId: "b", owedAmount: 150 },
          ],
        },
      ],
      settlements: [{ fromUserId: "b", toUserId: "a", amount: 150 }],
    });

    expect(balances).toEqual([
      { userId: "a", netBalance: 0 },
      { userId: "b", netBalance: 0 },
    ]);
  });
});
