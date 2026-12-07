/* US13: e-mail sending behind one small interface: send({ to, subject, text, html }) → { status: "sent" | "logged" }.
   Configured only through environment variables, so the university mail service (or any SMTP relay) is a deployment setting:
     SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ("true" for implicit TLS; default true on port 465), SMTP_USER, SMTP_PASS, MAIL_FROM.
   Without SMTP_HOST nothing is sent: each message is written to the server console instead, so the app never crashes
   for lack of a mail server (local development, demos, tests). */
"use strict";

const DEFAULT_FROM = "Campus Facility Allocation <no-reply@campus.example>";

function createMailer(env, log) {
  env = env || process.env;
  log = log || console;
  const from = env.MAIL_FROM || DEFAULT_FROM;
  if (!env.SMTP_HOST) {
    /* node --test sets NODE_TEST_CONTEXT: stay quiet there, the tests inspect notifications through their own mailer. */
    const quiet = !!env.NODE_TEST_CONTEXT;
    return {
      mode: "console", from,
      async send(m) {
        if (!quiet) log.log(`[mail] SMTP_HOST is not set, so this e-mail was not sent, only logged.\n  From: ${from}\n  To: ${m.to}\n  Subject: ${m.subject}\n  ${String(m.text).replace(/\n/g, "\n  ")}`);
        return { status: "logged" };
      }
    };
  }
  const port = Number(env.SMTP_PORT) || 587;
  const secure = env.SMTP_SECURE ? String(env.SMTP_SECURE).toLowerCase() === "true" : port === 465;
  let transport = null;
  return {
    mode: "smtp", from,
    async send(m) {
      if (!transport) {
        transport = require("nodemailer").createTransport({ host: env.SMTP_HOST, port, secure,
          auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS || "" } : undefined,
          connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000 }); // a slow mail server must not hang the request
      }
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text, html: m.html });
      return { status: "sent" };
    }
  };
}

module.exports = { createMailer, DEFAULT_FROM };
