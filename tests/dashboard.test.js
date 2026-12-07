/* US15 — Admin Analytics Dashboard. The four QA scenarios plus the rules of the story: every figure follows the one
   date range, an empty period shows 0 % / empty states, forecast vs actual never invents numbers, access is limited to
   Admin and Facility Manager on the API, and a one-month range loads well within 3 seconds.
   Figures are checked against direct queries on the bookings table. PGlite in memory. */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, seedHistory, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const analytics = require("../server/analytics");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
let db, api, clock;
const at = (days, hh, mm) => weekdayAt(clock, days, hh, mm).toISOString();
const login = async u => (await api.login(u, PW)).token;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
const SEP = { from: "2026-09-01", to: "2026-09-30" }, OCT = { from: "2026-10-01", to: "2026-10-05" };
const bounds = r => [new Date(+r.from.slice(0, 4), +r.from.slice(5, 7) - 1, +r.from.slice(8)), new Date(+r.to.slice(0, 4), +r.to.slice(5, 7) - 1, +r.to.slice(8) + 1)]; // local [from, to)
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ""} ${a} vs ${b}`);

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
/* demo catalogue + 13 weeks of booking history before the test clock */
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock }); await reset(db, clock); await seedHistory(db, clock); });

describe("US15 — QA scenarios", () => {
  test("Scenario 1: the admin sees utilisation, pending count, top rooms and peak hours, all accurate for the period", async () => {
    const admin = await login("admin");
    const r = await api.analytics(admin, SEP);
    assert.deepEqual([r.from, r.to], [SEP.from, SEP.to]);
    const [lo, hi] = bounds(SEP);

    // utilisation: the US10 calculation, and the same figure worked out from the bookings table
    const occ = await api.occupancy(admin, SEP);
    assert.equal(r.kpis.utilization, occ.overall.utilization);
    const [{ h }] = await rows(`SELECT coalesce(sum(extract(epoch FROM b.end_ts - b.start_ts)) / 3600.0, 0)::float8 AS h FROM bookings b JOIN facilities f ON f.id = b.facility_id
                               WHERE b.status = 'Approved' AND f.status = 'Active' AND b.start_ts >= $1 AND b.start_ts < $2`, [lo, hi]);
    const [{ n: activeRooms }] = await rows("SELECT count(*)::int AS n FROM facilities WHERE status = 'Active'");
    near(r.kpis.bookedHours, h, 0.01, "booked hours");
    assert.equal(r.kpis.availableHours, activeRooms * 22 * 12, "22 weekdays in September × 12 opening hours × rooms in service");
    near(r.kpis.utilization, h / (activeRooms * 22 * 12) * 100, 0.06, "utilisation %");
    assert.ok(r.kpis.utilization > 5 && r.kpis.utilization < 100);

    // number of bookings in the period, by status
    const [c] = await rows(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'Approved')::int AS approved, count(*) FILTER (WHERE status = 'Rejected')::int AS rejected
                            FROM bookings WHERE start_ts >= $1 AND start_ts < $2`, [lo, hi]);
    assert.deepEqual([r.kpis.bookings.total, r.kpis.bookings.approved, r.kpis.bookings.rejected], [c.total, c.approved, c.rejected]);
    assert.ok(c.total > 1000);

    // top 10 most requested rooms
    const top = await rows(`SELECT facility_name AS name, count(*)::int AS n FROM bookings WHERE start_ts >= $1 AND start_ts < $2 AND status <> 'Cancelled' GROUP BY 1 ORDER BY 2 DESC`, [lo, hi]);
    assert.equal(r.topRooms.length, 10);
    assert.deepEqual(r.topRooms.map(x => x.requests), top.slice(0, 10).map(x => x.n));
    assert.equal(r.topRooms[0].requests, top[0].n);
    for (const x of r.topRooms) assert.equal(x.requests, top.find(t => t.name === x.name).n, x.name);

    // peak demand hours: the US10 per-hour figures, plus the number of requests starting in each hour
    assert.deepEqual(r.peakHour, occ.peakHour);
    assert.deepEqual(r.hours.map(x => [x.hour, x.utilization]), occ.hours.map(x => [x.hour, x.utilization]));
    assert.equal(r.hours.length, 12);
    assert.equal(r.hours.reduce((t, x) => t + x.requests, 0), c.total, "every request is counted in the hour it starts");
    const by10 = (await rows("SELECT start_ts FROM bookings WHERE start_ts >= $1 AND start_ts < $2", [lo, hi])).filter(b => new Date(b.start_ts).getHours() === 10).length;
    assert.equal(r.hours.find(x => x.hour === 10).requests, by10);
    assert.equal(r.heatmap.length, 5);

    // pending approvals
    assert.equal(r.kpis.pending.total, (await rows("SELECT count(*)::int AS n FROM bookings WHERE status = 'Pending'"))[0].n);
  });

  test("Scenario 2: changing the date range to the previous month refreshes ALL cards and charts", async () => {
    const mgr = await login("manager");
    const now = await api.analytics(mgr, OCT), prev = await api.analytics(mgr, SEP);
    for (const [r, range] of [[now, OCT], [prev, SEP]]) {
      const [lo, hi] = bounds(range);
      assert.equal(r.kpis.bookings.total, (await rows("SELECT count(*)::int AS n FROM bookings WHERE start_ts >= $1 AND start_ts < $2", [lo, hi]))[0].n);
      assert.equal(r.kpis.utilization, (await api.occupancy(mgr, range)).overall.utilization);
      assert.equal(r.kpis.pending.inPeriod, (await rows("SELECT count(*)::int AS n FROM bookings WHERE status = 'Pending' AND start_ts >= $1 AND start_ts < $2", [lo, hi]))[0].n);
      const sunday = w => analytics.dayStr(analytics.dayFromStr(w.start) + 6);
      assert.ok(r.forecast.weeks.length > 0 && r.forecast.weeks.every(w => w.start <= range.to && sunday(w) >= range.from), "the forecast weeks are the weeks of the period");
    }
    assert.notEqual(prev.kpis.bookings.total, now.kpis.bookings.total);
    assert.notEqual(prev.kpis.utilization, now.kpis.utilization);
    assert.notEqual(prev.kpis.bookedHours, now.kpis.bookedHours);
    assert.notEqual(prev.kpis.availableHours, now.kpis.availableHours);
    assert.notDeepEqual(prev.topRooms.map(x => x.requests), now.topRooms.map(x => x.requests));
    assert.notDeepEqual(prev.hours, now.hours);
    assert.notDeepEqual(prev.heatmap, now.heatmap);
    assert.notDeepEqual(prev.forecast.weeks.map(w => w.start), now.forecast.weeks.map(w => w.start));
    assert.equal(prev.openDays, 22);
    assert.equal(now.openDays, 3, "1, 2 and 5 October are weekdays");
  });

  test("Scenario 3: a Student (or Faculty) opening the dashboard gets Access Denied, on the API too", async () => {
    for (const u of ["student", "faculty"]) {
      const e = await rejects(api.analytics(await login(u), SEP), "ACCESS_DENIED");
      assert.equal(e.message, "Access Denied");
    }
    await rejects(api.analytics(null, SEP), "UNAUTH");
    assert.ok((await api.analytics(await login("manager"), SEP)).kpis);
    assert.ok((await api.analytics(await login("admin"), SEP)).kpis);

    const server = buildApp(api, { demo: false }).listen(0);
    try {
      const get = t => fetch(`http://127.0.0.1:${server.address().port}/api/analytics?from=${SEP.from}&to=${SEP.to}`, { headers: t ? { authorization: "Bearer " + t } : {} });
      const denied = await get(await login("student"));
      assert.equal(denied.status, 403);
      assert.deepEqual(await denied.json(), { code: "ACCESS_DENIED", message: "Access Denied" });
      assert.equal((await get(null)).status, 401);
      const ok = await get(await login("admin"));
      assert.equal(ok.status, 200);
      assert.equal((await ok.json()).from, SEP.from);
    } finally { server.close(); }
  });

  test("Scenario 4: the pending count equals the actual number of Pending bookings in the database", async () => {
    const admin = await login("admin"), student = await login("student2"), mgr = await login("manager");
    const dbCount = async () => (await rows("SELECT count(*)::int AS n FROM bookings WHERE status = 'Pending'"))[0].n;
    const shown = async () => (await api.analytics(admin, {})).kpis.pending;
    const n0 = await dbCount();
    assert.equal((await shown()).total, n0);
    assert.ok(n0 >= 1, "the demo data has a pending request");

    const a = await api.createBooking(student, { facilityId: await idOf("D101"), start: at(2, 9), end: at(2, 10), purpose: "Study group", attendees: 6 });
    const b = await api.createBooking(student, { facilityId: await idOf("D102"), start: at(3, 9), end: at(3, 10), purpose: "Reading group", attendees: 6 });
    assert.equal((await shown()).total, n0 + 2);
    assert.equal(await dbCount(), n0 + 2);
    await api.decideBooking(mgr, a.id, "Approved");
    assert.equal((await shown()).total, n0 + 1, "an approved request is no longer pending");
    await api.cancelBooking(student, b.id);
    assert.deepEqual((await shown()).total, n0);
    assert.equal((await shown()).total, await dbCount());
    // the period part of the card: pending requests whose booking starts in the selected range
    const wide = await api.analytics(admin, { from: "2026-10-01", to: "2026-10-31" });
    assert.equal(wide.kpis.pending.inPeriod, n0);
    assert.equal((await api.analytics(admin, SEP)).kpis.pending.inPeriod, 0);
    assert.equal(wide.kpis.pending.open, (await api.pendingBookings(admin)).length, "matches the approval queue");
  });
});

describe("US15 — rules", () => {
  test("a period with no bookings shows 0 % and empty states, never high utilisation or made-up figures", async () => {
    const admin = await login("admin");
    const r = await api.analytics(admin, { from: "2025-03-01", to: "2025-03-31" });
    assert.equal(r.kpis.utilization, 0);
    assert.equal(r.kpis.bookedHours, 0);
    assert.ok(r.kpis.availableHours > 0);
    assert.deepEqual(r.kpis.bookings, { total: 0, approved: 0, pending: 0, rejected: 0, cancelled: 0, changes: 0 });
    assert.deepEqual(r.topRooms, []);
    assert.equal(r.peakHour, null);
    assert.equal(r.peakRequests, null);
    assert.ok(r.hours.every(h => h.utilization === 0 && h.requests === 0));
    assert.ok(r.heatmap.every(d => d.hours.every(h => !h.utilization)));
    assert.equal(r.forecast.sufficient, false);
    assert.equal(r.forecast.accuracy, null);
    assert.ok(r.forecast.weeks.length > 0 && r.forecast.weeks.every(w => w.status === "insufficient" && w.forecast === undefined && w.actual === undefined));
    // a weekend has no opening hours at all: still 0 %, not a division error
    const weekend = await api.analytics(admin, { from: "2026-09-05", to: "2026-09-06" });
    assert.deepEqual([weekend.kpis.utilization, weekend.kpis.availableHours, weekend.openDays], [0, 0, 0]);
  });

  test("the default period is the current month to date; invalid ranges are rejected", async () => {
    const admin = await login("admin");
    const r = await api.analytics(admin, {});
    assert.deepEqual([r.from, r.to], ["2026-10-01", "2026-10-05"]);
    assert.equal(r.days, 5);
    const week = await api.analytics(admin, { from: "2026-09-29", to: "2026-10-05" });
    assert.equal(week.days, 7);
    await rejects(api.analytics(admin, { from: "2026-10-05", to: "2026-10-01" }), "VALIDATION");
    await rejects(api.analytics(admin, { from: "2024-01-01", to: "2026-10-01" }), "VALIDATION");
    await rejects(api.analytics(admin, { from: "yesterday", to: "2026-10-01" }), "VALIDATION");
  });

  test("forecast vs actual reuses the US9 forecast: finished weeks with enough history are compared, others are not", async () => {
    const admin = await login("admin");
    const r = await api.analytics(admin, SEP), F = r.forecast;
    assert.equal(F.sufficient, true);
    const done = F.weeks.filter(w => w.status === "compared");
    assert.ok(done.length >= 3, "September weeks are over and have history");
    for (const w of done) {
      const [y, m, d] = w.start.split("-").map(Number);
      const [{ h }] = await rows(`SELECT coalesce(sum(extract(epoch FROM end_ts - start_ts)) / 3600.0, 0)::float8 AS h FROM bookings b JOIN facilities f ON f.id = b.facility_id
                                 WHERE b.status <> 'Cancelled' AND f.status = 'Active' AND b.start_ts >= $1 AND b.start_ts < $2`, [new Date(y, m - 1, d), new Date(y, m - 1, d + 7)]);
      near(w.actual, h, 0.06, `actual hours of the week of ${w.start}`);
      assert.ok(w.forecast > 0 && w.low <= w.forecast && w.forecast <= w.high);
      assert.equal(w.error, Math.round((w.forecast - w.actual) * 10) / 10);
    }
    const sumA = done.reduce((t, w) => t + w.actual, 0), sumE = done.reduce((t, w) => t + Math.abs(w.error), 0);
    near(F.accuracy, Math.max(0, 100 - sumE / sumA * 100), 0.06, "accuracy");
    assert.ok(F.accuracy > 0 && F.accuracy <= 100);
    // the week of "today" is still running: no actual figure yet
    const cur = (await api.analytics(admin, { from: "2026-10-05", to: "2026-10-05" })).forecast;
    assert.deepEqual(cur.weeks.map(w => w.status), ["open"]);
    assert.equal(cur.sufficient, false);
    // the first weeks of the history have nothing before them to forecast from
    const early = (await api.analytics(admin, { from: "2026-07-06", to: "2026-07-19" })).forecast;
    assert.ok(early.weeks.every(w => w.status === "insufficient"));
    assert.equal(early.accuracy, null);
  });

  test("forecastAccuracy (pure): steady demand is forecast closely; too little history gives no number", () => {
    const tz = 0, DAY = analytics.DAY, monday = analytics.dayFromStr("2026-06-01"), rooms = [{ id: "A", type: "Classroom" }, { id: "B", type: "Classroom" }];
    const demand = [];
    for (let w = 0; w < 16; w++) for (let d = 0; d < 5; d++)
      demand.push({ type: "Classroom", start: (monday + 7 * w + d) * DAY + 9 * 3600e3, hours: 8, created: (monday + 7 * w + d - 30) * DAY });
    const args = { rooms, demand, calendar: [], terms: [], tz, nowMs: (monday + 7 * 16) * DAY + 3600e3 };
    const late = analytics.forecastAccuracy({ ...args, fromDay: monday + 7 * 14, toDay: monday + 7 * 15 + 6 });
    assert.deepEqual(late.weeks.map(w => w.status), ["compared", "compared"]);
    assert.ok(late.weeks.every(w => w.actual === 40 && Math.abs(w.forecast - 40) < 0.5 && w.withinRange), JSON.stringify(late.weeks));
    assert.ok(late.accuracy > 98);
    const early = analytics.forecastAccuracy({ ...args, fromDay: monday + 7 * 2, toDay: monday + 7 * 3 + 6 });
    assert.deepEqual(early.weeks.map(w => w.status), ["insufficient", "insufficient"]);
    assert.deepEqual([early.sufficient, early.accuracy, early.compared], [false, null, 0]);
    const running = analytics.forecastAccuracy({ ...args, fromDay: monday + 7 * 16, toDay: monday + 7 * 16 + 6 });
    assert.deepEqual(running.weeks.map(w => w.status), ["open"]);
  });

  test("performance: a one-month range loads in well under 3 seconds", async () => {
    const admin = await login("admin");
    const t0 = Date.now(), r = await api.analytics(admin, SEP), ms = Date.now() - t0;
    assert.ok(r.kpis.bookings.total > 1000, "a realistic month of data");
    assert.ok(ms < 3000, `took ${ms} ms`);
    assert.ok(r.ms <= ms + 5);
  });
});
