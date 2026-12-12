const request = require("supertest");

const app = require("../../app");

jest.setTimeout(60000);

// Saved statement rows name their account, and the totals per account cover
// every saved row, not only the rows the list returns.

const signup = async () => {
  const response = await request(app)
    .post("/api/user")
    .send({
      name: "Ledger Owner",
      email: `statementledger_${Date.now()}@mail.com`,
      password: "Password123",
    });

  expect(response.statusCode).toBe(201);

  const login = await request(app)
    .post("/api/user/login")
    .send({ email: response.body.data.email, password: "Password123" });

  expect(login.statusCode).toBe(200);

  return { id: response.body.data._id, token: login.body.data.token };
};

describe("Imported statement rows", () => {
  let server;
  let owner;
  let accountId;

  const auth = (req) => req.set("Authorization", `Bearer ${owner.token}`);

  const confirm = (body) =>
    auth(request(server).post("/api/bank-statements/confirm")).send(body);

  const row = (ref, amount = 450) => ({
    date: "2026-04-02",
    type: "DEBIT",
    amount,
    description: `Coffee ${ref}`,
    ref,
  });

  beforeAll(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));

    owner = await signup();

    const account = await auth(
      request(server).post("/api/bank-accounts"),
    ).send({ bankName: "HDFC Bank", last4: "5678" });

    expect(account.statusCode).toBe(201);
    accountId = account.body.data.id;

    expect(
      (
        await confirm({
          bankName: "HDFC Bank",
          bankAccountID: accountId,
          transactions: [row("LEDGER-1", 450), row("LEDGER-2", 150)],
        })
      ).body.data.imported,
    ).toBe(2);

    expect(
      (
        await confirm({
          bankName: "HDFC Bank",
          transactions: [
            {
              date: "2026-04-03",
              type: "CREDIT",
              amount: 900,
              description: "Salary",
              ref: "LEDGER-3",
            },
          ],
        })
      ).body.data.imported,
    ).toBe(1);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("requires authentication", async () => {
    expect(
      (await request(server).get("/api/bank-statements/imports")).statusCode,
    ).toBe(401);
  });

  test("names the saved account on each row, masked", async () => {
    const response = await auth(
      request(server).get("/api/bank-statements/imports"),
    );

    expect(response.statusCode).toBe(200);

    const saved = response.body.data.rows.find(
      (entry) => entry.merchantOrPayee === "Coffee" || entry.description.includes("LEDGER-1"),
    );

    expect(saved.account).toMatchObject({
      id: accountId,
      bankName: "HDFC Bank",
      maskedNumber: "•••• 5678",
    });

    const withoutAccount = response.body.data.rows.find(
      (entry) => entry.description === "Salary",
    );

    expect(withoutAccount.account).toBeNull();
    expect(JSON.stringify(response.body.data)).not.toMatch(/5678\d{4,}/);
  });

  test("totals every saved row for each account", async () => {
    const response = await auth(
      request(server).get("/api/bank-statements/imports"),
    );

    const data = response.body.data;

    expect(data.totalRows).toBe(3);
    expect(data.accounts).toHaveLength(2);

    const withAccount = data.accounts.find(
      (entry) => entry.account?.id === accountId,
    );

    expect(withAccount).toMatchObject({
      count: 2,
      debit: 600,
      credit: 0,
      account: { bankName: "HDFC Bank", maskedNumber: "•••• 5678" },
    });

    const withoutAccount = data.accounts.find((entry) => !entry.account);

    expect(withoutAccount).toMatchObject({ count: 1, debit: 0, credit: 900 });
  });

  test("keeps the totals for all rows when the list is short", async () => {
    const response = await auth(
      request(server).get("/api/bank-statements/imports?limit=1"),
    );

    expect(response.statusCode).toBe(200);
    expect(response.body.data.rows).toHaveLength(1);
    expect(response.body.data.totalRows).toBe(3);
    expect(response.body.data.accounts).toHaveLength(2);
  });

  test("filters the rows, the count and the totals", async () => {
    const credits = await auth(
      request(server).get("/api/bank-statements/imports?type=CREDIT"),
    );

    expect(credits.statusCode).toBe(200);
    expect(credits.body.data.totalRows).toBe(1);
    expect(credits.body.data.rows).toHaveLength(1);
    expect(credits.body.data.accounts).toEqual([
      expect.objectContaining({ count: 1, debit: 0, credit: 900 }),
    ]);

    const withoutAccount = await auth(
      request(server).get("/api/bank-statements/imports?account=none"),
    );

    expect(withoutAccount.body.data.totalRows).toBe(1);
    expect(withoutAccount.body.data.rows[0].account).toBeNull();

    const byAccount = await auth(
      request(server).get(`/api/bank-statements/imports?account=${accountId}`),
    );

    expect(byAccount.body.data.totalRows).toBe(2);

    const search = await auth(
      request(server).get("/api/bank-statements/imports?search=coffee"),
    );

    expect(search.body.data.totalRows).toBe(2);

    const dated = await auth(
      request(server).get(
        "/api/bank-statements/imports?from=2026-04-03&to=2026-04-03",
      ),
    );

    expect(dated.body.data.totalRows).toBe(1);
    expect(dated.body.data.rows[0].type).toBe("CREDIT");
  });

  test("refuses a date range that goes backwards", async () => {
    const response = await auth(
      request(server).get(
        "/api/bank-statements/imports?from=2026-04-05&to=2026-04-01",
      ),
    );

    expect(response.statusCode).toBe(400);
  });

  test("sets the account only on the rows that pass the filters", async () => {
    const response = await auth(
      request(server).patch("/api/bank-statements/imports/account?type=DEBIT"),
    ).send({ accountID: accountId });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.updated).toBe(0);
  });

  test("sets one saved account on the rows without one", async () => {
    const response = await auth(
      request(server).patch("/api/bank-statements/imports/account"),
    ).send({ accountID: accountId });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      updated: 1,
      account: { id: accountId, maskedNumber: "•••• 5678" },
    });

    const list = await auth(
      request(server).get("/api/bank-statements/imports"),
    );
    const data = list.body.data;

    expect(data.rows.every((entry) => entry.account?.id === accountId)).toBe(
      true,
    );
    expect(data.accounts).toHaveLength(1);
    expect(data.accounts[0]).toMatchObject({
      count: 3,
      debit: 600,
      credit: 900,
      account: { id: accountId, maskedNumber: "•••• 5678" },
    });
  });

  test("sets nothing a second time", async () => {
    const again = await auth(
      request(server).patch("/api/bank-statements/imports/account"),
    ).send({ accountID: accountId });

    expect(again.statusCode).toBe(200);
    expect(again.body.data.updated).toBe(0);
  });

  test("sets the account on one row", async () => {
    const created = await auth(
      request(server).post("/api/bank-accounts"),
    ).send({ bankName: "ICICI Bank", last4: "4321" });

    const secondAccount = created.body.data.id;
    const list = await auth(
      request(server).get("/api/bank-statements/imports?limit=1"),
    );
    const rowId = list.body.data.rows[0].id;

    const response = await auth(
      request(server).patch(`/api/bank-statements/imports/${rowId}/account`),
    ).send({ accountID: secondAccount });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      updated: 1,
      account: { id: secondAccount, maskedNumber: "•••• 4321" },
    });

    const after = await auth(
      request(server).get("/api/bank-statements/imports"),
    );
    const row = after.body.data.rows.find((entry) => entry.id === rowId);

    expect(row.account).toMatchObject({
      id: secondAccount,
      maskedNumber: "•••• 4321",
    });
    expect(after.body.data.accounts.length).toBeGreaterThan(1);
  });

  test("refuses a row that does not exist", async () => {
    const response = await auth(
      request(server).patch(
        "/api/bank-statements/imports/64b7f0c2a0a0a0a0a0a0a0a0/account",
      ),
    ).send({ accountID: accountId });

    expect(response.statusCode).toBe(404);
  });
});
