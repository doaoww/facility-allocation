/* HTTP API + static front end. Start with:  npm start   (reads .env for DATABASE_URL, PORT, DEMO_TOOLS) */
"use strict";
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const { connect, migrate } = require("./db");
const { seedIfEmpty, seedExtrasIfMissing } = require("./seed");
const { createService, ROLES, TYPES, STATUSES, HORIZONS, SESSION_MINUTES, MAX_FAILS, LOCK_SECONDS } = require("./service");
const { interpretRequest } = require("./aiAssistant");

const STATUS = { UNAUTH: 401, EXPIRED: 401, INVALID: 401, ACCESS_DENIED: 403, NOT_FOUND: 404, VALIDATION: 400, POLICY: 422, CAPACITY: 422,
  NO_MATCH: 422, CONFLICT: 409, HAS_BOOKINGS: 409, IN_USE: 409, RATE_LIMIT: 429, SSO_DOWN: 503, UNCONFIRMED: 403, NOT_CONFIGURED: 503,
  AI_UNAVAILABLE: 502, PROTECTED: 403, ALREADY_RATED: 409, FEED_UNAVAILABLE: 502 };

function buildApp(svc, opts) {
  const demo = !opts || opts.demo !== false;
  const app = express();
  app.disable("x-powered-by");
  /* US16: an uploaded timetable file is larger than any other request body */
  const json = express.json({ limit: "100kb" }), bigJson = express.json({ limit: "6mb" });
  app.use((req, res, next) => (req.path === "/api/timetable/import" ? bigJson : json)(req, res, next));
  const tok = req => (req.get("authorization") || "").replace(/^Bearer\s+/i, "") || null;
  const r = fn => async (req, res) => res.json(await fn(req, tok(req)));

  app.get("/api/meta", r(async () => ({ roles: ROLES, types: TYPES, statuses: STATUSES, horizons: HORIZONS, sessionMinutes: SESSION_MINUTES, maxFails: MAX_FAILS,
    lockSeconds: LOCK_SECONDS, policy: await svc.policy(), registration: svc.registrationEnabled(), demo: demo ? { accounts: await svc.demoAccounts(), password: require("./sso").DEMO_PASSWORD, ssoDown: svc.isSsoDown() } : null })));
  // US1
  app.post("/api/login", r(req => svc.login(req.body.username, req.body.password)));
  /* Registration (Supabase Auth). The confirmation link in the e-mail brings the user back to this site. */
  const origin = req => (process.env.APP_URL && process.env.VERCEL ? process.env.APP_URL : (req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim() + "://" + req.get("host")).replace(/\/+$/, "") + "/";
  app.post("/api/register", r(req => svc.register(req.body, origin(req))));
  app.post("/api/register/resend", r(req => svc.resendConfirmation((req.body || {}).email, origin(req))));
  app.post("/api/logout", r((req, t) => svc.logout(t)));
  app.get("/api/me", r((req, t) => svc.me(t)));
  app.get("/api/dashboard", r((req, t) => svc.dashboard(t)));
  // US2
  app.get("/api/users", r((req, t) => svc.listUsers(t)));
  app.put("/api/users/:username/role", r((req, t) => svc.setRole(t, req.params.username, req.body.role)));
  app.get("/api/logs", r((req, t) => svc.logs(t)));
  // US3
  app.get("/api/facilities", r((req, t) => svc.listFacilities(t)));
  app.post("/api/facilities", r((req, t) => svc.saveFacility(t, { ...req.body, id: null })));
  app.put("/api/facilities/:id", r((req, t) => svc.saveFacility(t, { ...req.body, id: req.params.id })));
  app.get("/api/facilities/:id/future-bookings", r((req, t) => svc.futureBookings(t, req.params.id)));
  app.delete("/api/facilities/:id", r((req, t) => svc.deleteFacility(t, req.params.id, { force: req.query.force === "1" })));
  // US14: equipment catalogue
  app.get("/api/equipment", r((req, t) => svc.listEquipment(t)));
  app.post("/api/equipment", r((req, t) => svc.saveEquipment(t, { name: (req.body || {}).name })));
  app.put("/api/equipment/:id", r((req, t) => svc.saveEquipment(t, { name: (req.body || {}).name, id: req.params.id })));
  app.delete("/api/equipment/:id", r((req, t) => svc.deleteEquipment(t, req.params.id, { force: req.query.force === "1" })));
  // US4
  app.get("/api/search", r((req, t) => svc.search(t, req.query)));
  app.get("/api/search/options", r((req, t) => svc.filterOptions(t)));
  app.get("/api/catalogue/:id", r((req, t) => svc.facility(t, req.params.id)));
  app.post("/api/assistant", r(async (req, t) => {
    await svc.me(t);
    return interpretRequest((req.body || {}).message, await svc.filterOptions(t), t, { timezone: (req.body || {}).timezone });
  }));
  // US5
  app.get("/api/bookings", r((req, t) => svc.listBookings(t, { all: req.query.all === "1" })));
  app.post("/api/bookings", r((req, t) => svc.createBooking(t, req.body)));
  // US17: change or cancel a booking (PUT also resubmits a request that was sent back, US8)
  app.put("/api/bookings/:id", r((req, t) => svc.modifyBooking(t, req.params.id, req.body)));
  app.post("/api/bookings/:id/cancel", r((req, t) => svc.cancelBooking(t, req.params.id, (req.body || {}).reason)));
  // US8
  app.get("/api/approvals", r((req, t) => svc.pendingBookings(t)));
  app.post("/api/bookings/:id/decision", r((req, t) => svc.decideBooking(t, req.params.id, req.body.decision, req.body.note)));
  // US9
  app.get("/api/forecast", r((req, t) => svc.forecast(t, req.query)));
  app.put("/api/enrollment/:term", r((req, t) => svc.setEnrollment(t, req.params.term, req.body.students)));
  // US10
  app.get("/api/occupancy", r((req, t) => svc.occupancy(t, req.query)));
  /* US19: a file download. CSV is sent as UTF-8 with a byte-order mark, so spreadsheets read it as UTF-8. */
  const BOM = String.fromCharCode(0xFEFF);
  const file = fn => async (req, res) => {
    const f = await fn(req, tok(req));
    res.set("content-disposition", `attachment; filename="${f.filename}"`).set("cache-control", "no-store").type(f.type).send(typeof f.body === "string" ? BOM + f.body : f.body);
  };
  app.get("/api/occupancy.csv", file((req, t) => svc.exportOccupancy(t, req.query, "csv")));
  // US6
  app.post("/api/recommendations", r((req, t) => svc.recommend(t, req.body)));
  // US11
  app.get("/api/optimization/runs", r((req, t) => svc.optimizationRuns(t)));
  app.post("/api/optimization/runs", r((req, t) => svc.optimize(t, req.body)));
  app.get("/api/optimization/runs/:id", r((req, t) => svc.optimizationRun(t, req.params.id)));
  app.post("/api/optimization/runs/:id/apply", r((req, t) => svc.applyOptimization(t, req.params.id, req.body)));
  app.post("/api/optimization/runs/:id/discard", r((req, t) => svc.discardOptimization(t, req.params.id)));
  // US13: notifications, preferences and the reminder job
  app.get("/api/notifications", r((req, t) => svc.notifications(t, req.query)));
  app.post("/api/notifications/read-all", r((req, t) => svc.markAllNotificationsRead(t)));
  app.post("/api/notifications/:id/read", r((req, t) => svc.markNotificationRead(t, req.params.id)));
  app.get("/api/notifications/preferences", r((req, t) => svc.notificationPrefs(t)));
  app.put("/api/notifications/preferences", r((req, t) => svc.setNotificationPrefs(t, req.body)));
  /* Called by Vercel Cron (vercel.json), which sends "Authorization: Bearer <CRON_SECRET>". Without a configured
     secret, or with a wrong one, the job does not run. */
  const cron = (what, job) => async (req, res) => {
    const secret = process.env.CRON_SECRET || "", given = (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const h = v => crypto.createHash("sha256").update(v).digest();
    if (!secret || !crypto.timingSafeEqual(h(given), h(secret))) return res.status(401).json({ code: "UNAUTH", message: `Not authorised to run the ${what} job.` });
    res.json(await job());
  };
  app.get("/api/cron/reminders", cron("reminder", () => svc.sendReminders()));
  // US16: timetable page, manual import, conflict report and the periodic import
  app.get("/api/timetable", r((req, t) => svc.timetable(t)));
  app.post("/api/timetable/import", r((req, t) => svc.importTimetable(t, req.body)));
  app.post("/api/timetable/conflicts/:id/resolve", r((req, t) => svc.resolveTimetableConflict(t, req.params.id)));
  app.get("/api/cron/timetable", cron("timetable import", () => svc.runTimetableJob()));
  // US18: feedback
  app.post("/api/feedback", r((req, t) => svc.submitFeedback(t, req.body)));
  app.get("/api/feedback", r((req, t) => svc.listFeedback(t, req.query)));
  // US15
  app.get("/api/analytics", r((req, t) => svc.analytics(t, req.query)));
  // US19: exports (PDF / CSV) of the personal schedule, the analytics dashboard and the occupancy analysis
  app.get("/api/export/schedule.:format", file((req, t) => svc.exportSchedule(t, req.query, req.params.format)));
  app.get("/api/export/analytics.:format", file((req, t) => svc.exportAnalytics(t, req.query, req.params.format)));
  app.get("/api/export/occupancy.:format", file((req, t) => svc.exportOccupancy(t, req.query, req.params.format)));
  // US12
  app.get("/api/calendar/my", r((req, t) => svc.myCalendar(t, req.query)));
  app.get("/api/calendar/room/:id", r((req, t) => svc.roomCalendar(t, req.params.id, req.query)));
  // demo tools
  if (demo) {
    app.post("/api/demo/reset", r(() => svc.reset()));
    app.post("/api/demo/sso", r(req => svc.setSsoDown(req.body.down)));
    app.post("/api/demo/idle", r((req, t) => svc.simulateIdle(t)));
    app.post("/api/demo/reminders", r(async (req, t) => { await svc.me(t); return svc.sendReminders(); }));
    app.post("/api/demo/timetable", r((req, t) => svc.importDemoTimetable(t)));
  }
  app.use("/api", (req, res) => res.status(404).json({ code: "NOT_FOUND", message: "Unknown API endpoint." }));

  // Front end: only these folders are public (never server/, data/, node_modules/ or .env).
  const root = path.join(__dirname, "..");
  app.use("/css", express.static(path.join(root, "css")));
  app.use("/js", express.static(path.join(root, "js")));
  app.get("/", (req, res) => res.sendFile(path.join(root, "index.html")));

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err && err.code && STATUS[err.code]) return res.status(STATUS[err.code]).json({ code: err.code, message: err.message, ...(err.extra || {}) });
    // Raised by the bookings_no_overlap trigger (schema.sql) if an overlap slipped past the checks in service.js.
    if (err && err.code === "23P01") return res.status(409).json({ code: "CONFLICT", message: "That room is already booked during that time." });
    if (err && err.type === "entity.parse.failed") return res.status(400).json({ code: "VALIDATION", message: "Malformed JSON." });
    console.error(err);
    res.status(500).json({ code: "SERVER", message: "Something went wrong on the server." });
  });
  return app;
}

async function main() {
  const envFile = path.join(__dirname, "..", ".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const db = await connect();
  await migrate(db);
  if (await seedIfEmpty(db, Date.now())) console.log("Empty database: demo data loaded.");
  const hist = await seedExtrasIfMissing(db, Date.now());
  if (hist) console.log(`Academic calendar, enrollment and ${hist} historical bookings loaded (for occupancy and forecasting).`);
  const demo = (process.env.DEMO_TOOLS || "on").toLowerCase() !== "off";
  const svc = createService({ db }), app = buildApp(svc, { demo });
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => console.log(`Campus Facility Allocation running at http://localhost:${port}\nDatabase: ${db.label}`));
  // Close the database cleanly on Ctrl+C and on `npm run dev` restarts (an embedded database killed mid-write can be damaged).
  /* US13: on Vercel a cron job calls /api/cron/reminders; a long-running local server checks every 5 minutes itself. */
  const remind = () => svc.sendReminders().then(r => { if (r.due) console.log(`Reminder job: ${r.notified} of ${r.due} due booking(s) notified.`); }).catch(e => console.error("Reminder job failed:", e.message));
  const reminderTimer = setInterval(remind, 5 * 60000);
  remind();
  /* US16: with a feed URL the timetable is imported at start-up and then every hour (on Vercel: the cron job in vercel.json). */
  const importTimetable = () => svc.runTimetableJob().then(r => { if (!r.skipped) console.log(`Timetable import #${r.id}: ${r.status} · ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged, ${r.conflicts} conflict(s), ${r.errors.length} error(s).`); }).catch(e => console.error("Timetable import failed:", e.message));
  const timetableTimer = setInterval(importTimetable, 60 * 60000);
  importTimetable();
  const stop = () => { clearInterval(reminderTimer); clearInterval(timetableTimer); server.close(); db.close().catch(() => {}).finally(() => process.exit(0)); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (require.main === module) main().catch(e => { console.error("Could not start:", e.message); process.exit(1); });

module.exports = { buildApp };
