"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseSources } = require("../server/realSchedule");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD } = require("../server/sso");

test("real room CSVs map facilities and weekly slots through the academic year", () => {
  const result = parseSources(
    "Block,Floor,Classroom,Seats,Type,Equipment\nD,1,D101,30,classroom,whiteboard",
    "Classroom,Day,Hour\nD101,Tuesday,12:30-13:20",
    "2026-12-07", "2027-06-30"
  );
  assert.equal(result.rooms[0].name, "D101");
  assert.equal(result.rooms[0].capacity, 30);
  assert.deepEqual(result.slots[0], { key: "D101:2:750:800", room: "D101", weekday: 2, startMinute: 750, endMinute: 800, startDate: "2026-12-07", endDate: "2027-06-30" });
  assert.equal(result.errors.length, 0);
});

test("import is idempotent and recurring slots block search and appear in occupancy", async () => {
  const db = await connect({ url: "", memory: true }); await migrate(db);
  const clock = new Date(2026, 9, 5, 8).getTime(); await reset(db, clock);
  const csvRooms = "Block,Floor,Classroom,Seats,Type,Equipment\nD,1,D101,30,classroom,whiteboard";
  const csvOccupied = "Classroom,Day,Hour\nD101,Tuesday,12:30-13:20";
  const { importSources } = require("../server/realSchedule");
  await importSources(db, csvRooms, csvOccupied, "2026-10-05", "2027-06-30");
  await importSources(db, csvRooms, csvOccupied, "2026-10-05", "2027-06-30");
  assert.equal((await db.query("SELECT count(1)::int n FROM recurring_room_schedule")).rows[0].n, 1);
  const api = createService({ db, now: () => clock, timeZone: "UTC" });
  const student = (await api.login("student", DEMO_PASSWORD)).token;
  const admin = (await api.login("admin", DEMO_PASSWORD)).token;
  const start = weekdayAt(clock, 1, 12, 30), end = weekdayAt(clock, 1, 13, 20);
  assert.ok(!(await api.search(student, { start: start.toISOString(), end: end.toISOString() })).results.some(r => r.name === "D101"));
  const report = await api.occupancy(admin, { from: "2026-10-06", to: "2026-10-06", tz: 0 });
  assert.ok(report.rooms.some(r => r.name === "D101" && r.hours > 0));
  const facility = (await db.query("SELECT id FROM facilities WHERE name='D101'")).rows[0];
  const calendar = await api.roomCalendar(student, facility.id, { from: start.toISOString(), to: end.toISOString() });
  assert.ok(calendar.events.some(e => e.protected && e.title === "D101:2:750:800"));
  await assert.rejects(api.createBooking(student, { facilityId: facility.id, start: start.toISOString(), end: end.toISOString(), purpose: "Study", attendees: 2 }), e => e.code === "CONFLICT");
  await db.close();
});
