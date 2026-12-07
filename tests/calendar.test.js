/* QA tests for User Story 12 — Personal & Room Calendar (the two data feeds behind the calendar pages).  Run:  npm test */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
let db, api, clock;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
const login = async u => (await api.login(u, PW)).token;
let seq = 0;
const insert = (facilityId, user, start, end, status, purpose) => db.query(
  `INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status)
   SELECT $1, id, name, $2, $3, $4, $5, 5, $6 FROM facilities WHERE id = $7`, [`C-${++seq}`, user, start, end, purpose || "Test", status, facilityId]).then(() => `C-${seq}`);
const at = (days, h, m) => weekdayAt(clock, days, h, m);
const week = () => ({ from: new Date(2026, 9, 5).toISOString(), to: new Date(2026, 9, 12).toISOString() }); // Mon 5 – Sun 11 Oct
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock }); await reset(db, clock); });

describe("US12 — My Calendar", () => {
  test("Scenario 1: the user has pending and confirmed bookings → all their own are shown, with the status to tell them apart, and nobody else's", async () => {
    const room = await idOf("H01"), other = await idOf("H02");
    const p = await insert(room, "student", at(1, 10), at(1, 11), "Pending", "Study");
    const c = await insert(room, "student", at(2, 10), at(2, 11), "Approved", "Study 2");
    await insert(other, "student2", at(1, 10), at(1, 11), "Approved");      // another user, same week
    await insert(other, "faculty", at(3, 10), at(3, 11), "Pending");
    await insert(room, "student", at(4, 10), at(4, 11), "Cancelled");        // not shown: does not hold a room
    await insert(room, "student", at(4, 12), at(4, 13), "Rejected");
    const ev = await api.myCalendar(await login("student"), week());
    // demo data: student also has a Pending study-group request tomorrow in E205 (seed.js)
    const mine = await rows("SELECT id FROM bookings WHERE username = 'student' AND status IN ('Pending', 'Approved') AND start_ts >= $1 AND start_ts < $2", [week().from, week().to]);
    assert.deepEqual(ev.map(e => e.id).sort(), mine.map(m => m.id).sort(), "exactly the user's own pending + confirmed bookings");
    assert.ok(ev.every(e => e.own === true && e.username === "student"));
    assert.equal(ev.find(e => e.id === p).status, "Pending");
    assert.equal(ev.find(e => e.id === c).status, "Approved");
    assert.ok(ev.every(e => ["Pending", "Approved"].includes(e.status)));
    const e = ev.find(x => x.id === p);
    assert.deepEqual([e.facilityId, e.facilityName, e.purpose, e.title, e.attendees], [room, "H01", "Study", "Study", 5]);
    assert.equal(new Date(e.start).getTime(), at(1, 10).getTime());
  });

  test("Rule: the feed is filtered by the date range (day, week and month windows) and the same bookings table is the source", async () => {
    const room = await idOf("H03");
    const inWeek = await insert(room, "faculty", at(1, 10), at(1, 11), "Approved");
    const nextMonth = await insert(room, "faculty", new Date(2026, 10, 10, 10), new Date(2026, 10, 10, 11), "Approved");
    const tok = await login("faculty");
    const w = await api.myCalendar(tok, week());
    assert.ok(w.some(e => e.id === inWeek) && !w.some(e => e.id === nextMonth));
    const day = await api.myCalendar(tok, { from: at(1, 0).toISOString(), to: at(2, 0).toISOString() });
    assert.deepEqual(day.map(e => e.id), [inWeek]);
    const month = await api.myCalendar(tok, { from: new Date(2026, 9, 26).toISOString(), to: new Date(2026, 11, 7).toISOString() }); // a 6-week month grid
    assert.ok(month.some(e => e.id === nextMonth));
    await api.cancelBooking(tok, inWeek);
    assert.ok(!(await api.myCalendar(tok, week())).some(e => e.id === inWeek), "a cancelled booking disappears at once (no separate copy)");
    await rejects(api.myCalendar(tok, {}), "VALIDATION");
    await rejects(api.myCalendar(tok, { from: week().to, to: week().from }), "VALIDATION");
    await rejects(api.myCalendar(tok, { from: new Date(2026, 0, 1).toISOString(), to: new Date(2026, 6, 1).toISOString() }), "VALIDATION");
    await rejects(api.myCalendar(null, week()), "UNAUTH");
  });
});

describe("US12 — Room Calendar", () => {
  test("Scenario 2: a room has confirmed bookings from several users → all of them are shown and the user's own are highlighted", async () => {
    const room = await idOf("D101");
    const own = await insert(room, "student", at(1, 10), at(1, 11), "Approved", "My seminar");
    const a = await insert(room, "faculty", at(1, 12), at(1, 13), "Approved", "Lecture");
    const b = await insert(room, "faculty2", at(2, 9), at(2, 11), "Approved", "Tutorial");
    const pendingOther = await insert(room, "student2", at(3, 9), at(3, 10), "Pending");
    const pendingOwn = await insert(room, "student", at(3, 11), at(3, 12), "Pending", "My request");
    const r = await api.roomCalendar(await login("student"), room, week());
    assert.deepEqual([r.facility.id, r.facility.name, r.facility.capacity], [room, "D101", 30]);
    const ids = r.events.map(e => e.id);
    const confirmed = await rows("SELECT id FROM bookings WHERE facility_id = $1 AND status = 'Approved' AND start_ts >= $2 AND start_ts < $3", [room, week().from, week().to]);
    for (const c of confirmed) assert.ok(ids.includes(c.id), `confirmed booking ${c.id} is shown`);
    assert.ok(ids.includes(own) && ids.includes(a) && ids.includes(b));
    assert.ok(ids.includes(pendingOwn), "the user's own pending request is shown too");
    assert.ok(!ids.includes(pendingOther), "another user's pending request is not");
    assert.deepEqual(r.events.filter(e => e.own).map(e => e.id).sort(), [own, pendingOwn].sort(), "own bookings are flagged");
    const mine = r.events.find(e => e.id === own), theirs = r.events.find(e => e.id === a);
    assert.deepEqual([mine.title, mine.purpose, mine.userName], ["My seminar", "My seminar", "Aruzhan K."]);
    assert.deepEqual([theirs.own, theirs.title, theirs.purpose, theirs.userName, theirs.username, theirs.attendees], [false, "Booked", null, null, null, null], "privacy: other requesters stay anonymous");
    assert.equal(theirs.status, "Approved");
  });

  test("Rule: Admin and Facility Manager see requester names and pending requests of everyone", async () => {
    const room = await idOf("D102");
    await insert(room, "faculty", at(1, 12), at(1, 13), "Approved", "Lecture");
    const p = await insert(room, "student2", at(3, 9), at(3, 10), "Pending", "Prep");
    const r = await api.roomCalendar(await login("manager"), room, week());
    assert.ok(r.events.every(e => e.userName && e.purpose));
    assert.ok(r.events.some(e => e.id === p && e.status === "Pending" && e.userName === "Nurlan O."));
    assert.ok(r.events.every(e => e.own === false));
  });

  test("Rule: unknown room → not found; the range must be given; a room under maintenance still shows its schedule", async () => {
    const tok = await login("student");
    await rejects(api.roomCalendar(tok, "F-999", week()), "NOT_FOUND");
    await rejects(api.roomCalendar(tok, await idOf("D101"), {}), "VALIDATION");
    const m = await api.roomCalendar(tok, await idOf("I305"), week());
    assert.equal(m.facility.status, "Under Maintenance");
  });

  test("over HTTP: both feeds need a login and return JSON arrays filtered by range", async () => {
    const server = buildApp(createService({ db, now: () => clock })).listen(0), base = `http://127.0.0.1:${server.address().port}`;
    try {
      assert.equal((await fetch(`${base}/api/calendar/my?from=${week().from}&to=${week().to}`)).status, 401);
      const tok = (await (await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "faculty", password: PW }) })).json()).token;
      const my = await fetch(`${base}/api/calendar/my?from=${encodeURIComponent(week().from)}&to=${encodeURIComponent(week().to)}`, { headers: { authorization: "Bearer " + tok } });
      assert.equal(my.status, 200);
      const list = await my.json();
      assert.ok(Array.isArray(list) && list.every(e => e.own && e.username === "faculty"));
      const room = await idOf("F113");
      const rc = await fetch(`${base}/api/calendar/room/${room}?from=${encodeURIComponent(week().from)}&to=${encodeURIComponent(week().to)}`, { headers: { authorization: "Bearer " + tok } });
      assert.equal(rc.status, 200);
      assert.equal((await rc.json()).facility.id, room);
      assert.equal((await fetch(`${base}/api/calendar/room/${room}`, { headers: { authorization: "Bearer " + tok } })).status, 400);
    } finally { server.close(); }
  });
});
