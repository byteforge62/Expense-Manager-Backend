jest.mock("../../src/services/user.service", () => ({
  loginUser: jest.fn(),
  refreshToken: jest.fn(),
}));

const UserService = require("../../src/services/user.service");
const {
  LoginUser,
  RefreshToken,
} = require("../../src/controllers/user.controller");

/**
 * The frontend and API are separate sites in production (Vercel → Render), so
 * the auth cookies must be `SameSite=None; Secure` there to be sent at all.
 * Over plain http on localhost that combination is refused by browsers, so
 * development stays on `Lax` with `secure: false`.
 *
 * These tests read the options the handlers actually hand to `res.cookie`, not
 * a helper, so they fail if the flags stop reaching the refresh cookie.
 * `asyncHandler` returns the handler's promise, so awaiting the handler waits
 * for the response — and rethrows anything the handler fails with.
 */

const REFRESH_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

const makeResponse = () => {
  const cookies = [];
  const res = {
    statusCode: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
    cookie(name, value, options) {
      cookies.push({ name, value, options });
      return this;
    },
  };

  return { res, cookies };
};

const refreshCookieOf = (cookies) =>
  cookies.find((cookie) => cookie.name === "refreshToken");

describe("Auth cookie flags", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    jest.clearAllMocks();
  });

  test.each([
    ["production", "none", true],
    ["development", "lax", false],
  ])(
    "refreshing sets the refreshToken cookie with %s flags",
    async (nodeEnv, sameSite, secure) => {
      process.env.NODE_ENV = nodeEnv;
      UserService.refreshToken.mockResolvedValue({
        accessToken: "new-access",
        refreshToken: "new-refresh",
      });

      const { res, cookies } = makeResponse();

      await RefreshToken(
        { cookies: { refreshToken: "old-refresh" } },
        res,
        jest.fn(),
      );

      const refreshCookie = refreshCookieOf(cookies);

      expect(refreshCookie).toBeDefined();
      expect(refreshCookie.options).toMatchObject({
        httpOnly: true,
        sameSite,
        secure,
        path: "/",
        maxAge: REFRESH_MAX_AGE,
      });
      expect(UserService.refreshToken).toHaveBeenCalledWith("old-refresh");
      expect(res.statusCode).toBe(200);
    },
  );

  test("login sets the same production flags on the refreshToken cookie", async () => {
    process.env.NODE_ENV = "production";
    UserService.loginUser.mockResolvedValue({
      accessToken: "access",
      refreshToken: "refresh",
      user: { _id: "user-1", name: "Test", email: "test@example.com" },
    });

    const { res, cookies } = makeResponse();

    await LoginUser(
      { body: { email: "test@example.com", password: "pw" } },
      res,
      jest.fn(),
    );

    const refreshCookie = refreshCookieOf(cookies);

    expect(refreshCookie).toBeDefined();
    expect(refreshCookie.options).toMatchObject({
      httpOnly: true,
      sameSite: "none",
      secure: true,
      path: "/",
      maxAge: REFRESH_MAX_AGE,
    });
  });
});
