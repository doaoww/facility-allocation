/* QA tests for User Story 11 — Resource Optimization Suggestions (Admin / Facility Manager).
   Runs against PGlite (in memory) like the other suites.  Run:  npm test */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, seedHistory, seedUpcoming, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");
const optimizer = require("../server/optimizer");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
const TZ = new Date(START).getTimezoneOffset();
let db, api, clock;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
const login = async u => (await api.login(u, PW)).token;
let seq = 0;
/* Writes a booking straight into the bookings table (bypasses the request flow on purpose). */
const insert = (facilityId, user, start, end, attendees, status, purpose) => db.query(
  `INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status)
   SELECT $1, id, name, $2, $3, $4, $5, $6, $7 FROM facilities WHERE id = $8`, [`T-${++seq}`, user, start, end, purpose || "Test", attendees, status, facilityId]).then(() => `T-${seq}`);
const at = (days, h, m) => weekdayAt(clock, days, h, m);
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
/* Independent check: after the plan, no two active bookings share a room at the same time and every room is big enough. */
async function assertPlanValid(run) {
  const target = Object.fromEntries(run.suggestions.map(x => [x.bookingId, x.to.id]));
  const all = await rows(`SELECT b.id, b.facility_id, b.start_ts, b.end_ts, b.attendees FROM bookings b WHERE b.status IN ('Pending', 'Approved') AND b.start_ts < $2 AND b.end_ts > $1`, [run.from, run.to]);
  const caps = Object.fromEntries((await rows("SELECT id, capacity, status FROM facilities")).map(f => [f.id, f]));
  const perRoom = {};
  for (const b of all) { const r = target[b.id] || b.facility_id; if (r) (perRoom[r] = perRoom[r] || []).push(b); }
  for (const [room, list] of Object.entries(perRoom)) {
    list.sort((a, b) => new Date(a.start_ts) - new Date(b.start_ts));
    for (let i = 1; i < list.length; i++) assert.ok(new Date(list[i].start_ts) >= new Date(list[i - 1].end_ts), `${list[i - 1].id} and ${list[i].id} overlap in ${room}`);
  }
  for (const x of run.suggestions) {
    const b = all.find(y => y.id === x.bookingId);
    assert.ok(caps[x.to.id].status === "Active" && caps[x.to.id].capacity >= b.attendees, `${x.bookingId}: ${x.to.name} seats ${caps[x.to.id].capacity} for ${b.attendees}`);
  }
  assert.equal(run.summary.checks.ok, true, "the engine's own check agrees");
}

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock }); await reset(db, clock); });

describe("US11 — optimization suggestions", () => {
  test("Scenario 1: forecast + next-week bookings exist; Generate → a list of suggestions, each with an expected utilisation gain, and the run is logged", async () => {
    await seedHistory(db, clock);                       // forecast input (US9) and occupancy (US10)
    const hall = await idOf("D113");                    // 120-seat lecture hall
    const b = await insert(hall, "student2", at(2, 10), at(2, 12), 6, "Pending", "Study group"); // 6 people in 120 seats
    const r = await api.optimize(await login("admin"), { horizon: "week", tz: TZ });
    assert.ok(r.id > 0 && r.status === "Open");
    assert.ok(r.suggestions.length >= 1, "at least one suggestion");
    for (const x of r.suggestions) {
      assert.equal(typeof x.gain, "number", "expected utilisation gain in percentage points");
      assert.ok(x.fitAfter >= x.fitBefore, "seat fit never gets worse");
      assert.ok(x.to && x.to.id && x.to.name && x.reasons.length >= 2);
    }
    const mine = r.suggestions.find(x => x.bookingId === b);
    assert.ok(mine, "the small group in the lecture hall is re-allocated");
    assert.equal(mine.kind, "move");
    assert.ok(mine.to.capacity < 120 && mine.to.capacity >= 6, `moved to a smaller room (${mine.to.name}, ${mine.to.capacity} seats)`);
    assert.ok(mine.gain > 0 && mine.fitAfter > mine.fitBefore);
    assert.ok(r.summary.after.seatUtilization > r.summary.before.seatUtilization, "utilisation after > before");
    // the run is logged with timestamp, user, horizon and parameters
    const [log] = await rows("SELECT * FROM optimization_runs");
    assert.deepEqual([log.username, log.horizon, new Date(log.ts).getTime()], ["admin", "week", START]);
    const params = typeof log.params === "string" ? JSON.parse(log.params) : log.params;
    assert.deepEqual([params.seed, params.horizon, params.from, params.to], [1, "week", "2026-10-06", "2026-10-12"]);
    assert.ok(params.inputs.forecastWeeks >= 1 && params.weights.fit === 55);
    assert.ok((await rows("SELECT 1 FROM audit_log WHERE action = 'Optimization run'")).length === 1);
    // nothing was changed in the bookings table
    assert.equal((await rows("SELECT facility_id FROM bookings WHERE id = $1", [b]))[0].facility_id, hall);
  });

  test("Scenario 2: a Confirmed booking stays untouched; its move is only a suggestion with a warning that needs explicit acceptance", async () => {
    const hall = await idOf("E213");
    const b = await insert(hall, "faculty", at(1, 14), at(1, 16), 5, "Approved", "Committee");
    const tok = await login("manager");
    const r = await api.optimize(tok, { horizon: "week", tz: TZ });
    const x = r.suggestions.find(y => y.bookingId === b);
    assert.ok(x, "a suggestion exists for the confirmed booking");
    assert.equal(x.confirmed, true);
    assert.match(x.warning, /Confirmed booking.*NOT changed automatically/);
    const same = (await rows("SELECT facility_id, status FROM bookings WHERE id = $1", [b]))[0];
    assert.deepEqual(same, { facility_id: hall, status: "Approved" }, "the engine did not change it");
    // accepting it without the explicit flag is refused …
    const e = await rejects(api.applyOptimization(tok, r.id, { ids: [x.id] }), "VALIDATION");
    assert.deepEqual(e.extra.confirmed, [x.id]);
    assert.equal((await rows("SELECT facility_id FROM bookings WHERE id = $1", [b]))[0].facility_id, hall, "still untouched");
    // … and "Accept all" over HTTP without the flag is refused as well
    const server = buildApp(createService({ db, now: () => clock })).listen(0), base = `http://127.0.0.1:${server.address().port}`;
    try {
      const res = await fetch(`${base}/api/optimization/runs/${r.id}/apply`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + tok }, body: JSON.stringify({ ids: r.suggestions.map(y => y.id) }) });
      assert.equal(res.status, 400);
    } finally { server.close(); }
    // explicit acceptance moves it, it stays Approved, and the change is logged
    const a = await api.applyOptimization(tok, r.id, { ids: [x.id], allowConfirmed: true });
    assert.deepEqual(a.applied.map(y => y.bookingId), [b]);
    const after = (await rows("SELECT facility_id, facility_name, status FROM bookings WHERE id = $1", [b]))[0];
    assert.deepEqual(after, { facility_id: x.to.id, facility_name: x.to.name, status: "Approved" });
    assert.ok((await rows("SELECT 1 FROM optimization_changes WHERE run_id = $1 AND booking_id = $2 AND result = 'applied' AND accepted_by = 'manager'", [r.id, b])).length === 1);
    assert.ok((await rows("SELECT 1 FROM audit_log WHERE action = 'Booking moved by optimization' AND detail LIKE $1", [b + "%"])).length === 1);
  });

  test("Scenario 3: in the finished plan no two bookings for the same room overlap and every capacity is respected", async () => {
    await seedHistory(db, clock);
    // five small groups at the same time in big rooms compete for the few small rooms that are free; two big groups must stay
    const halls = ["D113", "D213", "D313", "E113", "E213"], ids = [];
    for (const h of halls) ids.push(await insert(await idOf(h), "faculty2", at(1, 10), at(1, 12), 4, "Pending"));
    // most 12-seat meeting rooms are taken at that time, so the engine has to share the remaining ones without overlaps
    const meet = await rows("SELECT id FROM facilities WHERE type = 'Conference Room' AND status = 'Active' ORDER BY id");
    for (const m of meet.slice(0, meet.length - 2)) await insert(m.id, "timetable", at(1, 9), at(1, 13), 10, "Approved");
    await insert(await idOf("F113"), "faculty", at(1, 10), at(1, 12), 110, "Approved", "Big lecture"); // needs 120 seats: no smaller room fits
    const r = await api.optimize(await login("admin"), { horizon: "week", tz: TZ });
    await assertPlanValid(r);
    assert.ok(r.suggestions.length >= 2, "several small groups are moved");
    assert.ok(!r.suggestions.some(x => x.bookingId.startsWith("T-") && x.attendees === 110), "the 110-person lecture is not moved (capacity)");
    const targets = r.suggestions.map(x => x.to.id);
    assert.equal(new Set(targets).size, targets.length, "no two simultaneous bookings get the same room");
    assert.deepEqual(r.summary.checks, { ok: true, overlaps: [], overCapacity: [] });
    // apply everything: the database trigger would also refuse an overlap, so a clean apply proves the plan
    const a = await api.applyOptimization(await login("admin"), r.id, { ids: r.suggestions.map(x => x.id), allowConfirmed: true });
    assert.equal(a.skipped.length, 0, JSON.stringify(a.skipped));
    assert.equal(a.run.status, "Applied");
  });

  test("Rule: capacity is never ignored, and a request whose room is too small or under maintenance is placed in a fitting room (conflicts resolved)", async () => {
    const small = await idOf("H01"), maint = await idOf("I305");
    const tooBig = await insert(small, "admin", at(3, 16), at(3, 17), 25, "Pending", "Briefing");   // H01 seats 20
    const inMaint = await insert(maint, "manager", at(2, 9), at(2, 10), 4, "Pending", "Vendor");   // I305 is under maintenance
    const r = await api.optimize(await login("admin"), { horizon: "week", tz: TZ });
    assert.equal(r.summary.before.conflicts, 2);
    assert.equal(r.summary.after.conflicts, 0);
    for (const id of [tooBig, inMaint]) {
      const x = r.suggestions.find(y => y.bookingId === id);
      assert.equal(x.kind, "place");
      assert.equal(x.fitBefore, 0);
    }
    assert.ok(r.suggestions.find(y => y.bookingId === tooBig).to.capacity >= 25);
    for (const x of r.suggestions) assert.ok(x.to.capacity >= x.attendees, `${x.bookingId} fits ${x.to.name}`);
    assert.ok(r.suggestions.every(x => x.attendees <= x.to.capacity));
  });

  test("Rule: deterministic — the same input and seed give the same plan; bookings that already started or lie outside the horizon are never touched", async () => {
    await seedHistory(db, clock);
    await insert(await idOf("D113"), "student2", at(1, 10), at(1, 11), 3, "Pending");
    await insert(await idOf("D213"), "faculty", at(20, 10), at(20, 11), 3, "Pending");           // outside a "week" horizon
    const running = await insert(await idOf("E313"), "faculty2", at(0, 8), at(0, 10), 3, "Approved"); // started 08:00 today
    const tok = await login("admin");
    const a = await api.optimize(tok, { horizon: "week", seed: 7, tz: TZ }), b = await api.optimize(tok, { horizon: "week", seed: 7, tz: TZ });
    assert.deepEqual(a.suggestions, b.suggestions);
    assert.deepEqual(a.summary, b.summary);
    assert.equal(a.suggestions.length, 1);
    assert.ok(!a.suggestions.some(x => x.bookingId === running));
    assert.equal(a.params.seed, 7);
    const d = await api.optimize(tok, { horizon: "day", tz: TZ });
    assert.deepEqual([d.params.from, d.params.to], ["2026-10-06", "2026-10-06"], "day = the next opening day");
    assert.equal(d.suggestions.length, 1);
    const s = await api.optimize(tok, { horizon: "semester", tz: TZ });
    assert.ok(s.suggestions.length >= 2, "the semester horizon includes the booking in three weeks");
    assert.ok(new Date(s.to) > new Date(a.to));
    await rejects(api.optimize(tok, { horizon: "year" }), "VALIDATION");
    await rejects(api.optimize(tok, { horizon: "week", seed: "x" }), "VALIDATION");
  });

  test("Rule: Accept selected applies only those; stale suggestions are skipped; Discard leaves bookings alone; history lists every run", async () => {
    const b1 = await insert(await idOf("D113"), "student2", at(1, 10), at(1, 11), 3, "Pending");
    const b2 = await insert(await idOf("E113"), "faculty", at(2, 10), at(2, 11), 3, "Pending");
    const tok = await login("admin");
    const r = await api.optimize(tok, { horizon: "week", tz: TZ });
    const s1 = r.suggestions.find(x => x.bookingId === b1), s2 = r.suggestions.find(x => x.bookingId === b2);
    assert.ok(s1 && s2);
    await db.query("UPDATE bookings SET status = 'Cancelled' WHERE id = $1", [b2]);               // b2 changes after the run
    const a = await api.applyOptimization(tok, r.id, { ids: [s1.id, s2.id] });
    assert.deepEqual(a.applied.map(x => x.bookingId), [b1]);
    assert.deepEqual(a.skipped.map(x => [x.bookingId, x.reason]), [[b2, "The booking is now cancelled."]]);
    assert.equal((await rows("SELECT facility_id FROM bookings WHERE id = $1", [b1]))[0].facility_id, s1.to.id);
    assert.equal(a.run.status, "Partially applied");
    assert.equal(a.run.accepted, 1);
    // accepting the same suggestion twice does nothing
    assert.deepEqual((await api.applyOptimization(tok, r.id, { ids: [s1.id] })).skipped[0].reason, "Already applied.");
    // discard a fresh run
    const r2 = await api.optimize(tok, { horizon: "week", tz: TZ });
    const d = await api.discardOptimization(tok, r2.id);
    assert.equal(d.status, "Discarded");
    await rejects(api.applyOptimization(tok, r2.id, { ids: r2.suggestions.map(x => x.id) }), "VALIDATION");
    const hist = await api.optimizationRuns(tok);
    assert.deepEqual(hist.map(h => [h.id, h.status, h.accepted]), [[r2.id, "Discarded", 0], [r.id, "Partially applied", 1]]);
    assert.ok(hist.every(h => h.userName === "Saule A." && h.horizon === "week" && h.params.seed === 1 && typeof h.summary.before.seatUtilization === "number"));
    const full = await api.optimizationRun(tok, r.id);
    assert.equal(full.changes.filter(c => c.result === "applied").length, 1);
    await rejects(api.optimizationRun(tok, 999), "NOT_FOUND");
  });

  test("Rule: the demo seed gives the engine something to show (small groups in big rooms, a maintenance conflict, a capacity conflict)", async () => {
    await seedHistory(db, clock); await seedUpcoming(db, clock);
    const r = await api.optimize(await login("manager"), { horizon: "week", tz: TZ });
    assert.ok(r.suggestions.length >= 4);
    assert.ok(r.suggestions.some(x => x.kind === "place") && r.suggestions.some(x => x.confirmed) && r.suggestions.some(x => !x.confirmed));
    await assertPlanValid(r);
  });

  test("Rule: the engine's validator catches an overlapping or over-capacity plan", () => {
    const rooms = [{ id: "A", name: "A", type: "Classroom", building: "B", capacity: 10, status: "Active", equipment: [] }];
    const bookings = [{ id: "x", facilityId: "Z", start: 0, end: 10, attendees: 5 }, { id: "y", facilityId: "A", start: 5, end: 15, attendees: 20 }];
    const v = optimizer.validate({ rooms, bookings, suggestions: [{ bookingId: "x", to: { id: "A" } }, { bookingId: "y", to: { id: "A" } }] });
    assert.equal(v.ok, false);
    assert.equal(v.overlaps.length, 1);
    assert.equal(v.overCapacity.length, 1);
  });
});

describe("US11 — access control", () => {
  test("Faculty and Student get Access Denied; not logged in → Please log in", async () => {
    for (const u of ["faculty", "student"]) {
      const tok = await login(u);
      for (const p of [api.optimize(tok, {}), api.optimizationRuns(tok), api.optimizationRun(tok, 1), api.applyOptimization(tok, 1, { ids: ["S1"] }), api.discardOptimization(tok, 1)])
        assert.equal((await rejects(p, "ACCESS_DENIED")).message, "Access Denied");
    }
    await rejects(api.optimize(null, {}), "UNAUTH");
  });
  test("over HTTP: 403 for Student / Faculty, 401 without a token, 200 for Admin", async () => {
    const server = buildApp(createService({ db, now: () => clock })).listen(0), base = `http://127.0.0.1:${server.address().port}`;
    const httpLogin = async u => (await (await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: u, password: PW }) })).json()).token;
    try {
      for (const u of ["student", "faculty"]) {
        const tok = await httpLogin(u);
        const r = await fetch(base + "/api/optimization/runs", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + tok }, body: JSON.stringify({ horizon: "week" }) });
        assert.equal(r.status, 403);
        assert.equal((await fetch(base + "/api/optimization/runs", { headers: { authorization: "Bearer " + tok } })).status, 403);
      }
      assert.equal((await fetch(base + "/api/optimization/runs")).status, 401);
      const tok = await httpLogin("admin");
      const r = await fetch(base + "/api/optimization/runs", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + tok }, body: JSON.stringify({ horizon: "day", tz: TZ }) });
      assert.equal(r.status, 200);
      assert.equal((await r.json()).horizon, "day");
    } finally { server.close(); }
  });
});
