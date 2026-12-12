const request = require("supertest");

const app = require("../../app");
const BankAccountModel = require("../../src/modules/bank-accounts/models/BankAccountModel");
const BankStatementTransactionModel = require("../../src/modules/bank-statements/models/BankStatementTransactionModel");

jest.setTimeout(60000);

// Saved bank accounts: only the last four digits are stored, the number is
// masked in every answer, and an import names the account it belongs to.

const signup = async (label) => {
  const response = await request(app)
    .post("/api/user")
    .send({
      name: `${label} Owner`,
      email: `bankaccounts_${label}_${Date.now()}@mail.com`,
      password: "Password123",
    });

  expect(response.statusCode).toBe(201);

  const login = await request(app)
    .post("/api/user/login")
    .send({ email: response.body.data.email, password: "Password123" });

  expect(login.statusCode).toBe(200);

  return { id: response.body.data._id, token: login.body.data.token };
};

describe("Bank accounts", () => {
  let server;
  let owner;
  let other;

  const auth = (req, token = owner.token) =>
    req.set("Authorization", `Bearer ${token}`);

  beforeAll(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));

    owner = await signup("owner");
    other = await signup("other");
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("requires authentication", async () => {
    expect((await request(server).get("/api/bank-accounts")).statusCode).toBe(
      401,
    );
  });

  test("saves an account and returns only the masked number", async () => {
    const response = await auth(
      request(server).post("/api/bank-accounts"),
    ).send({ bankName: "Bank of Baroda", last4: "1234" });

    expect(response.statusCode).toBe(201);
    expect(response.body.data).toMatchObject({
      bankName: "Bank of Baroda",
      last4: "1234",
      maskedNumber: "•••• 1234",
    });

    const list = await auth(request(server).get("/api/bank-accounts"));

    expect(list.statusCode).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(JSON.stringify(list.body.data)).not.toMatch(/accountNumber|fullNumber/);
  });

  test("refuses the same account twice", async () => {
    const response = await auth(
      request(server).post("/api/bank-accounts"),
    ).send({ bankName: "Bank of Baroda", last4: "1234" });

    expect(response.statusCode).toBe(409);
  });

  test("refuses a number that is not four digits", async () => {
    const response = await auth(
      request(server).post("/api/bank-accounts"),
    ).send({ bankName: "HDFC Bank", last4: "12" });

    expect(response.statusCode).toBe(400);
    expect(response.body.message).toBe("Validation failed");
  });

  test("saves the chosen account on each imported row", async () => {
    const created = await auth(
      request(server).post("/api/bank-accounts"),
    ).send({ bankName: "HDFC Bank", last4: "5678" });

    const accountID = created.body.data.id;

    const response = await auth(
      request(server).post("/api/bank-statements/confirm"),
    ).send({
      bankName: "HDFC Bank",
      fileName: "april.pdf",
      bankAccountID: accountID,
      transactions: [
        {
          date: "2026-04-02",
          type: "DEBIT",
          amount: 450,
          description: "Coffee",
          ref: "ACCT-1",
        },
      ],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      imported: 1,
      bankAccount: { id: accountID, maskedNumber: "•••• 5678" },
    });

    const row = await BankStatementTransactionModel.findOne({
      userID: owner.id,
      description: "Coffee",
    }).lean();

    expect(String(row.bankAccountID)).toBe(accountID);
  });

  test("refuses an account that belongs to another user", async () => {
    const created = await auth(
      request(server).post("/api/bank-accounts"),
      other.token,
    ).send({ bankName: "ICICI Bank", last4: "9999" });

    const response = await auth(
      request(server).post("/api/bank-statements/confirm"),
    ).send({
      bankName: "ICICI Bank",
      bankAccountID: created.body.data.id,
      transactions: [
        {
          date: "2026-04-03",
          type: "DEBIT",
          amount: 99,
          description: "Tea",
          ref: "ACCT-2",
        },
      ],
    });

    expect(response.statusCode).toBe(404);
  });

  test("removes only the caller's account", async () => {
    const created = await auth(
      request(server).post("/api/bank-accounts"),
      other.token,
    ).send({ bankName: "Axis Bank", last4: "4321" });

    const refused = await auth(
      request(server).delete(`/api/bank-accounts/${created.body.data.id}`),
    );

    expect(refused.statusCode).toBe(404);

    const removed = await auth(
      request(server).delete(`/api/bank-accounts/${created.body.data.id}`),
      other.token,
    );

    expect(removed.statusCode).toBe(200);
    expect(
      await BankAccountModel.countDocuments({ _id: created.body.data.id }),
    ).toBe(0);
  });
});
