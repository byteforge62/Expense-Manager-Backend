const request = require("supertest");

const app = require("../../app");

jest.mock("../../src/modules/mail-import/services/gmailOAuth.service", () => {
  const actual = jest.requireActual(
    "../../src/modules/mail-import/services/gmailOAuth.service",
  );

  return {
    ...actual,
    refreshAccessToken: jest.fn(),
    listMessageIds: jest.fn(),
    getMessage: jest.fn(),
  };
});

const gmail = require("../../src/modules/mail-import/services/gmailOAuth.service");
const vault = require("../../src/modules/bank-statements/services/statementVault.service");
const MailConnectionModel = require("../../src/modules/mail-import/models/MailConnectionModel");
const NotificationModel = require("../../src/models/NotificationModel");
const {
  runDailyStatementMailCheck,
} = require("../../src/modules/mail-import/services/mailNotification.service");

jest.setTimeout(60000);

// Daily statement mail sweep: one in-app notification for each new statement
// mail, no duplicate on a second run, and one broken mailbox does not stop the
// others.

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "secret-456",
  GOOGLE_OAUTH_REDIRECT_URL:
    "https://api.example.com/api/mail-import/gmail/callback",
};

const HOUR = 60 * 60 * 1000;

const signup = async (label) => {
  const response = await request(app).post("/api/user").send({
    name: `${label} Owner`,
    email: `mailsweep_${label}_${Date.now()}@mail.com`,
    password: "Password123",
  });

  expect(response.statusCode).toBe(201);

  return response.body.data._id;
};

const connectMailbox = async (userID, { refreshToken, connectedAt }) => {
  const sealed = vault.encryptPassword(refreshToken);

  return MailConnectionModel.create({
    userID,
    provider: "gmail",
    email: `${refreshToken}@example.com`,
    encryptedRefreshToken: sealed.encryptedPassword,
    iv: sealed.iv,
    authTag: sealed.authTag,
    connectedAt,
  });
};

const statementMail = (id, arrivedAt) => ({
  id,
  internalDate: String(arrivedAt),
  payload: {
    headers: [
      { name: "Subject", value: `Account statement ${id}` },
      { name: "From", value: "Bank of Baroda <alerts@bob.example>" },
    ],
    parts: [
      {
        mimeType: "application/pdf",
        filename: `${id}.pdf`,
        body: { attachmentId: `att-${id}`, size: 2048 },
      },
    ],
  },
});

describe("Daily statement mail sweep", () => {
  let savedEnv;

  beforeAll(() => {
    savedEnv = { ...process.env };
    Object.assign(process.env, GOOGLE_ENV);
  });

  afterAll(() => {
    for (const key of Object.keys(GOOGLE_ENV)) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    // The sweep walks every linked mailbox, so each test starts with none.
    await MailConnectionModel.deleteMany({});
    await NotificationModel.deleteMany({});
  });

  test("notifies once for a new mail and never twice", async () => {
    const now = Date.now();
    const userID = await signup("single");

    await connectMailbox(userID, {
      refreshToken: "refresh-single",
      connectedAt: new Date(now - 6 * HOUR),
    });

    gmail.refreshAccessToken.mockResolvedValue("access-token");
    gmail.listMessageIds.mockResolvedValue(["new-mail", "old-mail"]);
    gmail.getMessage.mockImplementation(async (_token, id) =>
      id === "new-mail"
        ? statementMail(id, now - HOUR)
        : statementMail(id, now - 30 * HOUR),
    );

    const first = await runDailyStatementMailCheck();

    expect(first).toMatchObject({ mailboxes: 1, mailsFound: 1, notified: 1 });
    // A mail that predates the connection is not announced.
    expect(gmail.listMessageIds).toHaveBeenCalledWith("access-token", { days: 2 });

    const notifications = await NotificationModel.find({
      userID,
      type: "statement.mail",
    }).lean();

    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      type: "statement.mail",
      category: "system",
      dedupeKey: "statement_mail:new-mail",
    });
    expect(notifications[0].message).toContain("Account statement new-mail");
    expect(notifications[0].data).toMatchObject({
      messageId: "new-mail",
      fileName: "new-mail.pdf",
    });

    const second = await runDailyStatementMailCheck();

    expect(second).toMatchObject({ mailsFound: 1, notified: 0, skipped: 1 });
    expect(
      await NotificationModel.countDocuments({ userID, type: "statement.mail" }),
    ).toBe(1);
  });

  test("keeps going when one mailbox fails", async () => {
    const now = Date.now();
    const brokenUser = await signup("broken");
    const goodUser = await signup("good");

    await connectMailbox(brokenUser, {
      refreshToken: "refresh-broken",
      connectedAt: new Date(now - 6 * HOUR),
    });
    await connectMailbox(goodUser, {
      refreshToken: "refresh-good",
      connectedAt: new Date(now - 6 * HOUR),
    });

    gmail.refreshAccessToken.mockImplementation(async (refreshToken) => {
      if (refreshToken === "refresh-broken") {
        throw Object.assign(new Error("Google ended access"), {
          statusCode: 409,
          code: "GMAIL_RECONNECT_REQUIRED",
        });
      }

      return "access-token";
    });
    gmail.listMessageIds.mockResolvedValue(["good-mail"]);
    gmail.getMessage.mockResolvedValue(statementMail("good-mail", now - HOUR));

    const result = await runDailyStatementMailCheck();

    expect(result).toMatchObject({ mailboxes: 2, failures: 1, notified: 1 });
    // The dead link is removed; the healthy one stays.
    expect(await MailConnectionModel.findOne({ userID: brokenUser })).toBeNull();
    expect(await MailConnectionModel.findOne({ userID: goodUser })).not.toBeNull();
    expect(
      await NotificationModel.countDocuments({
        userID: goodUser,
        type: "statement.mail",
      }),
    ).toBe(1);
    expect(
      await NotificationModel.countDocuments({
        userID: brokenUser,
        type: "statement.mail",
      }),
    ).toBe(0);
  });
});
