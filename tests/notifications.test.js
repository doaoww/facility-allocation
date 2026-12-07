/* US13 — Notifications & Reminders. The four QA scenarios, every notification type, each preference combination,
   read / unread state, the reminder job (never twice, only confirmed bookings) and the e-mail abstraction.
   E-mails go to a recording mailer, so the tests can see exactly what would have been sent. PGlite in memory. */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt, seedNotifications } = require("../server/seed");
const { createService } = require("../server/service");
const { createMailer } = require("../server/mailer");
const { TYPES } = require("../server/notifications");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
const HOUR = 3600e3;
let db, api, clock, mail;
const at = (days, hh, mm) => weekdayAt(clock, days, hh, mm).toISOString();
const login = async u => (await api.login(u, PW)).token;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
const inbox = async t => (await api.notifications(t)).items;
const mailsTo = who => mail.sent.filter(m => m.to === `${who}@campus.example`);
/* a booking request by `user` for room `code`; returns the booking */
const book = async (t, code, start, end, purpose, attendees) => api.createBooking(t, { facilityId: await idOf(code), start, end, purpose: purpose || "Seminar", attendees: attendees || 10 });
/* every notification must carry the booking ID, room, date/time, purpose and status */
function assertDetails(n, b, status) {
  assert.equal(n.bookingId, b.id);
  assert.deepEqual({ bookingId: n.data.bookingId, room: n.data.room, start: n.data.start, end: n.data.end, purpose: n.data.purpose, status: n.data.status },
    { bookingId: b.id, room: b.facilityName, start: b.start, end: b.end, purpose: b.purpose, status });
  for (const part of [b.id, b.facilityName, b.purpose, `Status: ${status}`, "Date and time: "]) assert.ok(n.message.includes(part), `message mentions ${part}`);
}

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => {
  clock = START;
  mail = { sent: [], async send(m) { mail.sent.push(m); return { status: "sent" }; } };
  api = createService({ db, now: () => clock, mailer: mail, timeZone: "UTC" });
  await reset(db, clock);
});

describe("US13 — QA scenarios", () => {
  test("Scenario 1: e-mail enabled, a Facility Manager approves → an e-mail is sent AND an in-app notification appears, both with the booking details", async () => {
    const student = await login("student2"), mgr = await login("manager");
    const b = await book(student, "D101", at(2, 9), at(2, 10), "Study group", 6);
    assert.deepEqual(await api.notificationPrefs(student), { email: true, inApp: true, reminders: true, address: "student2@campus.example" });
    mail.sent.length = 0;
    await api.decideBooking(mgr, b.id, "Approved");

    const [m] = mailsTo("student2");
    assert.equal(mail.sent.length, 1, "exactly one e-mail, to the requester");
    assert.equal(m.subject, `Booking approved: ${b.id} · ${b.facilityName}`);
    for (const part of [b.id, b.facilityName, "Study group", "Status: Approved", "Date and time: ", "approved by Timur I."]) assert.ok(m.text.includes(part), `e-mail mentions ${part}`);
    assert.ok(m.html.includes(b.id) && m.html.includes("Study group"));

    const list = await inbox(student);
    assert.equal(list[0].type, "Approved");
    assert.equal(list[0].read, false);
    assert.equal(list[0].email, "sent");
    assertDetails(list[0], b, "Approved");
    assert.equal((await api.me(student)).unread, 2, "Submitted + Approved are unread; the bell shows the count");
    assert.equal((await inbox(mgr)).length, 0, "the approver gets nothing for someone else's booking");
  });

  test("Scenario 2: a confirmed booking starts in 24 h, reminders enabled → the job delivers a reminder with room, time and purpose", async () => {
    const faculty = await login("faculty"), mgr = await login("manager");
    const b = await book(faculty, "D102", at(1, 9), at(1, 11), "Database lecture", 25); // tomorrow 09:00 = exactly 24 h ahead
    await api.decideBooking(mgr, b.id, "Approved");
    mail.sent.length = 0;

    const run = await api.sendReminders();
    assert.deepEqual({ due: run.due, notified: run.notified, bookings: run.bookings }, { due: 1, notified: 1, bookings: [b.id] });
    assert.equal(run.emails.sent, 1);
    const [m] = mailsTo("faculty");
    assert.ok(m.subject.startsWith("Reminder: upcoming booking"));
    for (const part of [b.id, "D102", "Database lecture", "06 Oct 2026".replace(/^0/, ""), "Status: Approved"]) assert.ok(m.text.includes(part), `reminder e-mail mentions ${part}`);
    const n = (await inbox(faculty))[0];
    assert.equal(n.type, "Reminder");
    assertDetails(n, b, "Approved");

    // never the same reminder twice, however often the job runs
    assert.equal((await api.sendReminders()).due, 0);
    clock += 2 * HOUR;
    assert.equal((await api.sendReminders()).due, 0);
    assert.equal(mailsTo("faculty").length, 1);
    assert.equal((await rows("SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'Reminder'", [b.id]))[0].n, 1);
  });

  test("Scenario 3: the user turned e-mail off → a status change creates ONLY an in-app notification, no e-mail", async () => {
    const student = await login("student2"), mgr = await login("manager");
    assert.deepEqual(await api.setNotificationPrefs(student, { email: false }), { email: false, inApp: true, reminders: true, address: "student2@campus.example" });
    const b = await book(student, "D101", at(2, 9), at(2, 10), "Study group", 6);
    await api.decideBooking(mgr, b.id, "Approved");
    assert.equal(mail.sent.length, 0, "no e-mail at all, for the submission or the approval");
    const list = await inbox(student);
    assert.deepEqual(list.map(n => n.type), ["Approved", "Submitted"]);
    assert.ok(list.every(n => n.email === "off"));
    assertDetails(list[0], b, "Approved");
  });

  test("Scenario 4: a cancelled booking does NOT get a reminder (nor does a pending or a rejected one)", async () => {
    const faculty = await login("faculty"), mgr = await login("manager");
    const confirmed = await book(faculty, "D101", at(0, 10), at(0, 11), "Confirmed");
    const cancelled = await book(faculty, "D102", at(0, 11), at(0, 12), "Cancelled later");
    const pending = await book(faculty, "D103", at(0, 13), at(0, 14), "Still pending");
    const rejected = await book(faculty, "E101", at(0, 15), at(0, 16), "Rejected");
    await api.decideBooking(mgr, confirmed.id, "Approved");
    await api.decideBooking(mgr, cancelled.id, "Approved");
    await api.decideBooking(mgr, rejected.id, "Rejected", "Room needed for an exam");
    // it starts in two hours: by then only staff can cancel a confirmed booking (US17: 24-hour limit for the requester)
    await api.cancelBooking(mgr, cancelled.id, "Room closed at short notice");
    mail.sent.length = 0;

    const run = await api.sendReminders();
    assert.deepEqual(run.bookings, [confirmed.id], "only the confirmed booking is reminded");
    const reminded = (await rows("SELECT booking_id FROM notifications WHERE type = 'Reminder'")).map(r => r.booking_id);
    assert.deepEqual(reminded, [confirmed.id]);
    assert.equal(mail.sent.length, 1);
    for (const b of [cancelled, pending, rejected]) assert.ok(!mail.sent.some(m => m.text.includes(b.id)), `${b.purpose}: no reminder e-mail`);
    assert.equal((await rows("SELECT reminder_sent_at FROM bookings WHERE id = $1", [cancelled.id]))[0].reminder_sent_at, null);
  });
});

describe("US13 — notification types", () => {
  test("Submitted, Rejected, Changes Requested, Modified and Cancelled each notify the requester with the booking details", async () => {
    const student = await login("student2"), mgr = await login("manager");
    const a = await book(student, "D101", at(2, 9), at(2, 10), "Study group", 6);
    let n = (await inbox(student))[0];
    assert.equal(n.type, "Submitted"); assertDetails(n, a, "Pending");
    assert.equal(mailsTo("student2")[0].subject, `Booking request submitted: ${a.id} · ${a.facilityName}`);

    await api.decideBooking(mgr, a.id, "Changes Requested", "Please pick a smaller room");
    n = (await inbox(student))[0];
    assert.equal(n.type, "Changes Requested"); assertDetails(n, a, "Changes Requested");
    assert.equal(n.data.note, "Please pick a smaller room");
    assert.ok(n.message.includes("Note: Please pick a smaller room"));

    const changed = await api.resubmitBooking(student, a.id, { facilityId: await idOf("H01"), start: at(2, 9), end: at(2, 10), purpose: "Study group", attendees: 6 });
    n = (await inbox(student))[0];
    assert.equal(n.type, "Modified"); assertDetails(n, changed, "Pending");

    await api.decideBooking(mgr, a.id, "Rejected", "Room is reserved for exams");
    n = (await inbox(student))[0];
    assert.equal(n.type, "Rejected"); assertDetails(n, changed, "Rejected");
    assert.ok(n.message.includes("Reason: Room is reserved for exams"));
    assert.ok(mailsTo("student2").at(-1).text.includes("Reason: Room is reserved for exams"));

    const c = await book(student, "D102", at(3, 9), at(3, 10), "Project meeting", 4);
    await api.cancelBooking(student, c.id);
    n = (await inbox(student))[0];
    assert.equal(n.type, "Cancelled"); assertDetails(n, c, "Cancelled");

    assert.deepEqual((await rows("SELECT type FROM notifications WHERE user_id = 'student2' ORDER BY id")).map(r => r.type),
      ["Submitted", "Changes Requested", "Modified", "Rejected", "Submitted", "Cancelled"]);
    assert.equal(mailsTo("student2").length, 6, "one e-mail per event");
    assert.deepEqual(TYPES, ["Submitted", "Approved", "Rejected", "Changes Requested", "Modified", "Reminder", "Cancelled"]);
  });

  test("a booking cancelled by staff (room deleted or taken out of service) notifies its requester", async () => {
    const student = await login("student2"), admin = await login("admin");
    const b = await book(student, "H02", at(2, 9), at(2, 10), "Study group", 6);
    const b2 = await book(student, "H03", at(3, 9), at(3, 10), "Reading group", 6);
    mail.sent.length = 0;
    await api.deleteFacility(admin, await idOf("H02"), { force: true });
    const h03 = (await api.listFacilities(admin)).find(f => f.name === "H03");
    await api.saveFacility(admin, { ...h03, equipment: h03.equipmentIds, status: "Under Maintenance", force: true });
    const [n2, n1] = await inbox(student);
    assert.equal(n1.type, "Cancelled"); assertDetails(n1, b, "Cancelled");
    assert.ok(n1.message.includes("removed from the catalogue") && n1.message.includes("Saule A."));
    assert.equal(n2.type, "Cancelled"); assertDetails(n2, b2, "Cancelled");
    assert.equal(mailsTo("student2").length, 2);
  });

  test("a booking moved by an accepted optimization suggestion notifies its requester as Modified", async () => {
    const mgr = await login("manager"), student = await login("student2");
    const small = await book(student, "D113", at(2, 9), at(2, 10), "Study group", 5); // 5 people in a 120-seat lecture hall
    const run = await api.optimize(mgr, { horizon: "week", seed: 1 });
    const x = run.suggestions.find(s => s.bookingId === small.id);
    assert.ok(x, "the optimizer suggests a smaller room for the booking");
    mail.sent.length = 0;
    const res = await api.applyOptimization(mgr, run.id, { ids: [x.id] });
    assert.equal(res.applied.length, 1);
    const [n] = await rows("SELECT * FROM notifications WHERE booking_id = $1 AND type = 'Modified'", [x.bookingId]);
    assert.ok(n, "a Modified notification is stored");
    assert.ok(n.message.includes(x.to.name) && n.message.includes(x.bookingId) && n.message.includes("moved"));
    assert.equal(mail.sent.length, 1);
    assert.ok(mail.sent[0].text.includes(x.to.name));
  });
});

describe("US13 — preferences and read state", () => {
  test("e-mail and in-app are switched independently: in-app off → e-mail only; both off → nothing", async () => {
    const student = await login("student2"), mgr = await login("manager");
    await api.setNotificationPrefs(student, { inApp: false });
    const b = await book(student, "D101", at(2, 9), at(2, 10), "Study group", 6);
    assert.equal(mailsTo("student2").length, 1, "the e-mail still goes out");
    assert.equal((await inbox(student)).length, 0, "but nothing shows in the app");
    assert.equal((await api.me(student)).unread, 0);

    assert.deepEqual(await api.setNotificationPrefs(student, { email: false }), { email: false, inApp: false, reminders: true, address: "student2@campus.example" });
    await api.decideBooking(mgr, b.id, "Approved");
    assert.equal(mailsTo("student2").length, 1, "no further e-mail");
    assert.equal((await rows("SELECT count(*)::int AS n FROM notifications WHERE user_id = 'student2' AND type = 'Approved'"))[0].n, 0);

    await api.setNotificationPrefs(student, { email: true, inApp: true });
    await api.cancelBooking(student, b.id);
    assert.equal(mailsTo("student2").length, 2);
    assert.deepEqual((await inbox(student)).map(n => n.type), ["Cancelled"]);
    await rejects(api.setNotificationPrefs(student, { email: "no" }), "VALIDATION");
  });

  test("reminders can be switched off; the booking is still not reminded later", async () => {
    const faculty = await login("faculty"), mgr = await login("manager");
    const b = await book(faculty, "D102", at(0, 14), at(0, 15), "Tutorial");
    await api.decideBooking(mgr, b.id, "Approved");
    await api.setNotificationPrefs(faculty, { reminders: false });
    mail.sent.length = 0;
    const run = await api.sendReminders();
    assert.deepEqual({ due: run.due, notified: run.notified }, { due: 1, notified: 0 });
    assert.equal(mail.sent.length, 0);
    await api.setNotificationPrefs(faculty, { reminders: true });
    assert.equal((await api.sendReminders()).due, 0);
  });

  test("a reminder is sent only once the booking is within 24 hours", async () => {
    const faculty = await login("faculty"), mgr = await login("manager");
    const b = await book(faculty, "D102", at(2, 9), at(2, 10), "Tutorial"); // 48 h ahead
    await api.decideBooking(mgr, b.id, "Approved");
    assert.ok(!(await api.sendReminders()).bookings.includes(b.id), "too early");
    clock += 24 * HOUR;
    assert.ok((await api.sendReminders()).bookings.includes(b.id), "24 h before the start");
    clock += 30 * HOUR; // the booking is over
    assert.equal((await api.sendReminders()).bookings.includes(b.id), false);
  });

  test("in-app notifications have a read / unread state: mark one as read, mark all as read; only the owner can", async () => {
    const student = await login("student2"), other = await login("student"), mgr = await login("manager");
    const b = await book(student, "D101", at(2, 9), at(2, 10), "Study group", 6);
    await api.decideBooking(mgr, b.id, "Approved");
    const c = await book(student, "D102", at(3, 9), at(3, 10), "Project meeting", 4);
    let r = await api.notifications(student);
    assert.equal(r.unread, 3);
    assert.ok(r.items.every(n => n.read === false));
    assert.deepEqual(r.items.map(n => n.id), [...r.items.map(n => n.id)].sort((x, y) => y - x), "newest first");

    await rejects(api.markNotificationRead(other, r.items[0].id), "NOT_FOUND");
    assert.equal((await api.notifications(other)).items.some(n => n.bookingId === b.id || n.bookingId === c.id), false, "nobody sees someone else's notifications");

    const one = await api.markNotificationRead(student, r.items[0].id);
    assert.equal(one.notification.read, true);
    assert.equal(one.unread, 2);
    assert.equal((await api.me(student)).unread, 2);
    assert.deepEqual(await api.markAllNotificationsRead(student), { marked: 2, unread: 0 });
    r = await api.notifications(student);
    assert.ok(r.unread === 0 && r.items.every(n => n.read));
    assert.equal((await api.notifications(student, { limit: 1 })).items.length, 1);
    await rejects(api.notifications(null), "UNAUTH");
  });

  test("a mail-server failure never undoes the booking change; the notification records it", async () => {
    const student = await login("student2"), mgr = await login("manager");
    const b = await book(student, "D101", at(2, 9), at(2, 10), "Study group", 6);
    const errors = [], original = console.error;
    mail.send = async () => { throw new Error("connection refused"); };
    console.error = (...a) => errors.push(a.join(" "));
    try { assert.equal((await api.decideBooking(mgr, b.id, "Approved")).status, "Approved"); }
    finally { console.error = original; }
    assert.equal((await inbox(student))[0].email, "failed");
    assert.ok(errors.some(e => e.includes("connection refused")));
  });
});

describe("US13 — e-mail abstraction, cron endpoint and demo data", () => {
  test("without SMTP_HOST e-mails are logged to the console instead of being sent (and nothing crashes)", async () => {
    const lines = [], m = createMailer({ MAIL_FROM: "Rooms <rooms@uni.example>" }, { log: s => lines.push(s) });
    assert.equal(m.mode, "console");
    assert.deepEqual(await m.send({ to: "a@uni.example", subject: "Booking approved", text: "Hello\nRoom D101" }), { status: "logged" });
    assert.ok(lines[0].includes("To: a@uni.example") && lines[0].includes("Subject: Booking approved") && lines[0].includes("Room D101") && lines[0].includes("rooms@uni.example"));
    const smtp = createMailer({ SMTP_HOST: "smtp.uni.example", SMTP_USER: "u", SMTP_PASS: "p", MAIL_FROM: "rooms@uni.example" });
    assert.equal(smtp.mode, "smtp");
    assert.equal(smtp.from, "rooms@uni.example");

    // a service created without a mailer uses the console fallback: the status change still works
    const plain = createService({ db, now: () => clock });
    const t = (await plain.login("student2", PW)).token;
    const b = await plain.createBooking(t, { facilityId: await idOf("D101"), start: at(2, 9), end: at(2, 10), purpose: "Study group", attendees: 6 });
    assert.equal((await plain.notifications(t)).items[0].email, "logged");
    assert.equal(b.status, "Pending");
  });

  test("HTTP: the reminder cron route needs CRON_SECRET; notification routes need a session", async () => {
    const server = buildApp(api, { demo: false }).listen(0), saved = process.env.CRON_SECRET;
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const get = (path, auth) => fetch(base + path, { headers: auth ? { authorization: "Bearer " + auth } : {} });
      delete process.env.CRON_SECRET;
      assert.equal((await get("/api/cron/reminders")).status, 401, "no secret configured: the job cannot be triggered");
      assert.equal((await get("/api/cron/reminders", "")).status, 401);
      process.env.CRON_SECRET = "s3cret-for-cron";
      assert.equal((await get("/api/cron/reminders")).status, 401);
      assert.equal((await get("/api/cron/reminders", "wrong")).status, 401);
      const student = await login("student");
      assert.equal((await get("/api/cron/reminders", student)).status, 401, "a user session is not the cron secret");
      const ok = await get("/api/cron/reminders", "s3cret-for-cron");
      assert.equal(ok.status, 200);
      assert.deepEqual(Object.keys(await ok.json()).sort(), ["bookings", "due", "emails", "notified"]);

      assert.equal((await get("/api/notifications")).status, 401);
      const list = await (await get("/api/notifications", student)).json();
      assert.ok(Array.isArray(list.items) && list.unread === 0);
      const put = await fetch(base + "/api/notifications/preferences", { method: "PUT", headers: { "content-type": "application/json", authorization: "Bearer " + student }, body: JSON.stringify({ email: false }) });
      assert.equal((await put.json()).email, false);
      assert.equal((await (await get("/api/notifications/preferences", student)).json()).email, false);
      assert.equal((await fetch(base + "/api/notifications/read-all", { method: "POST", headers: { authorization: "Bearer " + student } })).status, 200);
      assert.equal((await fetch(base + "/api/demo/reminders", { method: "POST", headers: { authorization: "Bearer " + student } })).status, 404, "demo tools are off here");
    } finally { server.close(); if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved; }
  });

  test("demo data: seeded notifications exist for the demo users and are seeded only once", async () => {
    const made = await seedNotifications(db, clock);
    assert.ok(made > 0);
    assert.equal(await seedNotifications(db, clock), 0);
    const student = await login("student");
    const list = await inbox(student);
    assert.ok(list.length > 0 && list.every(n => n.data.bookingId && n.data.room && n.data.start && n.data.purpose && n.data.status));
    assert.equal((await rows("SELECT count(*)::int AS n FROM notifications WHERE user_id = 'timetable'"))[0].n, 0);
  });
});
