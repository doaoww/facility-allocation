/* US14 — Equipment & Amenities Filtering. The four QA scenarios plus the rules of the story:
   structured catalogue (id + name), many-to-many links, AND logic in search and recommendations, staff-only editing,
   no stale results, and the migration of databases that still key equipment by name.
   Runs against PGlite in memory, like the other suites. */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
let db, api, clock;
const at = (days, hh, mm) => weekdayAt(clock, days, hh, mm).toISOString();
const login = async u => (await api.login(u, PW)).token;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
const eqId = async name => (await rows("SELECT id FROM equipment WHERE name = $1", [name]))[0].id;
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
const room = { name: "E120 Classroom", type: "Classroom", capacity: "40", building: "Block E", floor: "1", status: "Active" };

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock }); await reset(db, clock); });

describe("US14 — QA scenarios", () => {
  test("Scenario 1: selecting Projector returns only rooms that have a projector", async () => {
    const t = await login("student"), projector = await eqId("Projector");
    const all = (await api.search(t, {})).results;
    const { results } = await api.search(t, { equipment: [projector] });
    assert.ok(results.length > 0 && results.length < all.length, "the filter narrows the list");
    assert.ok(results.every(f => f.equipment.includes("Projector") && f.equipmentIds.includes(projector)));
    assert.equal(results.length, all.filter(f => f.equipment.includes("Projector")).length, "and no room with a projector is left out");
  });

  test("Scenario 2: Projector + Whiteboard returns only rooms with BOTH (AND logic), in search and in recommendations", async () => {
    const t = await login("faculty"), ids = [await eqId("Projector"), await eqId("Video conferencing")];
    const all = (await api.search(t, {})).results;
    const one = all.filter(f => f.equipment.includes("Projector") !== f.equipment.includes("Video conferencing"));
    assert.ok(one.length > 0, "the catalogue has rooms with only one of the two");
    const { results } = await api.search(t, { equipment: ids });
    assert.ok(results.length > 0);
    assert.ok(results.every(f => f.equipment.includes("Projector") && f.equipment.includes("Video conferencing")));
    assert.ok(!results.some(f => one.some(o => o.id === f.id)), "rooms with just one item are not returned");
    assert.equal(results.length, all.filter(f => f.equipment.includes("Projector") && f.equipment.includes("Video conferencing")).length);
    // the query string form used by the browser (ids joined by commas) gives the same result
    assert.equal((await api.search(t, { equipment: ids.join(",") })).results.length, results.length);

    const pw = [await eqId("Projector"), await eqId("Whiteboard")];
    const both = (await api.search(t, { equipment: pw })).results;
    assert.ok(both.length > 0 && both.every(f => f.equipment.includes("Projector") && f.equipment.includes("Whiteboard")));

    const rec = await api.recommend(t, { capacity: 20, equipment: ids, start: at(2, 10), end: at(2, 11) });
    assert.ok(rec.results.length > 0);
    assert.ok(rec.results.every(f => f.equipment.includes("Projector") && f.equipment.includes("Video conferencing")), "the recommendation engine uses the same AND filter");
    assert.ok(rec.results[0].reasons.some(x => x === "Has Projector, Video conferencing"));
  });

  test("Scenario 3: a facility with 3 registered items lists exactly those 3 on its detail (and booking) data", async () => {
    const admin = await login("admin"), t = await login("student");
    const want = ["Projector", "Microphone", "Smart display"];
    const f = await api.saveFacility(admin, { ...room, equipment: await Promise.all(want.map(eqId)) });
    const detail = await api.facility(t, f.id);
    assert.equal(detail.equipment.length, 3);
    assert.deepEqual([...detail.equipment].sort(), [...want].sort());
    assert.equal((await rows("SELECT count(*)::int AS n FROM facility_equipment WHERE facility_id = $1", [f.id]))[0].n, 3);
    // the booking page builds its room list from the search feed: same three items, nothing extra
    const listed = (await api.search(t, {})).results.find(x => x.id === f.id);
    assert.deepEqual(listed.equipment, detail.equipment);
    // the room calendar header shows the same list
    const cal = await api.roomCalendar(t, f.id, { from: at(0, 0), to: at(5, 0) });
    assert.deepEqual(cal.facility.equipment, detail.equipment);
  });

  test("Scenario 4: newly added equipment appears in the filter options and can be filtered on", async () => {
    const mgr = await login("manager"), t = await login("student");
    assert.ok(!(await api.filterOptions(t)).equipment.some(e => e.name === "Document camera"));
    const item = await api.saveEquipment(mgr, { name: "Document camera" });
    assert.ok(Number.isInteger(item.id) && item.name === "Document camera" && item.facilities === 0);
    const options = (await api.filterOptions(t)).equipment;
    assert.deepEqual(options.find(e => e.name === "Document camera"), { id: item.id, name: "Document camera" });
    assert.equal(options[options.length - 1].id, item.id, "new items go to the end of the list");
    assert.equal((await api.search(t, { equipment: [item.id] })).results.length, 0, "no room has it yet");
  });
});

describe("US14 — rules", () => {
  test("the catalogue is structured: every item has an id and a name, and links are many-to-many by id", async () => {
    const t = await login("student");
    const cat = await api.listEquipment(t);
    assert.ok(cat.length >= 8 && cat.every(e => Number.isInteger(e.id) && e.name && Number.isInteger(e.facilities)));
    assert.equal(new Set(cat.map(e => e.id)).size, cat.length);
    const cols = (await rows("SELECT column_name FROM information_schema.columns WHERE table_name = 'facility_equipment' ORDER BY 1")).map(r => r.column_name);
    assert.deepEqual(cols, ["equipment_id", "facility_id"]);
    const projector = cat.find(e => e.name === "Projector");
    assert.equal(projector.facilities, (await api.search(t, { equipment: ["Projector"] })).results.length, "filtering by name still works and matches the link count");
  });

  test("adding or removing equipment on a facility is reflected in the very next search", async () => {
    const mgr = await login("manager"), t = await login("student");
    const hood = await eqId("Fume hood"), id = await idOf("H01");
    const before = (await api.search(t, { equipment: [hood] })).results;
    assert.ok(!before.some(f => f.id === id));
    const h01 = (await api.listFacilities(mgr)).find(f => f.id === id);
    await api.saveFacility(mgr, { ...h01, equipment: [...h01.equipmentIds, hood] });
    const after = (await api.search(t, { equipment: [hood] })).results;
    assert.equal(after.length, before.length + 1);
    assert.ok(after.some(f => f.id === id), "the room appears as soon as the item is added");
    assert.ok((await api.facility(t, id)).equipment.includes("Fume hood"));
    await api.saveFacility(mgr, { ...h01, equipment: h01.equipmentIds });
    assert.ok(!(await api.search(t, { equipment: [hood] })).results.some(f => f.id === id), "and disappears as soon as it is removed");
    assert.ok(!(await api.facility(t, id)).equipment.includes("Fume hood"), "a removed item is never shown as present");
  });

  test("an item that is not in the catalogue never matches a room", async () => {
    const t = await login("student");
    const r = await api.search(t, { equipment: ["Jacuzzi"] });
    assert.equal(r.results.length, 0);
    assert.ok(r.suggestions.some(s => s.label === 'Remove "Jacuzzi"'));
    assert.equal((await api.search(t, { equipment: [999999] })).results.length, 0);
    const rec = await api.recommend(t, { capacity: 5, equipment: ["Projector", "Jacuzzi"], start: at(2, 10), end: at(2, 11) });
    assert.equal(rec.results.length, 0, "a recommendation never pretends a room has the missing item");
  });

  test("a booking without a chosen room gets a room that has ALL the requested equipment", async () => {
    const t = await login("faculty"), ids = [await eqId("Lab instruments"), await eqId("Fume hood")];
    const b = await api.createBooking(t, { start: at(2, 9), end: at(2, 10), purpose: "Chemistry practical", attendees: 12, equipment: ids });
    const f = await api.facility(t, b.facilityId);
    assert.ok(f.equipment.includes("Lab instruments") && f.equipment.includes("Fume hood"), f.name);
  });

  test("only Admin and Facility Manager can edit the catalogue or a facility's equipment", async () => {
    const admin = await login("admin");
    for (const u of ["student", "faculty"]) {
      const t = await login(u);
      await rejects(api.saveEquipment(t, { name: "Laser pointer" }), "ACCESS_DENIED");
      await rejects(api.saveEquipment(t, { id: await eqId("Projector"), name: "Beamer" }), "ACCESS_DENIED");
      await rejects(api.deleteEquipment(t, await eqId("Projector"), { force: true }), "ACCESS_DENIED");
      await rejects(api.saveFacility(t, { ...room, id: await idOf("H01"), equipment: [] }), "ACCESS_DENIED");
      assert.ok((await api.listEquipment(t)).length > 0, "everyone can read the catalogue");
    }
    assert.equal((await rows("SELECT count(*)::int AS n FROM equipment WHERE name IN ('Laser pointer', 'Beamer')"))[0].n, 0);
    assert.equal((await api.saveEquipment(admin, { name: "Laser pointer" })).name, "Laser pointer");
    assert.equal((await api.saveEquipment(await login("manager"), { name: "Flip chart" })).name, "Flip chart");
  });

  test("catalogue editing: names are unique, renaming keeps the links, removal of a used item must be forced", async () => {
    const admin = await login("admin"), t = await login("student");
    await rejects(api.saveEquipment(admin, { name: "  " }), "VALIDATION");
    await rejects(api.saveEquipment(admin, { name: "projector" }), "VALIDATION");
    await rejects(api.saveEquipment(admin, { id: 999999, name: "Ghost" }), "NOT_FOUND");
    const pid = await eqId("Projector"), n = (await api.search(t, { equipment: [pid] })).results.length;
    const renamed = await api.saveEquipment(admin, { id: pid, name: "Laser projector" });
    assert.equal(renamed.id, pid);
    const again = (await api.search(t, { equipment: [pid] })).results;
    assert.equal(again.length, n, "the same rooms still have the item");
    assert.ok(again.every(f => f.equipment.includes("Laser projector") && !f.equipment.includes("Projector")));
    const e = await rejects(api.deleteEquipment(admin, pid), "IN_USE");
    assert.equal(e.extra.facilities.length, n);
    const gone = await api.deleteEquipment(admin, pid, { force: true });
    assert.equal(gone.facilities, n);
    assert.ok(!(await api.filterOptions(t)).equipment.some(x => x.id === pid), "the removed item leaves the filter options");
    assert.ok((await api.search(t, {})).results.every(f => !f.equipment.includes("Laser projector")), "and no room lists it any more");
    const actions = (await rows("SELECT action FROM audit_log")).map(r => r.action);
    assert.ok(actions.includes("Equipment renamed") && actions.includes("Equipment removed"));
  });

  test("HTTP: catalogue endpoints enforce the role; a Student gets 403", async () => {
    const server = buildApp(api, { demo: false }).listen(0);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const call = (method, path, token, body) => fetch(base + path, { method, headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: body ? JSON.stringify(body) : undefined });
      const student = await login("student"), mgr = await login("manager");
      assert.equal((await call("POST", "/api/equipment", student, { name: "Laser pointer" })).status, 403);
      assert.equal((await call("DELETE", "/api/equipment/1?force=1", student)).status, 403);
      assert.equal((await call("GET", "/api/equipment", student)).status, 200);
      const made = await call("POST", "/api/equipment", mgr, { name: "Laser pointer" });
      assert.equal(made.status, 200);
      const item = await made.json();
      const opts = await (await call("GET", "/api/search/options", student)).json();
      assert.ok(opts.equipment.some(e => e.id === item.id && e.name === "Laser pointer"));
      const found = await (await call("GET", `/api/search?equipment=${await eqId("Projector")},${await eqId("Whiteboard")}`, student)).json();
      assert.ok(found.results.length > 0 && found.results.every(f => f.equipment.includes("Projector") && f.equipment.includes("Whiteboard")));
      assert.equal((await call("DELETE", `/api/equipment/${await eqId("Projector")}`, mgr)).status, 409, "in use: blocked without force");
    } finally { server.close(); }
  });
});

describe("US14 — migration of the old name-keyed tables", () => {
  test("existing equipment and facility links survive the move to ids, and running the schema again changes nothing", async () => {
    const old = await connect({ url: "", memory: true });
    try {
      // the tables exactly as schema.sql created them before US14
      await old.exec(`
        CREATE TABLE facilities (id text PRIMARY KEY, name text NOT NULL, type text NOT NULL, capacity int NOT NULL, building text NOT NULL,
          floor int NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'Active', created_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE equipment (name text PRIMARY KEY, sort_order int NOT NULL);
        CREATE TABLE facility_equipment (facility_id text NOT NULL REFERENCES facilities(id) ON DELETE CASCADE, equipment text NOT NULL REFERENCES equipment(name), PRIMARY KEY (facility_id, equipment));
        CREATE INDEX facility_equipment_eq_idx ON facility_equipment (equipment);
        INSERT INTO facilities (id, name, type, capacity, building) VALUES ('F-001', 'A1', 'Classroom', 30, 'Block A'), ('F-002', 'A2', 'Classroom', 20, 'Block A');
        INSERT INTO equipment VALUES ('Projector', 0), ('Whiteboard', 1), ('Microphone', 2);
        INSERT INTO facility_equipment VALUES ('F-001', 'Projector'), ('F-001', 'Whiteboard'), ('F-002', 'Whiteboard');`);
      await migrate(old);
      await migrate(old);
      const q = (sql, p) => old.query(sql, p).then(r => r.rows);
      const eq = await q("SELECT id, name FROM equipment ORDER BY sort_order");
      assert.deepEqual(eq.map(e => e.name), ["Projector", "Whiteboard", "Microphone"]);
      assert.ok(eq.every(e => Number.isInteger(e.id)) && new Set(eq.map(e => e.id)).size === 3);
      const links = await q("SELECT fe.facility_id, e.name FROM facility_equipment fe JOIN equipment e ON e.id = fe.equipment_id ORDER BY 1, 2");
      assert.deepEqual(links.map(l => `${l.facility_id}:${l.name}`), ["F-001:Projector", "F-001:Whiteboard", "F-002:Whiteboard"]);
      // the new id column keeps counting, names stay unique, and links are removed with their item
      const [added] = await q("INSERT INTO equipment (name) VALUES ('Smart display') RETURNING id");
      assert.ok(!eq.some(e => e.id === added.id));
      await assert.rejects(old.query("INSERT INTO equipment (name) VALUES ('projector')"));
      await old.query("DELETE FROM equipment WHERE name = 'Whiteboard'");
      assert.equal((await q("SELECT count(*)::int AS n FROM facility_equipment"))[0].n, 1);
    } finally { await old.close(); }
  });
});
