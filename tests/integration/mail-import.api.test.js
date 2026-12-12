const request = require("supertest");

const app = require("../../app");

jest.setTimeout(60000);

// Mail import API: the auth guard, the unconfigured server, the signed state
// on the Google callback, and the "connect Gmail first" guard. No Google call
// is made here: the token exchange runs in the unit test with a fake fetch.

const ENV_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_OAUTH_REDIRECT_URL",
];

const saved = {};

describe("Mail import API", () => {
  let server;
  let token;

  const auth = (req) => req.set("Authorization", `Bearer ${token}`);

  const clearGoogleEnv = () => {
    for (const key of ENV_KEYS) delete process.env[key];
  };

  const setGoogleEnv = () => {
    process.env.GOOGLE_CLIENT_ID = "client-123.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "secret-456";
    process.env.GOOGLE_OAUTH_REDIRECT_URL =
      "https://api.example.com/api/mail-import/gmail/callback";
  };

  beforeAll(async () => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];

    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));

    const email = `mailimport_${Date.now()}_${Math.random()
      .toString(16)
      .slice(2, 8)}@mail.com`;

    const signup = await request(server).post("/api/user").send({
      name: "Mail Owner",
      email,
      password: "Password123",
    });

    expect(signup.statusCode).toBe(201);

    const login = await request(server)
      .post("/api/user/login")
      .send({ email, password: "Password123" });

    expect(login.statusCode).toBe(200);
    token = login.body.data.token;
  });

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }

    await new Promise((resolve) => server.close(resolve));
  });

  test("requires authentication on every protected route", async () => {
    expect((await request(server).get("/api/mail-import/gmail/status")).statusCode).toBe(401);
    expect((await request(server).get("/api/mail-import/gmail/auth-url")).statusCode).toBe(401);
    expect((await request(server).get("/api/mail-import/gmail/messages")).statusCode).toBe(401);
    expect((await request(server).post("/api/mail-import/gmail/import").send({})).statusCode).toBe(401);
    expect((await request(server).post("/api/mail-import/gmail/disconnect")).statusCode).toBe(401);
    expect(
      (await request(server)
        .post("/api/mail-import/gmail/mark-imported")
        .send({ messageId: "m-1", attachmentId: "att-1" })).statusCode,
    ).toBe(401);
  });

  test("reports an unlinked mailbox and an unconfigured server", async () => {
    clearGoogleEnv();

    const response = await auth(request(server).get("/api/mail-import/gmail/status"));

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      provider: "gmail",
      configured: false,
      connected: false,
      email: "",
    });
  });

  test("refuses to start a sign-in without server credentials", async () => {
    clearGoogleEnv();

    const response = await auth(
      request(server).get("/api/mail-import/gmail/auth-url"),
    );

    expect(response.statusCode).toBe(503);
    expect(response.body.code).toBe("GMAIL_NOT_CONFIGURED");
    expect(response.body.requestId).toBeTruthy();
  });

  test("returns a consent link with a signed state when configured", async () => {
    setGoogleEnv();

    const response = await auth(
      request(server).get("/api/mail-import/gmail/auth-url"),
    );

    expect(response.statusCode).toBe(200);

    const url = new URL(response.body.data.url);

    expect(url.hostname).toBe("accounts.google.com");
    expect(url.searchParams.get("scope")).toMatch(/gmail\.readonly/);
    expect(url.searchParams.get("state")).toBeTruthy();
  });

  test("sends the callback back to the import page with the error code", async () => {
    setGoogleEnv();

    const response = await request(server)
      .get("/api/mail-import/gmail/callback?state=not-a-real-state&code=abc")
      .redirects(0);

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toMatch(/\/private\/import\?/);
    expect(response.headers.location).toContain("gmail=error");
    expect(response.headers.location).toContain("GMAIL_INVALID_STATE");
  });

  test("asks the user to connect Gmail before listing mails", async () => {
    setGoogleEnv();

    const response = await auth(
      request(server).get("/api/mail-import/gmail/messages"),
    );

    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe("GMAIL_NOT_CONNECTED");
  });

  test("asks the user to connect Gmail before importing an attachment", async () => {
    setGoogleEnv();

    const response = await auth(
      request(server).post("/api/mail-import/gmail/import"),
    ).send({ messageId: "msg-1", attachmentId: "att-1" });

    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe("GMAIL_NOT_CONNECTED");
  });

  test("accepts a long Gmail attachment id", async () => {
    setGoogleEnv();

    const response = await auth(
      request(server).post("/api/mail-import/gmail/import"),
    ).send({ messageId: "msg-1", attachmentId: "a".repeat(600) });

    // Past validation, so the only thing left to report is the missing link.
    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe("GMAIL_NOT_CONNECTED");
  });

  test("validates the import body before the mailbox is touched", async () => {
    const response = await auth(
      request(server).post("/api/mail-import/gmail/import"),
    ).send({ messageId: "", attachmentId: "" });

    expect(response.statusCode).toBe(400);
    expect(response.body.message).toBe("Validation failed");
  });

  test("records an imported mail and accepts a repeat", async () => {
    const body = {
      messageId: "msg-1",
      attachmentId: "att-1",
      fileName: "april.pdf",
      rowCount: 4,
    };

    const first = await auth(
      request(server).post("/api/mail-import/gmail/mark-imported"),
    ).send(body);
    const second = await auth(
      request(server).post("/api/mail-import/gmail/mark-imported"),
    ).send(body);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.body.data).toEqual({ imported: true });
  });

  test("rejects a mark without a message or attachment", async () => {
    const response = await auth(
      request(server).post("/api/mail-import/gmail/mark-imported"),
    ).send({ messageId: "", attachmentId: "" });

    expect(response.statusCode).toBe(400);
    expect(response.body.message).toBe("Validation failed");
  });

  test("disconnecting an unlinked mailbox reports no change", async () => {
    const response = await auth(
      request(server).post("/api/mail-import/gmail/disconnect"),
    );

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toEqual({ disconnected: false, revoked: false });
  });
});
