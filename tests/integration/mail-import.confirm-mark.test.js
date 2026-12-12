const request = require("supertest");

const app = require("../../app");
const MailImportModel = require("../../src/modules/mail-import/models/MailImportModel");

jest.setTimeout(60000);

// The Imported mark is written by the confirm request itself, with the rows.
// A closed tab or a lost response can then never leave a saved statement
// unmarked, and a confirm that saves nothing must not mark the mail.

describe("Imported mark on confirm", () => {
  let server;
  let token;
  let userID;

  const confirm = (body) =>
    request(server)
      .post("/api/bank-statements/confirm")
      .set("Authorization", `Bearer ${token}`)
      .send(body);

  const row = (ref) => ({
    date: "2026-04-02",
    type: "DEBIT",
    amount: 450,
    description: "Coffee",
    ref,
  });

  beforeAll(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));

    const email = `mailmark_${Date.now()}@mail.com`;
    const signup = await request(server)
      .post("/api/user")
      .send({ name: "Mark Owner", email, password: "Password123" });

    expect(signup.statusCode).toBe(201);
    userID = signup.body.data._id;

    const login = await request(server)
      .post("/api/user/login")
      .send({ email, password: "Password123" });

    expect(login.statusCode).toBe(200);
    token = login.body.data.token;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("marks the mail when the rows are saved", async () => {
    const response = await confirm({
      bankName: "Bank of Baroda",
      fileName: "april.pdf",
      sourceMail: {
        messageId: "msg-1",
        attachmentId: "att-1",
        fileName: "april.pdf",
      },
      transactions: [row("MARK-1")],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({ imported: 1, mailMarked: true });

    const mark = await MailImportModel.findOne({
      userID,
      messageId: "msg-1",
      attachmentId: "att-1",
    }).lean();

    expect(mark).toMatchObject({ fileName: "april.pdf" });
    expect(mark).not.toHaveProperty("rowCount");
    expect(mark.importedAt).toBeTruthy();
  });

  test("does not mark a mail when every row is a duplicate", async () => {
    const response = await confirm({
      bankName: "Bank of Baroda",
      sourceMail: { messageId: "msg-2", attachmentId: "att-2" },
      transactions: [row("MARK-1")],
    });

    expect(response.body.data).toMatchObject({
      imported: 0,
      duplicates: 1,
      mailMarked: false,
    });
    expect(
      await MailImportModel.countDocuments({ userID, messageId: "msg-2" }),
    ).toBe(0);
  });

  test("keeps one mark when the same rows are confirmed again", async () => {
    const response = await confirm({
      bankName: "Bank of Baroda",
      sourceMail: { messageId: "msg-1", attachmentId: "att-1" },
      transactions: [row("MARK-1")],
    });

    expect(response.body.data).toMatchObject({ imported: 0, duplicates: 1 });
    expect(
      await MailImportModel.countDocuments({
        userID,
        messageId: "msg-1",
        attachmentId: "att-1",
      }),
    ).toBe(1);
  });
});
