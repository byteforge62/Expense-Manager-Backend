jest.mock("../../src/services/user.service", () => ({
  loginUser: jest.fn(),
  refreshToken: jest.fn(),
}));

const UserService = require("../../src/services/user.service");
const {
  LoginUser,
  RefreshToken,
} = require("../../src/Controllers/UserController");

/**
 * The frontend and API are separate sites in production (Vercel → Render), so
 * the auth cookies must be `SameSite=None; Secure` there to be sent at all.
 * Over plain http on localhost that combination is refused by browsers, so
 * development stays on `Lax` with `secure: false`.
 *
 * These tests read the options the handlers actually hand to `res.cookie`, not
 * a helper, so they fail if the flags stop reaching the refresh cookie.
 */

const REFRESH_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

/**
 * `asyncHandler` does not return the handler's promise, so awaiting the
 * handler proves nothing. The response promise settles when `json()` runs —
 * after the cookies are set — and rejects if the handler hits an error.
 */
const makeResponse = () => {
  const cookies = [];
  let settle;

  const responded = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });

  const res = {
    statusCode: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json() {
      settle.resolve();
      return this;
    },
    cookie(name, value, options) {
      cookies.push({ name, value, options });
      return this;
    },
  };

  const next = jest.fn((error) => settle.reject(error));

  return { res, cookies, responded, next };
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

      const { res, cookies, responded, next } = makeResponse();

      RefreshToken({ cookies: { refreshToken: "old-refresh" } }, res, next);
      await responded;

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

    const { res, cookies, responded, next } = makeResponse();

    LoginUser(
      { body: { email: "test@example.com", password: "pw" } },
      res,
      next,
    );
    await responded;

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
