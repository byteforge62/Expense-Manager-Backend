const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");
const logger = require("../logger");
const { buildWelcomeEmail } = require("./templates/welcome.template");

const WELCOME_LOGO_PATH = path.join(
  __dirname,
  "../../assets/email/fintrack-mark.png",
);
// Brevo inlines an image when the cid matches the attachment's file name.
const WELCOME_LOGO_NAME = "fintrack-mark.png";

const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";
const EMAIL_TIMEOUT_MS = Number(process.env.EMAIL_TIMEOUT_MS) || 10_000;

// HTTPS API when BREVO_API_KEY is set (port 443 is never blocked), SMTP otherwise.
let transporter = null;

const getSmtpPassword = () =>
  process.env.BREVO_SMTP_KEY?.trim() || process.env.BREVO_PASS?.trim();

const getBrevoApiKey = () => process.env.BREVO_API_KEY?.trim();

// Sender: MAIL_FROM ("Name <addr>" or bare), else BREVO_USER / BREVO_SENDER_EMAIL.
const getSender = () => {
  const configured = process.env.MAIL_FROM?.trim();

  if (configured) {
    const match = configured.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);

    if (match) {
      return {
        name: match[1].trim() || "FinTrack",
        email: match[2].trim(),
      };
    }

    return { name: "FinTrack", email: configured };
  }

  return {
    name: "FinTrack",
    email:
      process.env.BREVO_USER?.trim() ||
      process.env.BREVO_SENDER_EMAIL?.trim() ||
      "",
  };
};

const getTransportMode = () => {
  if (getBrevoApiKey()) {
    return "api";
  }

  if (process.env.BREVO_USER?.trim() && getSmtpPassword()) {
    return "smtp";
  }

  return null;
};

const isEmailConfigured = () =>
  Boolean(getSender().email && getTransportMode());

// Transport name only, safe to expose on /ready.
const getStatus = () => {
  const transport = getTransportMode();
  const sender = getSender();

  return {
    configured: Boolean(transport && sender.email),
    transport: !transport ? "disabled" : sender.email ? transport : "misconfigured",
  };
};

const notConfiguredError = () => {
  const error = new Error("Email delivery is not configured");
  error.statusCode = 503;
  error.code = "EMAIL_NOT_CONFIGURED";
  return error;
};

const getTransporter = () => {
  if (!isEmailConfigured()) {
    throw notConfiguredError();
  }

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST?.trim() || "smtp-relay.brevo.com",
      port: Number(process.env.SMTP_PORT) || 587,
      secure: false,
      auth: {
        user: process.env.BREVO_USER,
        pass: getSmtpPassword(),
      },
      // Without these, a blocked SMTP port hangs for ~2 minutes and the host
      // gateway eventually answers 503/504 instead of the API.
      connectionTimeout: EMAIL_TIMEOUT_MS,
      greetingTimeout: EMAIL_TIMEOUT_MS,
      socketTimeout: EMAIL_TIMEOUT_MS,
    });
  }

  return transporter;
};

// Sends through Brevo's HTTPS API and turns a rejection into a diagnosable error.
const sendViaApi = async ({
  to,
  toName,
  subject,
  text,
  html,
  attachments = [],
}) => {
  const sender = getSender();
  const body = {
    sender,
    to: [toName ? { email: to, name: toName } : { email: to }],
    subject,
    htmlContent: html,
    textContent: text,
  };

  if (attachments.length > 0) {
    body.attachment = attachments.map((attachment) => ({
      name: attachment.name,
      content: fs.readFileSync(attachment.path).toString("base64"),
    }));
  }

  let response;

  try {
    response = await fetch(BREVO_API_URL, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "api-key": getBrevoApiKey(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });
  } catch (cause) {
    // Timeout or DNS/TLS failure; keep the provider detail out of the log line.
    const error = new Error("The email provider could not be reached");
    error.statusCode = 502;
    error.code =
      cause?.name === "TimeoutError" ? "EMAIL_TIMEOUT" : "EMAIL_UNREACHABLE";
    error.cause = cause;
    throw error;
  }

  if (!response.ok) {
    const providerCode = await response
      .json()
      .then((payload) => payload?.code ?? null)
      .catch(() => null);

    const error = new Error(
      `The email provider rejected the message (${response.status})`,
    );
    error.statusCode = 502;
    error.code = `BREVO_API_${response.status}`;
    error.providerCode = providerCode;
    throw error;
  }
};

// Hard cap on one delivery, whichever transport is active.
const withDeadline = (operation, timeoutMs) => {
  let timer;

  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("The email provider did not respond in time");
      error.statusCode = 502;
      error.code = "EMAIL_TIMEOUT";
      reject(error);
    }, timeoutMs);

    timer.unref?.();
  });

  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
};

const deliver = async ({
  to,
  toName,
  subject,
  text,
  html,
  attachments = [],
}) => {
  const mode = getTransportMode();

  if (!mode) {
    throw notConfiguredError();
  }

  const send =
    mode === "api"
      ? sendViaApi({ to, toName, subject, text, html, attachments })
      : getTransporter().sendMail({
          from: `"${getSender().name}" <${getSender().email}>`,
          to,
          subject,
          text,
          html,
          attachments: attachments.map((attachment) => ({
            filename: attachment.name,
            path: attachment.path,
            cid: attachment.name,
          })),
        });

  await withDeadline(send, EMAIL_TIMEOUT_MS);
};

const buildText = ({ name, resetUrl, expiresInMinutes }) =>
  [
    `Hi ${name || "there"},`,
    "",
    "We received a request to reset the password for your Fintrack account.",
    `Open this link to choose a new password (valid for ${expiresInMinutes} minutes):`,
    "",
    resetUrl,
    "",
    "If you did not ask for this, you can ignore this email: your password will not change.",
  ].join("\n");

const buildHtml = ({ name, resetUrl, expiresInMinutes }) => `
  <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;color:#1f2937">
    <h2 style="margin:0 0 12px">Reset your Fintrack password</h2>
    <p>Hi ${name || "there"},</p>
    <p>We received a request to reset the password for your Fintrack account.</p>
    <p>
      <a href="${resetUrl}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#1976d2;color:#fff;text-decoration:none;font-weight:600">
        Choose a new password
      </a>
    </p>
    <p style="font-size:13px;color:#6b7280">
      This link is valid for ${expiresInMinutes} minutes and can be used once.
      If you did not ask for this, you can ignore this email.
    </p>
  </div>
`;

const sendPasswordResetEmail = async ({
  to,
  name,
  resetUrl,
  expiresInMinutes = 30,
}) => {
  await deliver({
    to,
    toName: name,
    subject: "Reset your Fintrack password",
    text: buildText({ name, resetUrl, expiresInMinutes }),
    html: buildHtml({ name, resetUrl, expiresInMinutes }),
  });

  logger.info("email.password_reset_sent");
};

// Welcome note; signup still succeeds when email is down.
const sendWelcomeEmail = async ({ to, name, appUrl }) => {
  const { subject, html, text } = buildWelcomeEmail({ name, appUrl });

  await deliver({
    to,
    toName: name,
    subject,
    text,
    html,
    attachments: [{ name: WELCOME_LOGO_NAME, path: WELCOME_LOGO_PATH }],
  });

  logger.info("email.welcome_sent");
};

module.exports = {
  isEmailConfigured,
  getStatus,
  sendPasswordResetEmail,
  sendWelcomeEmail,
};
