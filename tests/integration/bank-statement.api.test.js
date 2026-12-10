const fs = require("fs");
const path = require("path");
const request = require("supertest");

const app = require("../../app");

const ExpenseModel = require("../../src/models/ExpenseModel");
const IncomeModel = require("../../src/models/IncomeModel");
const BankStatementTransactionModel = require("../../src/modules/bank-statements/models/BankStatementTransactionModel");

jest.setTimeout(60000);

// Bank statement import API: authentication, the read-only preview, the
// confirm write path, duplicate protection and the encrypted password vault.

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures");
const readFixture = (name) => fs.readFileSync(path.join(FIXTURE_DIR, name));

const BOB_CSV = [
  "\uFEFFTxn Date,Description,Chq/Ref No,Withdrawal Amt (Dr),Deposit Amt (Cr),Closing Balance",
  "01/04/2025,UPI/DR/123456789/ZOMATO/HDFC/4231,UPI123,450.00,,12500.00",
  "03/04/2025,NEFT CR-HDFC0000123-SALARY APRIL,N12345,,55000.00,67500.00",
  '05/04/2025,ATM WDL CASH BOB ATM MUMBAI,ATM99,"2,000.00",,65500.00',
].join("\n");

describe("Bank statement import API", () => {
  let token;
  let userID;

  const auth = (req) => req.set("Authorization", `Bearer ${token}`);

  const uploadCsv = () =>
    auth(request(app).post("/api/bank-statements/parse"))
      .field("bankName", "Bank of Baroda")
      .attach("file", Buffer.from(BOB_CSV), {
        filename: "bob-statement.csv",
        contentType: "text/csv",
      });

  beforeAll(async () => {
    const email = `statement_${Date.now()}@mail.com`;

    const signup = await request(app).post("/api/user").send({
      name: "Statement Owner",
      email,
      password: "Password123",
    });

    expect(signup.statusCode).toBe(201);
    userID = signup.body.data._id;

    const login = await request(app)
      .post("/api/user/login")
      .send({ email, password: "Password123" });

    expect(login.statusCode).toBe(200);
    token = login.body.data.token;
  });

  test("requires authentication on every route", async () => {
    expect((await request(app).get("/api/bank-statements/vault")).statusCode).toBe(401);
    expect((await request(app).post("/api/bank-statements/parse")).statusCode).toBe(401);
    expect((await request(app).post("/api/bank-statements/confirm")).statusCode).toBe(401);
    expect((await request(app).delete("/api/bank-statements/vault")).statusCode).toBe(401);
  });

  test("previews a BoB CSV without writing an expense or income", async () => {
    const response = await uploadCsv();

    expect(response.statusCode).toBe(200);

    const { transactions, summary } = response.body.data;

    expect(summary).toMatchObject({
      rowCount: 3,
      newCount: 3,
      duplicateCount: 0,
      totalDebit: 2450,
      totalCredit: 55000,
    });
    expect(summary.period).toEqual({ from: "2025-04-01", to: "2025-04-05" });

    expect(transactions[0]).toMatchObject({
      type: "DEBIT",
      amount: 450,
      merchantOrPayee: "Zomato",
      paymentMode: "UPI",
      suggestedCategory: "Food & Dining",
      isDuplicate: false,
    });
    expect(transactions[1]).toMatchObject({
      type: "CREDIT",
      amount: 55000,
      paymentMode: "NEFT",
      suggestedCategory: "Salary/Income",
    });
    expect(transactions[2].paymentMode).toBe("ATM");

    expect(await ExpenseModel.countDocuments({ userID })).toBe(0);
    expect(await IncomeModel.countDocuments({ userID })).toBe(0);
  });

  test("confirms selected rows into the existing ledgers", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/confirm"),
    ).send({
      bankName: "Bank of Baroda",
      fileName: "bob-statement.csv",
      transactions: [
        {
          date: "2025-04-01T12:00:00.000Z",
          type: "DEBIT",
          amount: 450,
          description: "UPI/DR/123456789/ZOMATO/HDFC/4231",
          ref: "123456789",
          merchantOrPayee: "Zomato",
          paymentMode: "UPI",
          category: "Food & Dining",
        },
        {
          date: "2025-04-03T12:00:00.000Z",
          type: "CREDIT",
          amount: 55000,
          description: "NEFT CR-HDFC0000123-SALARY APRIL",
          ref: "N12345",
          merchantOrPayee: "Salary April",
          paymentMode: "NEFT",
          category: "Salary/Income",
        },
      ],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      imported: 2,
      duplicates: 0,
      failed: 0,
    });

    const expenses = await ExpenseModel.find({ userID }).lean();
    const incomes = await IncomeModel.find({ userID }).lean();

    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe(450);
    expect(expenses[0].description).toMatch(/ZOMATO/);
    expect(expenses[0].categoryID).toBeTruthy();

    expect(incomes).toHaveLength(1);
    expect(incomes[0].amount).toBe(55000);
    expect(incomes[0].source).toBe("Salary April");

    expect(
      await BankStatementTransactionModel.countDocuments({ userID }),
    ).toBe(2);
  });

  test("flags the same statement as duplicated on a second parse", async () => {
    const response = await uploadCsv();

    expect(response.statusCode).toBe(200);
    expect(response.body.data.summary).toMatchObject({
      rowCount: 3,
      newCount: 1,
      duplicateCount: 2,
    });

    const duplicates = response.body.data.transactions.filter(
      (row) => row.isDuplicate,
    );

    expect(duplicates).toHaveLength(2);
    expect(duplicates.every((row) => row.importHash.length === 64)).toBe(true);
  });

  test("never saves a duplicate row twice", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/confirm"),
    ).send({
      bankName: "Bank of Baroda",
      transactions: [
        {
          date: "2025-04-01T12:00:00.000Z",
          type: "DEBIT",
          amount: 450,
          description: "UPI/DR/123456789/ZOMATO/HDFC/4231",
          ref: "123456789",
          merchantOrPayee: "Zomato",
          paymentMode: "UPI",
          category: "Food & Dining",
        },
      ],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      imported: 0,
      duplicates: 1,
      failed: 0,
    });

    expect(await ExpenseModel.countDocuments({ userID })).toBe(1);
    expect(
      await BankStatementTransactionModel.countDocuments({ userID }),
    ).toBe(2);
  });

  test("stores a vault password and never returns it", async () => {
    const saved = await auth(
      request(app).put("/api/bank-statements/vault"),
    ).send({ bankName: "Bank of Baroda", password: "bobtest123" });

    expect(saved.statusCode).toBe(200);
    expect(saved.body.data).toMatchObject({
      hasSavedPassword: true,
      bankName: "Bank of Baroda",
    });
    expect(JSON.stringify(saved.body)).not.toMatch(/bobtest123/);

    const status = await auth(
      request(app).get("/api/bank-statements/vault").query({
        bankName: "Bank of Baroda",
      }),
    );

    expect(status.statusCode).toBe(200);
    expect(status.body.data.hasSavedPassword).toBe(true);
    expect(JSON.stringify(status.body)).not.toMatch(/bobtest123/);
  });

  test("asks for the password of a locked PDF", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/parse"),
    ).attach("file", readFixture("bob-statement-locked.pdf"), {
      filename: "bob-locked.pdf",
      contentType: "application/pdf",
    });

    expect(response.statusCode).toBe(422);
    expect(response.body.code).toBe("PDF_PASSWORD_REQUIRED");
    expect(response.body.success).toBe(false);
  });

  test("rejects a wrong PDF password with a stable code", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/parse"),
    )
      .field("password", "wrong-password")
      .attach("file", readFixture("bob-statement-locked.pdf"), {
        filename: "bob-locked.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(422);
    expect(response.body.code).toBe("INVALID_PDF_PASSWORD");
  });

  test("unlocks a locked PDF with the supplied password", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/parse"),
    )
      .field("password", "bobtest123")
      .attach("file", readFixture("bob-statement-locked.pdf"), {
        filename: "bob-locked.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.transactions).toHaveLength(3);
    expect(response.body.data.transactions[0]).toMatchObject({
      type: "DEBIT",
      amount: 450,
      merchantOrPayee: "Zomato",
    });
  });

  test("unlocks a locked PDF with the saved vault password", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/parse"),
    )
      .field("useSavedPassword", "true")
      .attach("file", readFixture("bob-statement-locked.pdf"), {
        filename: "bob-locked.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.passwordSource).toBe("vault");
    expect(response.body.data.transactions).toHaveLength(3);
  });

  test("rejects a file that is not a CSV or PDF", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/parse"),
    ).attach("file", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
      filename: "screenshot.png",
      contentType: "image/png",
    });

    expect(response.statusCode).toBe(415);
    expect(response.body.code).toBe("UNSUPPORTED_STATEMENT_FILE");
  });

  test("rejects a confirm with no transactions", async () => {
    const response = await auth(
      request(app).post("/api/bank-statements/confirm"),
    ).send({ bankName: "Bank of Baroda", transactions: [] });

    expect(response.statusCode).toBe(400);
    expect(response.body.message).toBe("Validation failed");
  });

  test("deletes the saved vault password", async () => {
    const response = await auth(
      request(app).delete("/api/bank-statements/vault").query({
        bankName: "Bank of Baroda",
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      hasSavedPassword: false,
      deleted: true,
    });

    const status = await auth(
      request(app).get("/api/bank-statements/vault").query({
        bankName: "Bank of Baroda",
      }),
    );

    expect(status.body.data.hasSavedPassword).toBe(false);
  });
});
