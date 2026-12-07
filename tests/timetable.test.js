/* US16 — Integration with the University Timetable. The three QA scenarios (import creates protected Confirmed
   bookings that block rooms; an ordinary user cannot cancel one; a conflict with an ad-hoc booking is reported to the
   admins) and the rules: the import is idempotent, logged with counts and errors, reads JSON and CSV, runs from a feed
   URL on a schedule, and timetable classes are left alone by reminders and the optimizer. PGlite in memory. */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { parseFeed } = require("../server/timetable");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
let db, api, clock, mail;
const at = (days, hh, mm) => weekdayAt(clock, days, hh, mm).toISOString();
const login = async u => (await api.login(u, PW)).token;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
const service = o => createService({ db, now: () => clock, mailer: mail, timeZone: "UTC", timetableUrl: "", ...o });
/* one class session of the feed */
const entry = (id, room, start, end, extra) => ({ id, course: "CSS 216", title: "Mobile Programming", room, start, end, attendees: 20, instructor: "Dr. Bekov", ...extra });
const counts = r => ({ status: r.status, total: r.total, created: r.created, updated: r.updated, unchanged: r.unchanged, cancelled: r.cancelled, skipped: r.skipped, conflicts: r.conflicts, errors: r.errors.length });
const classes = () => rows("SELECT * FROM bookings WHERE source = 'timetable' ORDER BY start_ts, id");
const book = async (t, code, start, end, purpose, attendees) => api.createBooking(t, { facilityId: await idOf(code), start, end, purpose: purpose || "Seminar", attendees: attendees || 10 });

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => {
  clock = START;
  mail = { sent: [], async send(m) { mail.sent.push(m); return { status: "sent" }; } };
  api = service();
  await reset(db, clock);
});

describe("US16 — QA scenarios", () => {
  test("Scenario 1: the import completes → each class session is a Confirmed booking and its room is occupied for that time", async () => {
    const admin = await login("admin"), student = await login("student2");
    const feed = [entry("S1", "D102", at(1, 9), at(1, 11)), entry("S2", "E104", at(2, 15), at(2, 17), { title: "Mobile Programming (lab)" }), entry("S3", "D102", at(3, 9), at(3, 11))];
    const run = await api.importTimetable(admin, { entries: feed });
    assert.deepEqual(counts(run), { status: "Completed", total: 3, created: 3, updated: 0, unchanged: 0, cancelled: 0, skipped: 0, conflicts: 0, errors: 0 });

    const list = await classes();
    assert.equal(list.length, 3);
    assert.ok(list.every(b => b.status === "Approved" && b.username === "timetable" && b.id.startsWith("TT-2026-")), "Confirmed, owned by the timetable account");
    assert.deepEqual(list.map(b => b.timetable_key), ["S1", "S2", "S3"]);
    assert.equal(list[0].purpose, "CSS 216 · Mobile Programming (Dr. Bekov)");
    assert.equal(new Date(list[0].start_ts).toISOString(), at(1, 9));

    // the room is blocked everywhere a free room is looked for
    const d102 = await idOf("D102");
    assert.ok(!(await api.search(student, { start: at(1, 9), end: at(1, 10) })).results.some(f => f.id === d102), "not shown as free during the class");
    assert.ok((await api.search(student, { start: at(1, 12), end: at(1, 13) })).results.some(f => f.id === d102), "free again after the class");
    assert.ok(!(await api.recommend(student, { capacity: 20, start: at(1, 10), end: at(1, 11) })).results.some(f => f.id === d102), "never recommended during the class");
    const e = await rejects(api.createBooking(student, { facilityId: d102, start: at(1, 10), end: at(1, 11), purpose: "Study group", attendees: 5 }), "CONFLICT");
    assert.match(e.message, /already booked/);

    // it shows in the room calendar, with the course, for everyone
    const cal = await api.roomCalendar(student, d102, { from: at(1, 0), to: at(2, 0) });
    assert.equal(cal.events.length, 1);
    assert.deepEqual([cal.events[0].status, cal.events[0].protected, cal.events[0].title], ["Approved", true, "CSS 216 · Mobile Programming (Dr. Bekov)"]);

    // and the run is in the log
    const page = await api.timetable(admin);
    assert.equal(page.imports[0].id, run.id);
    assert.deepEqual([page.imports[0].by, page.imports[0].feed, page.upcoming, page.classes.length], ["Saule A.", "upload", 3, 3]);
    assert.ok(page.classes.every(b => b.protected && b.source === "timetable"));
  });

  test("Scenario 2: a Faculty user tries to cancel a timetable booking → rejected, with a message that it is protected by the official timetable", async () => {
    const admin = await login("admin"), faculty = await login("faculty"), student = await login("student"), mgr = await login("manager");
    await api.importTimetable(admin, { entries: [entry("S1", "D102", at(2, 9), at(2, 11))] });
    const [c] = await classes();
    for (const tok of [faculty, student]) {
      const e = await rejects(api.cancelBooking(tok, c.id), "PROTECTED");
      assert.match(e.message, /protected by the official university timetable/);
      await rejects(api.modifyBooking(tok, c.id, { facilityId: await idOf("D103"), start: at(2, 9), end: at(2, 11), purpose: "Mine now", attendees: 5 }), "PROTECTED");
    }
    assert.equal((await classes())[0].status, "Approved", "the class is untouched");

    // staff can cancel it (with a reason), and the next import does not bring it back or duplicate it
    await rejects(api.cancelBooking(mgr, c.id), "VALIDATION");
    await rejects(api.modifyBooking(mgr, c.id, { facilityId: await idOf("D103"), start: at(2, 9), end: at(2, 11), purpose: "x", attendees: 5 }), "PROTECTED");
    assert.equal((await api.cancelBooking(mgr, c.id, "Lecturer is ill")).status, "Cancelled");
    const again = await api.importTimetable(admin, { entries: [entry("S1", "D102", at(2, 9), at(2, 11))] });
    assert.deepEqual([again.created, again.updated, again.unchanged], [0, 0, 1]);
    assert.deepEqual((await classes()).map(b => b.status), ["Cancelled"]);
    assert.equal((await rows("SELECT count(*)::int AS n FROM notifications WHERE user_id = 'timetable'"))[0].n, 0, "the timetable account is never notified");
  });

  test("Scenario 3: the timetable claims a slot that an ad-hoc booking holds → logged on the admin conflict report; the timetable entry takes precedence", async () => {
    const student = await login("student2"), faculty = await login("faculty"), mgr = await login("manager"), admin = await login("admin");
    const confirmed = await book(student, "D103", at(2, 9), at(2, 10), "Study group", 6);
    await api.decideBooking(mgr, confirmed.id, "Approved");
    const pending = await book(faculty, "D103", at(2, 10), at(2, 11), "Office hours", 4);
    const untouched = await book(faculty, "D103", at(2, 12), at(2, 13), "Later meeting", 4);
    mail.sent.length = 0;

    const run = await api.importTimetable(admin, { entries: [entry("S1", "D103", at(2, 9), at(2, 11))] });
    assert.deepEqual(counts(run), { status: "Completed", total: 1, created: 1, updated: 0, unchanged: 0, cancelled: 0, skipped: 0, conflicts: 2, errors: 0 });
    const status = async id => (await rows("SELECT status FROM bookings WHERE id = $1", [id]))[0].status;
    assert.deepEqual([await status(confirmed.id), await status(pending.id), await status(untouched.id)], ["Cancelled", "Cancelled", "Pending"]);
    const [c] = await classes();
    assert.deepEqual([c.status, c.facility_name], ["Approved", "D103"], "the class holds the slot");

    // the admin conflict report
    const page = await api.timetable(admin);
    assert.equal(page.open, 2);
    const row = page.conflicts.find(x => x.bookingId === confirmed.id);
    assert.deepEqual({ status: row.status, room: row.room, classId: row.classId, bookingUser: row.bookingUser, bookingStatus: row.bookingStatus, importId: row.importId },
      { status: "Open", room: "D103", classId: c.id, bookingUser: "Nurlan O.", bookingStatus: "Approved", importId: run.id });
    assert.match(row.resolution, /took precedence/);
    assert.equal((await api.dashboard(admin)).timetableConflicts, 2, "shown on the staff dashboard");
    assert.equal((await api.dashboard(student)).timetableConflicts, null);
    assert.equal((await rows("SELECT count(*)::int AS n FROM audit_log WHERE action = 'Booking cancelled by timetable import'"))[0].n, 2);

    // the requesters are told why
    const n = (await api.notifications(student)).items[0];
    assert.equal(n.type, "Cancelled");
    assert.ok(n.message.includes("official university timetable") && n.message.includes(confirmed.id));
    assert.equal(mail.sent.filter(m => m.to === "student2@campus.example").length, 1);
    const mine = (await api.listBookings(student)).find(b => b.id === confirmed.id);
    assert.match(mine.note, /official timetable has a class/);

    // staff close a case; nobody else sees the report
    assert.equal((await api.resolveTimetableConflict(mgr, row.id)).status, "Resolved");
    assert.equal((await api.timetable(admin)).open, 1);
    await rejects(api.resolveTimetableConflict(mgr, row.id), "NOT_FOUND");
    for (const tok of [student, faculty]) {
      await rejects(api.timetable(tok), "ACCESS_DENIED");
      await rejects(api.importTimetable(tok, { entries: [] }), "ACCESS_DENIED");
      await rejects(api.resolveTimetableConflict(tok, row.id), "ACCESS_DENIED");
    }
  });
});

describe("US16 — rules", () => {
  test("the import is idempotent: running it again creates no duplicates; a moved class is updated, a cancelled one is cancelled", async () => {
    const admin = await login("admin"), student = await login("student2");
    const feed = [entry("S1", "D102", at(1, 9), at(1, 11)), entry("S2", "D102", at(2, 9), at(2, 11)), entry("S3", "D102", at(3, 9), at(3, 11))];
    await api.importTimetable(admin, { entries: feed });
    const first = await classes();
    for (let i = 0; i < 2; i++) {
      const again = await api.importTimetable(admin, { entries: feed });
      assert.deepEqual(counts(again), { status: "Completed", total: 3, created: 0, updated: 0, unchanged: 3, cancelled: 0, skipped: 0, conflicts: 0, errors: 0 });
    }
    assert.deepEqual((await classes()).map(b => b.id), first.map(b => b.id), "the same three bookings, no duplicates");
    assert.equal((await rows("SELECT count(*)::int AS n FROM bookings WHERE source = 'timetable'"))[0].n, 3);

    // the registrar moves S1 to the afternoon and cancels S3
    const changed = [entry("S1", "D102", at(1, 13), at(1, 15)), feed[1], entry("S3", "D102", at(3, 9), at(3, 11), { status: "cancelled" })];
    const run = await api.importTimetable(admin, { entries: changed });
    assert.deepEqual([run.created, run.updated, run.unchanged, run.cancelled], [0, 1, 1, 1]);
    const s1 = (await classes()).find(b => b.timetable_key === "S1");
    assert.equal(s1.id, first[0].id, "the same booking, moved");
    assert.equal(new Date(s1.start_ts).toISOString(), at(1, 13));
    assert.equal((await classes()).find(b => b.timetable_key === "S3").status, "Cancelled");
    await book(student, "D102", at(3, 9), at(3, 10), "Study group", 5); // the cancelled class no longer blocks the room
    await book(student, "D102", at(1, 9), at(1, 10), "Study group", 5); // nor does the old slot of the moved class

    // sessions without an id are recognised by course, room and start time
    const noId = [{ course: "MAT 101", room: "E101", start: at(1, 9), end: at(1, 10) }];
    assert.equal((await api.importTimetable(admin, { entries: noId })).created, 1);
    assert.deepEqual([(await api.importTimetable(admin, { entries: noId })).created, (await rows("SELECT attendees FROM bookings WHERE purpose = 'MAT 101'")).map(r => r.attendees)], [0, [30]]);
  });

  test("bad entries are reported in the run's errors and never stop the good ones; every run is logged with time, counts and errors", async () => {
    const admin = await login("admin");
    const feed = [
      entry("A", "D102", at(1, 9), at(1, 11)),
      entry("B", "Z999", at(1, 9), at(1, 11)),                                  // unknown room
      { id: "C", course: "X", room: "D103", start: "next week", end: at(1, 11) }, // not a date
      entry("D", "H01", at(1, 9), at(1, 11), { attendees: 500 }),               // more students than seats
      entry("A", "D104", at(1, 9), at(1, 11)),                                  // the same id twice
      entry("E", "D102", at(1, 10), at(1, 12)),                                 // two classes in one room at once
      entry("F", "I305", at(1, 9), at(1, 11), { attendees: 5 }),                // room under maintenance
      entry("G", "D103", new Date(clock - 2 * 86400e3).toISOString(), new Date(clock - 2 * 86400e3 + 3600e3).toISOString()), // already over
      entry("H", "D103", at(1, 11), at(1, 9))                                   // ends before it starts
    ];
    const run = await api.importTimetable(admin, { entries: feed });
    assert.deepEqual(counts(run), { status: "Completed with errors", total: 9, created: 1, updated: 0, unchanged: 0, cancelled: 0, skipped: 1, conflicts: 0, errors: 7 });
    const msg = id => run.errors.filter(e => e.entry === id).map(e => e.message).join(" | ");
    assert.match(msg("B"), /not in the facility catalogue/);
    assert.match(msg("C"), /date-times/);
    assert.match(msg("D"), /seats 20, but the class has 500/);
    assert.match(msg("A"), /more than once/);
    assert.match(msg("E"), /Clashes with another timetable class/);
    assert.match(msg("F"), /under maintenance/);
    assert.match(msg("H"), /end time must be after/);
    assert.deepEqual((await classes()).map(b => b.timetable_key), ["A"]);

    const [log] = await rows("SELECT * FROM timetable_imports ORDER BY id DESC LIMIT 1");
    assert.deepEqual([log.id, log.username, log.total, log.created, log.status], [run.id, "admin", 9, 1, "Completed with errors"]);
    assert.equal(new Date(log.ts).getTime(), clock, "timestamp of the run");
    assert.equal((await api.timetable(admin)).imports[0].errors.length, 7);
    assert.ok((await rows("SELECT detail FROM audit_log WHERE action = 'Timetable imported'"))[0].detail.includes("1 created"));
  });

  test("the feed can be a file: CSV and JSON text are both read; something that is not a feed fails cleanly and is logged", async () => {
    const admin = await login("admin");
    const csv = `id,course,title,room,start,end,attendees,instructor,status\r\nC1,MAT 101,"Calculus, part ""I""",E101,${at(1, 9)},${at(1, 11)},25,Dr. Sadykova,active\r\n\r\nC2,MAT 101,Tutorial,e102,${at(1, 9)},${at(1, 10)},,,\r\n`;
    const a = await api.importTimetable(admin, { text: csv });
    assert.deepEqual([a.total, a.created, a.errors.length], [2, 2, 0]);
    const list = await classes();
    assert.deepEqual(list.map(b => [b.timetable_key, b.facility_name, b.purpose, b.attendees]),
      [["C1", "E101", 'MAT 101 · Calculus, part "I" (Dr. Sadykova)', 25], ["C2", "E102", "MAT 101 · Tutorial", 30]]);
    const j = await api.importTimetable(admin, { text: JSON.stringify({ term: "Fall 2026", entries: [entry("J1", await idOf("D102"), at(2, 9), at(2, 11))] }) });
    assert.equal(j.created, 1, "the room may also be given by its facility id");

    for (const text of ["hello world", "{ broken json", "[1, 2"]) {
      const e = await rejects(api.importTimetable(admin, { text }), "VALIDATION");
      assert.equal(e.extra.run.status, "Failed");
    }
    assert.equal((await rejects(api.importTimetable(admin, { entries: "nope" }), "VALIDATION")).extra.run.status, "Failed");
    assert.deepEqual((await api.timetable(admin)).imports.slice(0, 4).map(i => i.status), ["Failed", "Failed", "Failed", "Failed"]);
    assert.equal((await classes()).length, 3, "a failed run writes no bookings");
    assert.equal(parseFeed([entry("x", "D101", at(1, 9), at(1, 10)), { id: "y" }]).errors.length, 1);
  });

  test("with a feed URL the import fetches it (with the token), also as the periodic job; no URL or an unreachable feed is handled", async () => {
    const admin = await login("admin"), calls = [];
    const ok = async (url, o) => { calls.push({ url, auth: o.headers.authorization }); return { ok: true, status: 200, text: async () => JSON.stringify([entry("U1", "D102", at(1, 9), at(1, 11))]) }; };
    const live = service({ timetableUrl: "https://registrar.example/timetable.json", timetableToken: "secret", fetch: ok });
    const run = await live.importTimetable(admin, {});
    assert.deepEqual([run.feed, run.created, calls[0].url, calls[0].auth], ["registrar.example", 1, "https://registrar.example/timetable.json", "Bearer secret"]);
    const job = await live.runTimetableJob();
    assert.deepEqual([job.by, job.created, job.unchanged, calls.length], ["system", 0, 1, 2], "the scheduled run finds the class again");
    assert.equal((await live.timetable(admin)).feed.host, "registrar.example");

    await rejects(api.importTimetable(admin, {}), "NOT_CONFIGURED");
    assert.equal((await api.runTimetableJob()).skipped, true);
    assert.equal((await api.timetable(admin)).feed.configured, false);

    const down = service({ timetableUrl: "https://registrar.example/timetable.json", fetch: async () => ({ ok: false, status: 503, text: async () => "" }) });
    const e = await rejects(down.importTimetable(admin, {}), "FEED_UNAVAILABLE");
    assert.match(e.message, /HTTP 503/);
    assert.equal((await down.runTimetableJob()).status, "Failed", "the job logs the failure instead of throwing");
    assert.equal((await classes()).length, 1);
  });

  test("timetable classes get no reminders and are never moved by the optimizer; the demo feed imports cleanly and idempotently", async () => {
    const admin = await login("admin"), mgr = await login("manager");
    await api.importTimetable(admin, { entries: [entry("S1", "D113", at(1, 9), at(1, 11), { attendees: 5 })] }); // tomorrow 09:00 = 24 h ahead; 5 people in a 120-seat hall
    const [c] = await classes();
    assert.deepEqual((await api.sendReminders()).bookings, []);
    const plan = await api.optimize(mgr, { horizon: "week", seed: 1 });
    assert.ok(!plan.suggestions.some(s => s.bookingId === c.id), "no suggestion to move the class");

    const first = await api.importDemoTimetable(admin);
    assert.deepEqual([first.feed, first.status, first.errors.length], ["demo feed", "Completed", 0]);
    assert.ok(first.created >= 20);
    const second = await api.importDemoTimetable(admin);
    assert.deepEqual([second.created, second.unchanged], [0, first.created]);
    await rejects(api.importDemoTimetable(await login("student")), "ACCESS_DENIED");
  });
});

describe("US16 — HTTP API", () => {
  let server, base;
  before(async () => { server = buildApp(createService({ db, now: () => clock, timetableUrl: "" })).listen(0); base = `http://127.0.0.1:${server.address().port}`; });
  after(() => server.close());
  const call = (method, p, token, body) => fetch(base + p, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });

  test("import and report need a staff session; cancelling a class as Faculty is 403; the cron endpoint needs the secret", async () => {
    const admin = await login("admin"), faculty = await login("faculty");
    assert.equal((await call("POST", "/api/timetable/import", faculty, { entries: [] })).status, 403);
    assert.equal((await call("GET", "/api/timetable", faculty)).status, 403);
    const r = await call("POST", "/api/timetable/import", admin, { entries: [entry("S1", "D102", at(2, 9), at(2, 11))] });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).created, 1);
    const [c] = await classes();
    const no = await call("POST", `/api/bookings/${c.id}/cancel`, faculty, {});
    assert.equal(no.status, 403);
    assert.equal((await no.json()).code, "PROTECTED");
    assert.equal((await call("POST", "/api/timetable/import", admin, { text: "not a feed" })).status, 400);

    const old = process.env.CRON_SECRET;
    try {
      delete process.env.CRON_SECRET;
      assert.equal((await call("GET", "/api/cron/timetable")).status, 401);
      process.env.CRON_SECRET = "s3cret";
      assert.equal((await call("GET", "/api/cron/timetable", "wrong")).status, 401);
      const job = await call("GET", "/api/cron/timetable", "s3cret");
      assert.equal(job.status, 200);
      assert.equal((await job.json()).skipped, true);
    } finally { if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old; }
  });
});
