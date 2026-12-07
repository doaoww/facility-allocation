/* US17 — Cancel / Modify Booking. The three QA scenarios (a user cancels their own confirmed booking; cancelling
   someone else's is denied; a modification that creates a conflict is rejected) and the rules: only your own bookings
   unless Admin / Facility Manager, a configurable time limit for confirmed bookings, re-approval after a change of
   room or time, conflict / capacity / policy checks on every change, audit log and notifications. PGlite in memory. */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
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
const book = async (t, code, start, end, purpose, attendees) => api.createBooking(t, { facilityId: await idOf(code), start, end, purpose: purpose || "Seminar", attendees: attendees || 10 });
/* a confirmed booking: requested by `t`, approved by the manager */
const confirmed = async (t, mgr, ...a) => { const b = await book(t, ...a); return api.decideBooking(mgr, b.id, "Approved"); };
/* change some fields of a booking and keep the rest */
const modify = (t, b, patch) => api.modifyBooking(t, b.id, { facilityId: b.facilityId, start: b.start, end: b.end, purpose: b.purpose, attendees: b.attendees, ...patch });
const row = async id => (await rows("SELECT * FROM bookings WHERE id = $1", [id]))[0];
const freeAt = async (t, code, start, end) => (await api.search(t, { start, end })).results.some(f => f.name === code);

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => {
  clock = START;
  mail = { sent: [], async send(m) { mail.sent.push(m); return { status: "sent" }; } };
  api = createService({ db, now: () => clock, mailer: mail, timeZone: "UTC", timetableUrl: "" });
  await reset(db, clock);
});

describe("US17 — QA scenarios", () => {
  test("Scenario 1: a Confirmed booking more than 24 h ahead, policy allows → Cancelled, the slot is freed, a confirmation notification is sent", async () => {
    const student = await login("student2"), other = await login("student"), mgr = await login("manager"), admin = await login("admin");
    const b = await confirmed(student, mgr, "D102", at(2, 9), at(2, 10), "Study group", 6);
    assert.equal(b.status, "Approved");
    assert.equal(await freeAt(other, "D102", at(2, 9), at(2, 10)), false, "occupied while confirmed");
    mail.sent.length = 0;

    const r = await api.cancelBooking(student, b.id);
    assert.equal(r.status, "Cancelled");
    assert.equal((await row(b.id)).status, "Cancelled");

    // the slot is free at once: in search, in the room's schedule and for the next request
    assert.equal(await freeAt(other, "D102", at(2, 9), at(2, 10)), true);
    assert.equal((await api.facility(other, await idOf("D102"))).schedule.length, 0);
    assert.equal((await book(other, "D102", at(2, 9), at(2, 10), "Project work", 4)).status, "Pending");
    assert.equal((await api.me(student)).limits.active, 0, "it no longer counts towards the limit");
    assert.ok(!(await api.myCalendar(student, { from: at(2, 0), to: at(3, 0) })).some(e => e.id === b.id));

    // the requester gets the confirmation (in-app + e-mail); the facility manager hears about the freed confirmed slot
    const n = (await inbox(student))[0];
    assert.deepEqual([n.type, n.bookingId, n.data.status], ["Cancelled", b.id, "Cancelled"]);
    assert.match(n.message, /cancelled at your request/);
    assert.equal(mailsTo("student2").length, 1);
    const m = (await inbox(mgr))[0];
    assert.equal(m.type, "Cancelled");
    assert.ok(m.message.includes(`Nurlan O. cancelled the confirmed booking ${b.id}`));
    assert.equal(mailsTo("manager").length, 1);
    assert.equal((await inbox(admin)).length, 0);

    const [a] = await rows("SELECT username, action, detail FROM audit_log WHERE action = 'Booking cancelled' ORDER BY id DESC LIMIT 1");
    assert.deepEqual([a.username, a.detail.includes(b.id), a.detail.includes("cancelled by the requester")], ["student2", true, true]);
  });

  test("Scenario 2: the booking belongs to someone else and the user is not Admin / Facility Manager → denied with \"You can only manage your own bookings\"", async () => {
    const student = await login("student2"), faculty = await login("faculty"), other = await login("student"), mgr = await login("manager"), admin = await login("admin");
    const b = await confirmed(student, mgr, "D102", at(2, 9), at(2, 10), "Study group", 6);
    for (const tok of [faculty, other]) {
      const e = await rejects(api.cancelBooking(tok, b.id), "ACCESS_DENIED");
      assert.equal(e.message, "You can only manage your own bookings");
      const e2 = await rejects(modify(tok, b, { purpose: "Hijacked" }), "ACCESS_DENIED");
      assert.equal(e2.message, "You can only manage your own bookings");
    }
    assert.deepEqual([(await row(b.id)).status, (await row(b.id)).purpose], ["Approved", "Study group"], "nothing changed");

    // Admin / Facility Manager may cancel it, with a reason the requester sees
    await rejects(api.cancelBooking(mgr, b.id), "VALIDATION");
    await rejects(api.cancelBooking(mgr, b.id, "x".repeat(201)), "VALIDATION");
    mail.sent.length = 0;
    const r = await api.cancelBooking(admin, b.id, "Room needed for an exam");
    assert.deepEqual([r.status, r.decidedBy, r.note], ["Cancelled", "Saule A.", "Room needed for an exam"]);
    const n = (await inbox(student))[0];
    assert.ok(n.message.includes("cancelled by Saule A.") && n.message.includes("Reason: Room needed for an exam"));
    assert.equal(mailsTo("student2").length, 1);
    await rejects(api.cancelBooking(admin, "REQ-2026-9999", "x"), "NOT_FOUND");
    await rejects(api.cancelBooking(null, b.id), "UNAUTH");
  });

  test("Scenario 3: moving a booking to a slot that is already taken → the change is rejected with a conflict message", async () => {
    const student = await login("student2"), faculty = await login("faculty"), mgr = await login("manager");
    const mine = await confirmed(student, mgr, "D102", at(2, 9), at(2, 10), "Study group", 6);
    const taken = await book(faculty, "D103", at(2, 9), at(2, 11), "Seminar", 20);
    const e = await rejects(modify(student, mine, { facilityId: await idOf("D103") }), "CONFLICT");
    assert.match(e.message, /D103 is already booked during that time/);
    assert.deepEqual(e.extra.conflicts.map(c => c.id), [taken.id]);
    // a new time in the same room that overlaps another booking, and a time when the user is already somewhere else
    const second = await book(student, "D102", at(2, 11), at(2, 12), "Second", 6);
    await rejects(modify(student, mine, { start: at(2, 10, 30), end: at(2, 11, 30) }), "CONFLICT");
    await rejects(modify(student, second, { facilityId: await idOf("H01"), start: at(2, 9), end: at(2, 10) }), "CONFLICT");
    const r = await row(mine.id);
    assert.deepEqual([r.facility_name, new Date(r.start_ts).toISOString(), r.status], ["D102", at(2, 9), "Approved"], "the booking is unchanged");
  });
});

describe("US17 — rules", () => {
  test("policy: a confirmed booking can be cancelled or changed only until the configured hours before its start; staff are not held to it", async () => {
    const student = await login("student2"), mgr = await login("manager");
    assert.equal((await api.me(student)).limits.cancelMinHours, 24);
    assert.equal((await api.me(mgr)).limits.cancelMinHours, 0);
    const soon = await confirmed(student, mgr, "D102", at(1, 8), at(1, 9), "Early class", 6);   // tomorrow 08:00 = 23 h ahead
    const edge = await confirmed(student, mgr, "D103", at(1, 9), at(1, 10), "On the limit", 6); // exactly 24 h ahead
    const e = await rejects(api.cancelBooking(student, soon.id), "POLICY");
    assert.match(e.message, /until 24 hours before it starts/);
    await rejects(modify(student, soon, { purpose: "Renamed" }), "POLICY");
    assert.equal((await row(soon.id)).status, "Approved");
    assert.equal((await api.cancelBooking(student, edge.id)).status, "Cancelled", "24 h ahead is still allowed");

    // a request that is not confirmed yet can be withdrawn at any time before it starts
    const pending = await book(student, "D104", at(0, 15), at(0, 16), "This afternoon", 6);
    assert.equal((await api.cancelBooking(student, pending.id)).status, "Cancelled");

    // the limit is configuration, per role
    await db.query("UPDATE roles SET cancel_min_hours = 2 WHERE name = 'Student'");
    assert.equal((await modify(student, soon, { purpose: "Renamed" })).purpose, "Renamed");
    await db.query("UPDATE roles SET cancel_min_hours = 48 WHERE name = 'Student'");
    await rejects(api.cancelBooking(student, soon.id), "POLICY");
    assert.equal((await api.cancelBooking(mgr, soon.id, "Requested by phone")).status, "Cancelled", "a facility manager can still cancel it");

    // nothing can be cancelled or changed once it has started or is no longer open
    const late = await book(student, "D102", at(2, 9), at(2, 10), "Later", 6);
    await rejects(api.cancelBooking(student, soon.id), "VALIDATION");
    await rejects(modify(student, soon, { purpose: "Again" }), "VALIDATION");
    clock = new Date(at(2, 9)).getTime() + 60000;
    const student2 = await login("student2"), mgr2 = await login("manager"); // the earlier sessions have expired by now
    await rejects(api.cancelBooking(student2, late.id), "VALIDATION");
    await rejects(modify(student2, late, { purpose: "Too late" }), "VALIDATION");
    await rejects(api.cancelBooking(mgr2, late.id, "Too late as well"), "VALIDATION");
  });

  test("modifying a confirmed booking: purpose or fewer attendees keep it confirmed; a new time, room or a larger group needs approval again", async () => {
    const faculty = await login("faculty"), student = await login("student2"), mgr = await login("manager");
    let b = await confirmed(faculty, mgr, "D102", at(3, 9), at(3, 11), "Seminar", 20);

    b = await modify(faculty, b, { purpose: "Seminar: databases" });
    assert.deepEqual([b.status, b.reapproval, b.purpose, b.decidedBy], ["Approved", false, "Seminar: databases", "Timur I."]);
    b = await modify(faculty, b, { attendees: 15 });
    assert.deepEqual([b.status, b.reapproval, b.attendees], ["Approved", false, 15]);
    assert.match((await inbox(faculty))[0].message, /It stays confirmed/);
    mail.sent.length = 0;

    // a new time: back to Pending, the room is held meanwhile, the approvers see it again
    b = await modify(faculty, b, { start: at(3, 10), end: at(3, 12) });
    assert.deepEqual([b.status, b.reapproval, b.decidedBy, b.start], ["Pending", true, null, at(3, 10)]);
    assert.ok((await api.pendingBookings(mgr)).some(x => x.id === b.id));
    await rejects(book(student, "D102", at(3, 11), at(3, 12), "Study", 5), "CONFLICT");
    assert.equal((await book(student, "D102", at(3, 9), at(3, 10), "Study", 5)).status, "Pending", "the old hour is free again");
    const n = (await inbox(faculty))[0];
    assert.equal(n.type, "Modified");
    assert.match(n.message, /must be approved again/);
    assert.equal(n.data.start, at(3, 10));
    const m = (await inbox(mgr))[0];
    assert.ok(m.type === "Modified" && m.message.includes(`Dr. Bekov changed the confirmed booking ${b.id}`) && m.message.includes("needs approval again"));
    assert.deepEqual([mailsTo("faculty").length, mailsTo("manager").length], [1, 1]);

    b = await api.decideBooking(mgr, b.id, "Approved");
    b = await modify(faculty, b, { attendees: 25 });
    assert.deepEqual([b.status, b.reapproval], ["Pending", true], "a larger group needs approval again");
    b = await modify(faculty, b, { attendees: 26 });
    assert.deepEqual([b.status, b.reapproval], ["Pending", false], "a pending request simply stays pending");
    b = await api.decideBooking(mgr, b.id, "Approved");
    b = await modify(faculty, b, { facilityId: await idOf("D103") });
    assert.deepEqual([b.status, b.reapproval, b.facilityName], ["Pending", true, "D103"]);
    assert.equal(await freeAt(student, "D102", at(3, 10), at(3, 12)), true, "the old room is free");
    assert.equal((await rows("SELECT reminder_sent_at FROM bookings WHERE id = $1", [b.id]))[0].reminder_sent_at, null);
  });

  test("every change passes the capacity, policy and validity checks again; a request that was sent back can still be edited and resubmitted", async () => {
    const student = await login("student2"), mgr = await login("manager");
    const b = await confirmed(student, mgr, "H01", at(2, 9), at(2, 10), "Study group", 6); // H01 seats 20
    assert.match((await rejects(modify(student, b, { attendees: 25 }), "CAPACITY")).message, /H01 seats 20/);
    assert.match((await rejects(modify(student, b, {}), "VALIDATION")).message, /Nothing was changed/);
    await rejects(modify(student, b, { start: new Date(clock - HOUR).toISOString(), end: new Date(clock + HOUR).toISOString() }), "VALIDATION");
    await rejects(modify(student, b, { end: at(2, 8) }), "VALIDATION");
    await rejects(modify(student, b, { end: at(2, 12) }), "POLICY");                           // Students: 2 hours at most
    await rejects(modify(student, b, { facilityId: await idOf("I305") }), "VALIDATION");        // under maintenance
    await rejects(modify(student, b, { facilityId: "F-999" }), "NOT_FOUND");
    await rejects(modify(student, b, { purpose: " " }), "VALIDATION");
    await rejects(api.modifyBooking(student, "REQ-2026-9999", {}), "NOT_FOUND");
    assert.deepEqual([(await row(b.id)).status, (await row(b.id)).attendees], ["Approved", 6]);
    // the room may be left out: the booking keeps its room
    assert.equal((await api.modifyBooking(student, b.id, { start: b.start, end: b.end, purpose: "Reading group", attendees: 6 })).facilityName, "H01");

    // US8 still works through the same call: Changes Requested → edit → Pending
    const c = await book(student, "D102", at(3, 9), at(3, 10), "Workshop", 6);
    await api.decideBooking(mgr, c.id, "Changes Requested", "Please take a smaller room");
    const again = await modify(student, c, { facilityId: await idOf("H02") });
    assert.deepEqual([again.status, again.facilityName], ["Pending", "H02"]);
    assert.equal((await rows("SELECT action FROM audit_log ORDER BY id DESC LIMIT 1"))[0].action, "Booking resubmitted");
    await api.decideBooking(mgr, c.id, "Rejected", "No longer possible");
    await rejects(modify(student, c, { purpose: "Please" }), "VALIDATION");
    await rejects(api.cancelBooking(student, c.id), "VALIDATION");
  });

  test("Admin / Facility Manager can modify someone else's booking: it stays confirmed, the requester's limits apply and the requester is notified", async () => {
    const student = await login("student2"), mgr = await login("manager"), admin = await login("admin");
    const b = await confirmed(student, mgr, "D102", at(2, 9), at(2, 10), "Study group", 6);
    mail.sent.length = 0;
    const r = await modify(admin, b, { start: at(2, 13), end: at(2, 14) });
    assert.deepEqual([r.status, r.reapproval, r.username, r.userName, r.decidedBy, r.start], ["Approved", false, "student2", "Nurlan O.", "Saule A.", at(2, 13)]);
    const n = (await inbox(student))[0];
    assert.equal(n.type, "Modified");
    assert.ok(n.message.includes("was changed by Saule A.") && n.message.includes("It stays confirmed"));
    assert.equal(mailsTo("student2").length, 1);
    assert.equal((await inbox(admin)).length, 0);
    assert.match((await rejects(modify(admin, r, { end: at(2, 17) }), "POLICY")).message, /Student accounts can book a room for at most 2 hours/);
    // staff are not held to the 24-hour limit either, for their own bookings or for others'
    clock = new Date(r.start).getTime() - 2 * HOUR;
    assert.equal((await modify(await login("manager"), r, { purpose: "Moved desk" })).status, "Approved");
  });

  test("all cancel and modify actions are written to the audit log", async () => {
    const student = await login("student2"), mgr = await login("manager");
    const b = await confirmed(student, mgr, "D102", at(2, 9), at(2, 10), "Study group", 6);
    await modify(student, b, { start: at(2, 10), end: at(2, 11), attendees: 8 });
    await api.cancelBooking(mgr, b.id, "Building closed");
    const log = await rows("SELECT username, action, detail FROM audit_log WHERE detail LIKE $1 ORDER BY id", [b.id + "%"]);
    assert.deepEqual(log.map(a => [a.username, a.action]), [["student2", "Booking requested"], ["manager", "Booking approved"], ["student2", "Booking modified"], ["manager", "Booking cancelled"]]);
    assert.ok(log[2].detail.includes("time: ") && log[2].detail.includes("attendees: 6 → 8") && log[2].detail.includes("sent back for approval"));
    assert.ok(log[3].detail.includes("cancelled by staff") && log[3].detail.includes("Building closed"));
  });
});

describe("US17 — HTTP API", () => {
  let server, base;
  before(async () => { server = buildApp(createService({ db, now: () => clock, timetableUrl: "" })).listen(0); base = `http://127.0.0.1:${server.address().port}`; });
  after(() => server.close());
  const call = (method, p, token, body) => fetch(base + p, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });

  test("PUT /api/bookings/:id and POST /api/bookings/:id/cancel enforce ownership, conflicts and the reason for staff", async () => {
    const student = await login("student2"), other = await login("student"), mgr = await login("manager");
    const b = await book(student, "D102", at(2, 9), at(2, 10), "Study group", 6);
    const body = { facilityId: b.facilityId, start: at(2, 10), end: at(2, 11), purpose: b.purpose, attendees: 6 };
    const denied = await call("PUT", `/api/bookings/${b.id}`, other, body);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).message, "You can only manage your own bookings");
    assert.equal((await call("POST", `/api/bookings/${b.id}/cancel`, other)).status, 403);
    const ok = await call("PUT", `/api/bookings/${b.id}`, student, body);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).start, at(2, 10));
    await book(other, "D103", at(2, 10), at(2, 11), "Taken", 4);
    assert.equal((await call("PUT", `/api/bookings/${b.id}`, student, { ...body, facilityId: await idOf("D103") })).status, 409);
    assert.equal((await call("POST", `/api/bookings/${b.id}/cancel`, mgr, {})).status, 400);
    const gone = await call("POST", `/api/bookings/${b.id}/cancel`, mgr, { reason: "Maintenance" });
    assert.equal(gone.status, 200);
    assert.equal((await gone.json()).status, "Cancelled");
  });
});
