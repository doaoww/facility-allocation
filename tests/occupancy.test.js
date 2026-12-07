/* QA tests for User Story 10 — Occupancy Analysis.
   Utilisation = booked hours of confirmed (Approved) bookings / available hours (weekdays 08:00-20:00, minus maintenance periods).
   Runs against PGlite (in memory) like tests/qa.test.js.  Run:  npm test */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, seedHistory, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
const TZ = new Date(START).getTimezoneOffset();     // the browser sends its UTC offset; the tests use the machine's
let db, api, clock;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
const login = async u => (await api.login(u, PW)).token;
const local = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi || 0);
let seq = 0;
/* Writes a booking straight into the bookings table with the given status (bypasses the request flow on purpose). */
const insertBooking = (facilityId, start, end, status) => db.query(
  `INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status)
   SELECT $1, id, name, 'faculty', $2, $3, 'Test', 10, $4 FROM facilities WHERE id = $5`, [`T-${++seq}`, start, end, status, facilityId]);
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
/* percentage with one decimal, rounded the way the report rounds */
const pct = (part, whole) => Math.round(part / whole * 100 * 10) / 10;
const cellOf = (r, day, hour) => r.heatmap.find(d => d.day === day).hours.find(h => h.hour === hour);

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock }); await reset(db, clock); });

describe("US10 — utilisation calculation", () => {
  /* Week of Mon 12 – Fri 16 Oct 2026 (no demo bookings in it), Block H. Hand calculation:
       Room A: Approved Mon 09-11 (2 h) + Approved Tue 10-13 (3 h); Cancelled Wed 10-12, Pending Wed 13-14, Rejected Thu 10-12 do not count.
               booked 5 h / available 5 days × 12 h = 60 h  →  8.3 %
       Room B: maintenance Wed 08:00 – Fri 20:00 (3 days × 12 h = 36 h) → available 60 − 36 = 24 h
               Approved Mon 10-14 (4 h) counts; Approved Thu 10-11 lies inside the maintenance period and does not.
               booked 4 h / 24 h  →  16.7 %
       Building: (5 + 4) h / (n × 60 − 36) h, every other room has 0 h. */
  test("Scenario 1: Admin selects a building + date range → utilisation per room and an hourly heat-map, matching a hand calculation", async () => {
    const A = await idOf("H01"), B = await idOf("H02");
    await insertBooking(A, local(2026, 10, 12, 9), local(2026, 10, 12, 11), "Approved");
    await insertBooking(A, local(2026, 10, 13, 10), local(2026, 10, 13, 13), "Approved");
    await insertBooking(A, local(2026, 10, 14, 10), local(2026, 10, 14, 12), "Cancelled");
    await insertBooking(A, local(2026, 10, 14, 13), local(2026, 10, 14, 14), "Pending");
    await insertBooking(A, local(2026, 10, 15, 10), local(2026, 10, 15, 12), "Rejected");
    await insertBooking(B, local(2026, 10, 12, 10), local(2026, 10, 12, 14), "Approved");
    await insertBooking(B, local(2026, 10, 15, 10), local(2026, 10, 15, 11), "Approved");
    await db.query("INSERT INTO maintenance_periods (facility_id, start_ts, end_ts) VALUES ($1,$2,$3)", [B, local(2026, 10, 14, 8), local(2026, 10, 16, 20)]);

    const r = await api.occupancy(await login("admin"), { building: "Block H", from: "2026-10-12", to: "2026-10-16", tz: TZ });
    const [{ n }] = await rows("SELECT count(*)::int AS n FROM facilities WHERE building = 'Block H' AND status <> 'Inactive'");
    assert.equal(r.rooms.length, n);
    assert.ok(r.rooms.every(x => x.building === "Block H"), "only rooms of the chosen building");
    assert.equal(r.openDays, 5);

    const a = r.rooms.find(x => x.id === A), b = r.rooms.find(x => x.id === B);
    assert.deepEqual([a.hours, a.availableHours, a.utilization, a.bookings], [5, 60, 8.3, 2]);
    assert.deepEqual([b.hours, b.availableHours, b.utilization, b.bookings], [4, 24, 16.7, 1]);
    assert.equal(a.flag, "under", "below 20 % is flagged as under-used");
    assert.ok(r.rooms.filter(x => x.id !== A && x.id !== B).every(x => x.hours === 0 && x.availableHours === 60 && x.utilization === 0));
    assert.equal(r.overall.bookedHours, 9);
    assert.equal(r.overall.availableHours, n * 60 - 36);
    assert.equal(r.overall.utilization, pct(9, n * 60 - 36));
    assert.equal(r.buildings.length, 1);
    assert.equal(r.buildings[0].utilization, r.overall.utilization);

    // heat-map: 5 weekdays × 12 opening hours; each cell = booked / available room-minutes for that day and hour
    assert.deepEqual(r.heatmap.map(d => d.day), ["Mon", "Tue", "Wed", "Thu", "Fri"]);
    assert.ok(r.heatmap.every(d => d.hours.length === 12 && d.hours[0].hour === 8 && d.hours[11].hour === 19));
    assert.equal(cellOf(r, "Mon", 9).utilization, pct(1, n));      // only A
    assert.equal(cellOf(r, "Mon", 10).utilization, pct(2, n));     // A and B
    assert.equal(cellOf(r, "Mon", 13).utilization, pct(1, n));     // only B
    assert.equal(cellOf(r, "Tue", 12).utilization, pct(1, n));     // A
    assert.equal(cellOf(r, "Wed", 10).utilization, 0, "the cancelled booking does not count");
    assert.equal(cellOf(r, "Wed", 10).availableHours, n - 1, "B is under maintenance, so one room fewer is available");
    assert.equal(cellOf(r, "Thu", 10).utilization, 0, "a booking inside a maintenance period does not count");
    assert.equal(cellOf(r, "Fri", 8).utilization, 0);
  });

  test("Rule: per-room utilisation matches a manual calculation from the bookings table (13 weeks of history)", async () => {
    await seedHistory(db, clock);
    // a few confirmed bookings are cancelled afterwards: they must drop out of both sides
    await db.query(`UPDATE bookings SET status = 'Cancelled' WHERE id IN (SELECT id FROM bookings WHERE status = 'Approved' AND start_ts >= $1 ORDER BY id LIMIT 25)`, [local(2026, 9, 7, 0)]);
    const from = local(2026, 9, 7, 0), to = local(2026, 10, 3, 0); // Mon 7 Sep – Fri 2 Oct: 20 weekdays
    const approved = await rows("SELECT start_ts, end_ts FROM bookings WHERE status = 'Approved' AND start_ts < $2 AND end_ts > $1", [from, to]);
    assert.ok(approved.length > 1000, "enough history to make the comparison meaningful");
    // precondition for the plain SQL sum below: every booking lies inside one weekday's opening hours and inside the range
    for (const b of approved) {
      const s = new Date(b.start_ts), e = new Date(b.end_ts);
      assert.ok(s >= from && e <= to && s.getDay() >= 1 && s.getDay() <= 5 && s.getHours() >= 8 && s.toDateString() === e.toDateString()
        && (e.getHours() < 20 || (e.getHours() === 20 && e.getMinutes() === 0)), `booking ${s.toISOString()} fits the opening hours`);
    }
    const manual = await rows(`SELECT f.id, f.status, (coalesce(sum(extract(epoch FROM b.end_ts - b.start_ts)), 0) / 3600)::float8 AS hours
      FROM facilities f LEFT JOIN bookings b ON b.facility_id = f.id AND b.status = 'Approved' AND b.start_ts >= $1 AND b.end_ts <= $2
      WHERE f.status <> 'Inactive' GROUP BY f.id, f.status`, [from, to]);

    const r = await api.occupancy(await login("manager"), { from: "2026-09-07", to: "2026-10-02", tz: TZ });
    assert.equal(r.openDays, 20);
    assert.equal(r.rooms.length, manual.length);
    const I305 = await idOf("I305");
    for (const m of manual) {
      const got = r.rooms.find(x => x.id === m.id);
      // I305 is under maintenance since Mon 21 Sep 09:00 (demo data): available = 10 weekdays × 12 h + 08:00-09:00 on 21 Sep = 121 h
      const available = m.id === I305 ? 121 : 20 * 12;
      assert.equal(got.hours, Math.round(m.hours * 100) / 100, `${m.id} booked hours`);
      assert.equal(got.availableHours, available, `${m.id} available hours`);
      assert.equal(got.utilization, pct(m.hours, available), `${m.id} utilisation`);
    }
    // I305 is under maintenance now, so it is left out of the overall figure
    const total = manual.reduce((t, m) => t + m.hours, 0), avail = (manual.length - 1) * 240;
    assert.equal(r.overall.utilization, pct(total, avail));
  });

  test("Rule: the facility type filter keeps only rooms of that type; bad filters are rejected", async () => {
    const tok = await login("admin");
    const r = await api.occupancy(tok, { type: "Laboratory", building: "Block D", tz: TZ });
    assert.ok(r.rooms.length > 0 && r.rooms.every(x => x.type === "Laboratory" && x.building === "Block D"));
    assert.equal(r.type, "Laboratory");
    await rejects(api.occupancy(tok, { type: "Swimming pool" }), "VALIDATION");
    await rejects(api.occupancy(tok, { from: "2026-10-10", to: "2026-10-01" }), "VALIDATION");
    await rejects(api.occupancy(tok, { from: "10/01/2026" }), "VALIDATION");
  });

  test("Rule: setting a room to Under Maintenance opens a maintenance period; setting it back to Active closes it", async () => {
    const tok = await login("manager"), id = await idOf("H03");
    const f = (await api.listFacilities(tok)).find(x => x.id === id);
    await api.saveFacility(tok, { ...f, status: "Under Maintenance" });
    clock += 2 * 3600e3;
    await api.saveFacility(await login("manager"), { ...f, status: "Active" });
    const [m] = await rows("SELECT start_ts, end_ts FROM maintenance_periods WHERE facility_id = $1", [id]);
    assert.equal(new Date(m.start_ts).getTime(), START);
    assert.equal(new Date(m.end_ts).getTime(), START + 2 * 3600e3);
    // Mon 5 Oct 09:00-11:00 is no longer available time for H03
    const r = await api.occupancy(await login("admin"), { building: "Block H", from: "2026-10-05", to: "2026-10-05", tz: TZ });
    assert.equal(r.rooms.find(x => x.id === id).availableHours, 10);
  });

  test("Rule: the report can be exported as CSV with the same numbers", async () => {
    const A = await idOf("H01");
    await insertBooking(A, local(2026, 10, 12, 9), local(2026, 10, 12, 12), "Approved");
    const q = { building: "Block H", from: "2026-10-12", to: "2026-10-16", tz: TZ }, tok = await login("admin");
    const { filename, csv } = await api.occupancyCsv(tok, q);
    assert.equal(filename, "occupancy_2026-10-12_2026-10-16_block-h.csv");
    const lines = csv.trim().split("\r\n");
    assert.ok(lines.includes("Room ID,Room,Building,Type,Floor,Capacity,Status,Confirmed bookings,Booked hours,Available hours,Utilisation (%),Seat fill (%),Flag"));
    const r = await api.occupancy(tok, q);
    for (const x of r.rooms) assert.ok(lines.some(l => l.startsWith(`${x.id},`) && l.includes(`,${x.hours},${x.availableHours},${x.utilization},`)), x.id);
    assert.ok(lines.some(l => l.startsWith(`${A},H01,Block H,`) && l.includes(",3,60,5,")), "H01: 3 h of 60 h = 5 %");
    assert.equal(lines.filter(l => /^(Mon|Tue|Wed|Thu|Fri),/.test(l)).length, 5, "heat-map rows");
    assert.ok(lines.includes("Day,08:00,09:00,10:00,11:00,12:00,13:00,14:00,15:00,16:00,17:00,18:00,19:00"));
  });
});

describe("US10 — real-time view", () => {
  test("Scenario 2: the current time is inside a confirmed booking for room X → X is Occupied, the others Free", async () => {
    // demo data: E113 has an Approved booking 08:00-11:00 today; I305 is under maintenance
    const r = await api.occupancy(await login("admin"), { tz: TZ });
    const X = await idOf("E113"), I305 = await idOf("I305");
    const x = r.now.live.find(l => l.id === X);
    assert.equal(x.state, "Occupied");
    assert.equal(x.until, local(2026, 10, 5, 11).toISOString());
    assert.equal(r.now.live.find(l => l.id === I305).state, "Under Maintenance");
    assert.ok(r.now.live.filter(l => l.id !== X && l.id !== I305).every(l => l.state === "Free"));
    assert.deepEqual([r.now.occupied, r.now.maintenance, r.now.free], [1, 1, r.now.live.length - 2]);
  });

  test("Rule: a room set to Under Maintenance in Facility management shows as Under Maintenance, is counted, and its hours leave the utilisation", async () => {
    const id = await idOf("H04"), mgr = await login("manager");
    const f = (await api.listFacilities(mgr)).find(x => x.id === id);
    await api.saveFacility(mgr, { ...f, status: "Under Maintenance" });
    assert.equal((await rows("SELECT status FROM facilities WHERE id = $1", [id]))[0].status, "Under Maintenance", "saved to the database");
    const r = await api.occupancy(mgr, { building: "Block H", from: "2026-10-05", to: "2026-10-05", tz: TZ });
    assert.equal(r.now.live.find(l => l.id === id).state, "Under Maintenance");
    assert.equal(r.now.maintenance, 1, "counted in the summary (Block H only)");
    const h = r.rooms.find(x => x.id === id);
    assert.equal(h.availableHours, 1, "only 08:00-09:00 before it went into maintenance at 09:00");
    assert.equal(h.flag, "maintenance");
    assert.equal(r.overall.under, r.rooms.filter(x => x.flag === "under").length, "maintenance rooms are not counted as under-used");
  });

  test("Rule: a room whose status is Under Maintenance but has no recorded period is excluded for the whole range", async () => {
    const id = await idOf("H05");
    await db.query("UPDATE facilities SET status = 'Under Maintenance' WHERE id = $1", [id]);
    await insertBooking(id, local(2026, 9, 28, 10), local(2026, 9, 28, 12), "Approved");
    const r = await api.occupancy(await login("admin"), { building: "Block H", from: "2026-09-28", to: "2026-10-02", tz: TZ });
    const h = r.rooms.find(x => x.id === id);
    assert.deepEqual([h.availableHours, h.hours, h.utilization, h.flag], [0, 0, null, "maintenance"]);
    assert.equal(r.overall.availableHours, (r.rooms.length - 1) * 60);
    assert.equal(r.now.live.find(l => l.id === id).state, "Under Maintenance");
  });

  test("Rule: the live view follows the date-range independently (an old range still shows who is in a room now)", async () => {
    const r = await api.occupancy(await login("admin"), { from: "2026-06-01", to: "2026-06-05", tz: TZ });
    assert.equal(r.now.live.find(l => l.id === r.now.inUse[0].id).state, "Occupied");
    assert.equal(r.now.occupied, 1);
  });

  test("Rule: a request shows as Occupied only once it is approved (pending and cancelled bookings leave the room Free)", async () => {
    const X = await idOf("G113"), Y = await idOf("G213");
    const fac = await login("faculty");
    const b1 = await api.createBooking(fac, { facilityId: X, start: weekdayAt(clock, 1, 10).toISOString(), end: weekdayAt(clock, 1, 11).toISOString(), purpose: "Lecture", attendees: 30 });
    const b2 = await api.createBooking(await login("faculty2"), { facilityId: Y, start: weekdayAt(clock, 1, 10).toISOString(), end: weekdayAt(clock, 1, 11).toISOString(), purpose: "Lecture", attendees: 30 });
    await api.decideBooking(await login("manager"), b1.id, "Approved");
    assert.equal((await rows("SELECT status FROM bookings WHERE id = $1", [b2.id]))[0].status, "Pending");
    clock = weekdayAt(START, 1, 10, 30).getTime();
    const r = await api.occupancy(await login("admin"), { tz: TZ });
    assert.equal(r.now.live.find(l => l.id === X).state, "Occupied");
    assert.equal(r.now.live.find(l => l.id === X).bookingId, b1.id);
    assert.equal(r.now.live.find(l => l.id === Y).state, "Free", "a pending request does not occupy the room");
    await db.query("UPDATE bookings SET status = 'Cancelled' WHERE id = $1", [b1.id]);
    assert.equal((await api.occupancy(await login("admin"), { tz: TZ })).now.live.find(l => l.id === X).state, "Free", "a cancelled booking frees the room");
  });
});

describe("US10 — access control", () => {
  test("Scenario 3: a Faculty user opening Occupancy gets Access Denied; Students too", async () => {
    for (const u of ["faculty", "student"]) {
      const tok = await login(u);
      const e = await rejects(api.occupancy(tok, {}), "ACCESS_DENIED");
      assert.equal(e.message, "Access Denied");
      await rejects(api.occupancyCsv(tok, {}), "ACCESS_DENIED");
    }
  });
  test("Rule: Admin and Facility Manager can open Occupancy", async () => {
    for (const u of ["admin", "manager"]) assert.ok((await api.occupancy(await login(u), { tz: TZ })).rooms.length > 0, u);
  });
  test("Rule: not logged in → Please log in", async () => {
    await rejects(api.occupancy(null, {}), "UNAUTH");
  });

  describe("over HTTP", () => {
    let server, base;
    before(async () => { server = buildApp(createService({ db, now: () => clock })).listen(0); base = `http://127.0.0.1:${server.address().port}`; });
    after(() => server.close());
    const get = (p, token) => fetch(base + p, { headers: token ? { authorization: "Bearer " + token } : {} });
    const httpLogin = async u => (await (await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: u, password: PW }) })).json()).token;

    test("Faculty and Student get 403 Access Denied from /api/occupancy and /api/occupancy.csv; no token → 401", async () => {
      for (const u of ["faculty", "student"]) {
        const tok = await httpLogin(u);
        for (const p of ["/api/occupancy", "/api/occupancy.csv"]) {
          const r = await get(p, tok);
          assert.equal(r.status, 403, `${u} ${p}`);
          assert.deepEqual(await r.json(), { code: "ACCESS_DENIED", message: "Access Denied" });
        }
      }
      assert.equal((await get("/api/occupancy")).status, 401);
      assert.equal((await get("/api/occupancy.csv")).status, 401);
    });
    test("Admin gets JSON and a CSV download", async () => {
      const tok = await httpLogin("admin");
      const j = await get("/api/occupancy?building=Block%20H&from=2026-10-12&to=2026-10-16", tok);
      assert.equal(j.status, 200);
      assert.equal((await j.json()).heatmap.length, 5);
      const c = await get("/api/occupancy.csv?building=Block%20H&from=2026-10-12&to=2026-10-16", tok);
      assert.equal(c.status, 200);
      assert.match(c.headers.get("content-type"), /^text\/csv/);
      assert.match(c.headers.get("content-disposition"), /attachment; filename="occupancy_2026-10-12_2026-10-16_block-h\.csv"/);
      assert.match(await c.text(), /^﻿?Occupancy report,2026-10-12 to 2026-10-16/);
    });
  });
});
