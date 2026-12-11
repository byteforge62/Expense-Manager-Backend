const gmail = require("../../src/modules/mail-import/services/gmailOAuth.service");

// Gmail OAuth helpers: consent URL, token exchange, search query and the
// payload walk that finds a PDF attachment.

const ENV_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_OAUTH_REDIRECT_URL",
];

const saved = {};

beforeAll(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];

  process.env.GOOGLE_CLIENT_ID = "client-123.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "secret-456";
  process.env.GOOGLE_OAUTH_REDIRECT_URL =
    "https://api.example.com/api/mail-import/gmail/callback";
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const jsonResponse = (body, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => body,
});

describe("Gmail consent URL", () => {
  test("asks for read-only access and an offline token", () => {
    const url = new URL(gmail.buildAuthUrl("state-abc"));

    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe(
      "client-123.apps.googleusercontent.com",
    );
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://api.example.com/api/mail-import/gmail/callback",
    );
    expect(url.searchParams.get("scope")).toBe(gmail.GMAIL_READONLY_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("state-abc");
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  test("reports missing credentials instead of building a broken link", () => {
    const clientId = process.env.GOOGLE_CLIENT_ID;

    delete process.env.GOOGLE_CLIENT_ID;

    try {
      expect(() => gmail.buildAuthUrl("state")).toThrow(
        /not set up on this server/i,
      );
      expect(gmail.isConfigured()).toBe(false);
    } finally {
      process.env.GOOGLE_CLIENT_ID = clientId;
    }
  });
});

describe("token exchange", () => {
  test("sends the code and keeps the refresh token", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });

      return jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        scope: "https://www.googleapis.com/auth/gmail.readonly",
      });
    };

    const tokens = await gmail.exchangeCode("code-1", fetchImpl);

    expect(tokens).toEqual({
      refreshToken: "refresh-1",
      accessToken: "access-1",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
    });
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(String(calls[0].init.body)).toContain("grant_type=authorization_code");
    expect(String(calls[0].init.body)).toContain("code=code-1");
  });

  test("asks for a reconnect when Google sends no refresh token", async () => {
    const fetchImpl = async () => jsonResponse({ access_token: "access-1" });

    await expect(gmail.exchangeCode("code-1", fetchImpl)).rejects.toMatchObject({
      code: "GMAIL_RECONNECT_REQUIRED",
      statusCode: 409,
    });
  });

  test("turns invalid_grant into a reconnect, not a sign-out", async () => {
    const fetchImpl = async () =>
      jsonResponse({ error: "invalid_grant" }, false, 400);

    await expect(
      gmail.refreshAccessToken("old-token", fetchImpl),
    ).rejects.toMatchObject({ code: "GMAIL_RECONNECT_REQUIRED", statusCode: 409 });
  });

  test("returns a fresh access token", async () => {
    const fetchImpl = async () => jsonResponse({ access_token: "access-2" });

    expect(await gmail.refreshAccessToken("refresh-1", fetchImpl)).toBe(
      "access-2",
    );
  });
});

describe("access removal", () => {
  test("revokes the refresh token at Google", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });

      return jsonResponse({}, true, 200);
    };

    expect(await gmail.revokeToken("refresh-1", fetchImpl)).toEqual({
      revoked: true,
    });
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/revoke");
    expect(calls[0].init.method).toBe("POST");
    expect(String(calls[0].init.body)).toContain("token=refresh-1");
  });

  test("treats an already revoked token as removed", async () => {
    const fetchImpl = async () =>
      jsonResponse({ error: "invalid_token" }, false, 400);

    expect(await gmail.revokeToken("refresh-1", fetchImpl)).toEqual({
      revoked: true,
    });
  });

  test("reports a failed removal so the link is kept", async () => {
    const fetchImpl = async () =>
      jsonResponse({ error: "server_error" }, false, 500);

    await expect(
      gmail.revokeToken("refresh-1", fetchImpl),
    ).rejects.toMatchObject({
      code: "GMAIL_REVOKE_FAILED",
      statusCode: 502,
    });
  });
});

describe("statement search", () => {
  test("asks only for recent PDF mails in the inbox", () => {
    const query = gmail.buildSearchQuery(30);

    expect(query).toContain("has:attachment");
    expect(query).toContain("filename:pdf");
    expect(query).toContain("newer_than:30d");
    expect(query).toContain("-in:spam");
    expect(query).toContain("subject:statement");
  });

  test("keeps the window between one and ninety days", () => {
    expect(gmail.buildSearchQuery(0)).toContain("newer_than:1d");
    expect(gmail.buildSearchQuery(400)).toContain("newer_than:90d");
  });
});

describe("message summary", () => {
  const message = {
    id: "msg-1",
    internalDate: "1765000000000",
    payload: {
      headers: [
        { name: "Subject", value: "Your BoB account statement" },
        { name: "From", value: "Bank of Baroda <alerts@bob.example>" },
      ],
      parts: [
        { mimeType: "text/html", filename: "", body: {} },
        {
          mimeType: "multipart/mixed",
          parts: [
            {
              mimeType: "application/pdf",
              filename: "statement-april.pdf",
              body: { attachmentId: "att-1", size: 2048 },
            },
            {
              mimeType: "image/png",
              filename: "logo.png",
              body: { attachmentId: "att-2", size: 100 },
            },
          ],
        },
      ],
    },
  };

  test("keeps only PDF attachments and reads the sender", () => {
    const summary = gmail.summarizeMessage(message);

    expect(summary).toMatchObject({
      messageId: "msg-1",
      subject: "Your BoB account statement",
      fromName: "Bank of Baroda",
      fromEmail: "alerts@bob.example",
    });
    expect(summary.date).toBe(new Date(1765000000000).toISOString());
    expect(summary.attachments).toEqual([
      {
        attachmentId: "att-1",
        fileName: "statement-april.pdf",
        size: 2048,
      },
    ]);
  });

  test("reads a plain address without a name", () => {
    expect(gmail.parseSender("alerts@bob.example")).toEqual({
      fromName: "",
      fromEmail: "alerts@bob.example",
    });
  });
});

describe("attachment download", () => {
  test("decodes base64url bytes", async () => {
    const bytes = Buffer.from("%PDF-1.4 hello");

    const fetchImpl = async () =>
      jsonResponse({ data: bytes.toString("base64url") });

    const buffer = await gmail.downloadAttachment(
      "access-1",
      { messageId: "msg-1", attachmentId: "att-1" },
      fetchImpl,
    );

    expect(buffer.toString()).toBe("%PDF-1.4 hello");
  });

  test("refuses an empty attachment", async () => {
    const fetchImpl = async () => jsonResponse({ data: "" });

    await expect(
      gmail.downloadAttachment(
        "access-1",
        { messageId: "msg-1", attachmentId: "att-1" },
        fetchImpl,
      ),
    ).rejects.toMatchObject({ code: "GMAIL_ATTACHMENT_EMPTY" });
  });
});
