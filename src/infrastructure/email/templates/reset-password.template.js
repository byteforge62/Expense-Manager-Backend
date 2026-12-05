// Password reset email: same card, accent and logo as the welcome mail.

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });

const firstNameOf = (name) => {
  const first = String(name || "").trim().split(/\s+/)[0];
  return first || "there";
};

// Origin for footer links; empty when the reset URL is malformed.
const originOf = (resetUrl) => {
  try {
    return new URL(resetUrl).origin;
  } catch {
    return "";
  }
};

const buildText = ({ name, resetUrl, expiresInMinutes }) => {
  const origin = originOf(resetUrl);

  return [
    `Hi ${firstNameOf(name)},`,
    "",
    "We received a request to reset the password for your FinTrack account.",
    "",
    `Choose a new password (valid for ${expiresInMinutes} minutes, single use):`,
    resetUrl,
    "",
    "If you did not request this, you can ignore this email. Your password will not change, and the link above can only be used after it is opened from this inbox.",
    "",
    "FinTrack - every rupee, accounted for.",
    ...(origin ? ["", `Sign in: ${origin}/login`] : []),
  ].join("\n");
};

const buildHtml = ({ name, resetUrl, expiresInMinutes }) => {
  const firstName = escapeHtml(firstNameOf(name));
  const safeUrl = escapeHtml(resetUrl);
  const origin = originOf(resetUrl);
  const loginUrl = origin ? `${origin}/login` : "";

  const font =
    "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light only" />
    <title>Reset your FinTrack password</title>
    <style>
      @media only screen and (max-width: 600px) {
        .ft-shell { padding: 16px 10px !important; }
        .ft-pad { padding-left: 22px !important; padding-right: 22px !important; }
        .ft-title { font-size: 25px !important; line-height: 32px !important; }
        .ft-url { font-size: 11px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5fa;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">
      Choose a new password for your FinTrack account. This link expires in ${expiresInMinutes} minutes.
    </div>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f5fa" style="background-color:#f4f5fa;">
      <tr>
        <td class="ft-shell" align="center" style="padding:34px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e5e7f0;border-radius:14px;overflow:hidden;">

            <tr>
              <td height="4" bgcolor="#6366f1" style="height:4px;line-height:4px;font-size:0;background-color:#6366f1;">&nbsp;</td>
            </tr>

            <tr>
              <td class="ft-pad" style="padding:24px 32px;border-bottom:1px solid #eceef5;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td width="42" valign="middle">
                      <img src="cid:fintrack-mark.png" width="38" height="38" alt="FinTrack" style="display:block;width:38px;height:38px;border:0;outline:none;text-decoration:none;" />
                    </td>
                    <td valign="middle" style="padding-left:11px;">
                      <span style="font-family:${font};font-size:19px;line-height:24px;font-weight:700;color:#0f172a;letter-spacing:-0.02em;">FinTrack</span>
                    </td>
                    <td align="right" valign="middle">
                      <span style="font-family:${font};font-size:10px;line-height:16px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#6366f1;">Account&nbsp;security</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td class="ft-pad" style="padding:34px 32px 0;">
                <p style="margin:0 0 12px;font-family:${font};font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#4f46e5;">
                  Password reset
                </p>
                <h1 class="ft-title" style="margin:0;font-family:${font};font-size:30px;line-height:38px;font-weight:700;letter-spacing:-0.03em;color:#0f172a;">
                  Choose a new password, ${firstName}.
                </h1>
                <p style="margin:16px 0 0;font-family:${font};font-size:15px;line-height:24px;color:#475569;">
                  We received a request to reset the password for the FinTrack account linked to
                  this email address. The button below takes you straight to a new password.
                </p>
              </td>
            </tr>

            <tr>
              <td class="ft-pad" style="padding:26px 32px 0;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="center" bgcolor="#4f46e5" style="border-radius:8px;background-color:#4f46e5;">
                      <a href="${safeUrl}" style="display:inline-block;padding:13px 26px;font-family:${font};font-size:14px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
                        Choose a new password
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td class="ft-pad" style="padding:20px 32px 0;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border:1px solid #e5e7f0;border-radius:10px;background-color:#fbfbfe;">
                  <tr>
                    <td width="34" valign="middle" style="padding:12px 0 12px 14px;">
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td width="8" height="8" bgcolor="#6366f1" style="width:8px;height:8px;border-radius:4px;font-size:0;line-height:0;background-color:#6366f1;">&nbsp;</td>
                        </tr>
                      </table>
                    </td>
                    <td valign="middle" style="padding:12px 14px 12px 0;font-family:${font};font-size:13px;line-height:20px;color:#475569;">
                      Expires in <strong style="color:#1e293b;font-weight:600;">${expiresInMinutes} minutes</strong>
                      &nbsp;&middot;&nbsp; can be used once
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td class="ft-pad" style="padding:22px 32px 0;">
                <p style="margin:0 0 6px;font-family:${font};font-size:12px;line-height:18px;color:#94a3b8;">
                  Button not working? Paste this link into your browser:
                </p>
                <p class="ft-url" style="margin:0;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:12px;line-height:19px;color:#4f46e5;word-break:break-all;">
                  <a href="${safeUrl}" style="color:#4f46e5;text-decoration:underline;word-break:break-all;">${safeUrl}</a>
                </p>
              </td>
            </tr>

            <tr>
              <td class="ft-pad" style="padding:24px 32px 30px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-left:3px solid #6366f1;background-color:#f8fafc;">
                  <tr>
                    <td style="padding:14px 16px;">
                      <p style="margin:0;font-family:${font};font-size:13px;line-height:21px;color:#475569;">
                        <strong style="color:#1e293b;font-weight:600;">Didn&rsquo;t ask for this?</strong>
                        You can ignore this email and your password will stay the same. The link only
                        works from this inbox, and requesting a new one replaces it.
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td class="ft-pad" bgcolor="#f8fafc" style="padding:20px 32px;border-top:1px solid #eceef5;background-color:#f8fafc;">
                <p style="margin:0;font-family:${font};font-size:12px;line-height:19px;color:#64748b;">
                  You are receiving this because a password reset was requested for your FinTrack account.
                </p>
                ${
                  loginUrl
                    ? `<p style="margin:8px 0 0;font-family:${font};font-size:12px;line-height:19px;color:#64748b;">
                  <a href="${escapeHtml(loginUrl)}" style="color:#4f46e5;text-decoration:underline;">Sign in instead</a>
                </p>`
                    : ""
                }
                <p style="margin:14px 0 0;font-family:${font};font-size:11px;line-height:17px;color:#94a3b8;">
                  FinTrack &middot; Every rupee, accounted for.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};

const buildPasswordResetEmail = ({ name, resetUrl, expiresInMinutes = 30 }) => ({
  subject: "Reset your FinTrack password",
  html: buildHtml({ name, resetUrl, expiresInMinutes }),
  text: buildText({ name, resetUrl, expiresInMinutes }),
});

module.exports = {
  buildPasswordResetEmail,
  firstNameOf,
};
