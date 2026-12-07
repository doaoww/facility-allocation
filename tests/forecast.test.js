/* Tests for User Story 9 — Demand Forecasting, per-room forecast shown on the Forecast page.  Run:  npm test */
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, seedHistory } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
const TZ = new Date(START).getTimezoneOffset();
let db, api;
const login = async u => (await api.login(u, PW)).token;

before(async () => {
  db = await connect({ url: "", memory: true }); await migrate(db);
  await reset(db, START); await seedHistory(db, START);
  api = createService({ db, now: () => START });
});
after(async () => { await db.close(); });

describe("US9 — per-room demand forecast", () => {
  test("every Active room gets a forecast for each week, with an 80% range around the prediction", async () => {
    const r = await api.forecast(await login("manager"), { weeks: 8, tz: TZ });
    const active = (await db.query("SELECT id FROM facilities WHERE status = 'Active'")).rows.map(x => x.id).sort();
    assert.deepEqual(r.rooms.map(x => x.id).sort(), active, "Active rooms only (I305 is under maintenance)");
    assert.equal(r.method.band, "80%");
    for (const x of r.rooms) {
      assert.equal(x.weeks.length, 8);
      x.weeks.forEach((c, i) => {
        assert.equal(c.start, r.weeks[i].start);
        assert.equal(c.capacity, 60, "5 days × 12 opening hours");
        assert.ok(c.booked <= c.low + 0.05 && c.low <= c.hours + 0.05 && c.hours <= c.high + 0.05 && c.high <= 60, `${x.name} ${c.start}: booked ≤ low ≤ predicted ≤ high ≤ 60`);
        assert.ok(c.lowUtilization <= c.utilization && c.utilization <= c.highUtilization);
      });
    }
  });

  test("rooms are flagged below 25% (under-used) and above 85% (over-used) predicted utilisation", async () => {
    const r = await api.forecast(await login("admin"), { weeks: 4, tz: TZ });
    assert.deepEqual(r.method.thresholds, { under: 25, over: 85 });
    const cells = r.rooms.flatMap(x => x.weeks);
    for (const c of cells) assert.equal(c.flag, c.utilization < 25 ? "under" : c.utilization > 85 ? "over" : null, `${c.utilization}%`);
    assert.ok(cells.some(c => c.flag === "under"), "the demo data has quiet rooms");
  });

  test("Faculty and Student get Access Denied", async () => {
    for (const u of ["faculty", "student"]) await assert.rejects(api.forecast(await login(u), {}), { code: "ACCESS_DENIED", message: "Access Denied" });
  });
});
