const request = require("supertest");

const app = require("../../app");

jest.mock("../../src/modules/mail-import/services/gmailOAuth.service", () => ({
  isConfigured: jest.fn(() => true),
  buildAuthUrl: jest.fn(() => "https://accounts.google.com/o/oauth2/v2/auth"),
  exchangeCode: jest.fn(),
  refreshAccessToken: jest.fn(),
  revokeToken: jest.fn(),
  fetchMailboxEmail: jest.fn(),
  listMessageIds: jest.fn(),
  getMessage: jest.fn(),
  summarizeMessage: jest.fn((message) => message),
  downloadAttachment: jest.fn(),
}));

const gmail = require("../../src/modules/mail-import/services/gmailOAuth.service");
const mailService = require("../../src/modules/mail-import/services/mailImport.service");
const MailConnectionModel = require("../../src/modules/mail-import/models/MailConnectionModel");

jest.setTimeout(60000);

// A linked mailbox must keep a usable refresh token. The vault names its
// cipher text `encryptedPassword` while the mail row names it
// `encryptedRefreshToken`; a spread of the vault result stored no token, and
// every later read looked like a revoked Google grant.

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "secret-456",
  GOOGLE_OAUTH_REDIRECT_URL:
    "https://api.example.com/api/mail-import/gmail/callback",
};

describe("Mail import connection", () => {
  let userID;
  let savedEnv;

  beforeAll(async () => {
    savedEnv = { ...process.env };
    Object.assign(process.env, GOOGLE_ENV);

    const response = await request(app).post("/api/user").send({
      name: "Mail Owner",
      email: `mailconnect_${Date.now()}@mail.com`,
      password: "Password123",
    });

    expect(response.statusCode).toBe(201);
    userID = response.body.data._id;
  });

  afterAll(() => {
    for (const key of Object.keys(GOOGLE_ENV)) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  test("saves the refresh token and reads the mailbox with it", async () => {
    gmail.exchangeCode.mockResolvedValue({
      refreshToken: "refresh-token-abc",
      accessToken: "access-token-xyz",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
    });
    gmail.fetchMailboxEmail.mockResolvedValue("owner@example.com");
    gmail.refreshAccessToken.mockResolvedValue("fresh-access-token");
    gmail.listMessageIds.mockResolvedValue([]);

    await mailService.completeConnection({
      state: mailService.signState(userID),
      code: "one-time-code",
    });

    const record = await MailConnectionModel.findOne({ userID })
      .select("+encryptedRefreshToken +iv +authTag")
      .lean();

    expect(record.email).toBe("owner@example.com");
    expect(record.encryptedRefreshToken).toBeTruthy();
    expect(record.encryptedRefreshToken).not.toContain("refresh-token-abc");
    expect(record.iv).toBeTruthy();
    expect(record.authTag).toBeTruthy();

    const list = await mailService.listStatementMails(userID, { days: 7 });

    expect(gmail.refreshAccessToken).toHaveBeenCalledWith(
      "refresh-token-abc",
      undefined,
    );
    expect(list).toMatchObject({
      mailbox: "owner@example.com",
      scanned: 0,
      mails: [],
    });
  });

  test("marks a saved attachment and shows it in the mail list", async () => {
    gmail.listMessageIds.mockResolvedValue(["m-1", "m-2"]);
    gmail.getMessage.mockImplementation(async (_token, id) => ({
      messageId: id,
      attachments: [
        {
          attachmentId: `att-${id}`,
          fileName: `${id}.pdf`,
          size: 100,
          imported: false,
        },
      ],
    }));

    await mailService.markMailImported(userID, {
      messageId: "m-1",
      attachmentId: "att-m-1",
      fileName: "m-1.pdf",
      rowCount: 12,
    });

    const list = await mailService.listStatementMails(userID, { days: 7 });

    const saved = list.mails.find((mail) => mail.messageId === "m-1");
    const other = list.mails.find((mail) => mail.messageId === "m-2");

    expect(saved.attachments[0]).toMatchObject({
      imported: true,
      fileName: "m-1.pdf",
    });
    expect(saved.attachments[0].importedAt).toBeTruthy();
    expect(other.attachments[0].imported).toBe(false);
  });

  test("asks for a reconnect when the grant is gone", async () => {
    gmail.refreshAccessToken.mockRejectedValueOnce(
      Object.assign(new Error("Google ended access"), {
        statusCode: 409,
        code: "GMAIL_RECONNECT_REQUIRED",
      }),
    );

    await expect(
      mailService.listStatementMails(userID, { days: 7 }),
    ).rejects.toMatchObject({ code: "GMAIL_RECONNECT_REQUIRED" });

    // The stale link is gone, so the page offers Connect Gmail again.
    expect(await MailConnectionModel.findOne({ userID })).toBeNull();
  });

  test("clears the link when the import path sees a dead grant", async () => {
    await mailService.completeConnection({
      state: mailService.signState(userID),
      code: "one-time-code",
    });

    gmail.refreshAccessToken.mockRejectedValueOnce(
      Object.assign(new Error("Google ended access"), {
        statusCode: 409,
        code: "GMAIL_RECONNECT_REQUIRED",
      }),
    );

    await expect(
      mailService.importAttachment(userID, {
        messageId: "msg-1",
        attachmentId: "att-1",
        bankName: "Bank of Baroda",
      }),
    ).rejects.toMatchObject({ code: "GMAIL_RECONNECT_REQUIRED" });
    expect(await MailConnectionModel.findOne({ userID })).toBeNull();
  });

  test("disconnecting removes the access at Google", async () => {
    await mailService.completeConnection({
      state: mailService.signState(userID),
      code: "one-time-code",
    });

    gmail.revokeToken.mockResolvedValueOnce({ revoked: true });

    const result = await mailService.disconnect(userID);

    expect(gmail.revokeToken).toHaveBeenCalledWith(
      "refresh-token-abc",
      undefined,
    );
    expect(result).toEqual({ disconnected: true, revoked: true });
    expect(await MailConnectionModel.findOne({ userID })).toBeNull();
  });

  test("keeps the link when Google does not confirm the removal", async () => {
    await mailService.completeConnection({
      state: mailService.signState(userID),
      code: "one-time-code",
    });

    gmail.revokeToken.mockRejectedValueOnce(
      Object.assign(new Error("Google did not confirm"), {
        statusCode: 502,
        code: "GMAIL_REVOKE_FAILED",
      }),
    );

    await expect(mailService.disconnect(userID)).rejects.toMatchObject({
      code: "GMAIL_REVOKE_FAILED",
    });
    expect(await MailConnectionModel.findOne({ userID })).not.toBeNull();

    gmail.revokeToken.mockResolvedValueOnce({ revoked: true });
    await mailService.disconnect(userID);
  });
});
