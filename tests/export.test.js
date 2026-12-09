/* US19 — Export & Share Schedules / Reports. The three QA scenarios plus the rules of the story: the personal schedule
   is exported for a selectable date range, the admin reports as CSV and PDF, every PDF page carries the university logo
   and the generation timestamp, CSV is UTF-8 with one header row, exports follow the role rules of the live pages and
   every export is written to the audit log. PDFs are read as text (their content streams are not compressed).
   PGlite in memory.  Run:  npm test */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, seedHistory, weekdayAt } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");
const { LOGO_TAG, encode } = require("../server/pdf");
const exportsLib = require("../server/exports");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
const TZ = new Date(START).getTimezoneOffset();
const OCT = { from: "2026-10-01", to: "2026-10-31", tz: TZ }, SEP = { from: "2026-09-01", to: "2026-09-30", tz: TZ };
let db, api, clock;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
const login = async u => (await api.login(u, PW)).token;
let seq = 0;
const insert = (facilityId, user, start, end, status, purpose) => db.query(
  `INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status)
   SELECT $1, id, name, $2, $3, $4, $5, 7, $6 FROM facilities WHERE id = $7`, [`X-${++seq}`, user, start, end, purpose, status, facilityId]).then(() => `X-${seq}`);
const at = (days, h, m) => weekdayAt(clock, days, h, m);
const exportsLogged = () => rows("SELECT username, action, detail FROM audit_log WHERE action = 'Export' ORDER BY id");
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
/* a PDF as text, its pages, and the text it shows (the strings of the Tj operators) */
const pdfText = f => { assert.ok(Buffer.isBuffer(f.body)); const s = f.body.toString("latin1"); assert.ok(s.startsWith("%PDF-1.4"), "a PDF file"); assert.ok(s.trimEnd().endsWith("%%EOF")); return s; };
const pagesOf = s => s.split("\nstream\n").slice(1).map(p => p.split("\nendstream")[0]);
const shown = s => [...s.matchAll(/\((.*?)\) Tj/g)].map(m => m[1].replace(/\\([\\()])/g, "$1"));
const csvRows = text => text.trimEnd().split("\r\n").map(l => { const out = []; l.replace(/("([^"]|"")*"|[^,]*)(,|$)/g, (m, v) => { out.push(v.startsWith('"') ? v.slice(1, -1).replace(/""/g, '"') : v); return ""; }); return out.slice(0, 4); });

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock, university: "Test University" }); await reset(db, clock); });

describe("US19 — QA scenarios", () => {
  test("Scenario 1: the user has several bookings in the month and exports the personal schedule as PDF → the PDF holds those bookings, the university logo and the generation date", async () => {
    const room = await idOf("H01"), other = await idOf("H02");
    const a = await insert(room, "student", at(1, 10), at(1, 11), "Approved", "Algebra revision");
    const b = await insert(room, "student", at(2, 14), at(2, 15), "Pending", "Project meeting");
    const c = await insert(other, "student", at(8, 9), at(8, 10), "Approved", "Chemistry quiz prep");
    await insert(other, "student2", at(1, 10), at(1, 11), "Approved", "Somebody else's booking");
    await insert(room, "student", at(3, 10), at(3, 11), "Cancelled", "Cancelled plan");
    const f = await api.exportSchedule(await login("student"), OCT, "pdf");
    assert.equal(f.type, "application/pdf");
    assert.equal(f.filename, "schedule_student_2026-10-01_2026-10-31.pdf");
    const s = pdfText(f), text = shown(s);
    for (const id of [a, b, c]) assert.ok(text.includes(id), `booking ${id} is in the PDF`);
    for (const purpose of ["Algebra revision", "Project meeting", "Chemistry quiz prep"]) assert.ok(text.includes(purpose), purpose);
    assert.ok(text.includes("Confirmed") && text.includes("Pending"), "the status tells confirmed and pending bookings apart");
    assert.ok(!s.includes("Somebody else's booking"), "never another user's booking");
    assert.ok(!s.includes("Cancelled plan"), "cancelled bookings are not part of the schedule");
    // the university template: logo, name and the generation timestamp
    assert.ok(s.includes(LOGO_TAG), "the PDF carries the logo");
    assert.ok(text.includes("Test University") && text.includes("Campus Facility Allocation"));
    const when = exportsLib.stamp(clock, TZ);
    assert.match(when, /^5 Oct 2026, 09:00 \(UTC[+-]\d\d:\d\d\)$/);
    assert.ok(text.some(t => t === `Generated ${encode(when)}`), "the generation date and time are printed");
  });

  test("Scenario 2: the admin exports the utilisation report as CSV → a CSV file whose columns and values match the on-screen metrics for the selected period", async () => {
    await seedHistory(db, clock);
    const admin = await login("admin");
    const f = await api.exportAnalytics(admin, SEP, "csv");
    assert.equal(f.type, "text/csv; charset=utf-8");
    assert.equal(f.filename, "utilisation-report_2026-09-01_2026-09-30.csv");
    const table = csvRows(f.body), r = await api.analytics(admin, SEP); // r: what the dashboard shows for the same period
    assert.deepEqual(table[0], ["Section", "Item", "Metric", "Value"], "one clear header row");
    const cell = (section, item, metric) => { const hit = table.filter(x => x[0] === section && x[1] === item && x[2] === metric); assert.equal(hit.length, 1, `${section} / ${item} / ${metric}`); return hit[0][3]; };
    assert.equal(cell("Report", "", "Period from"), SEP.from);
    assert.equal(cell("Report", "", "Period to"), SEP.to);
    assert.equal(Number(cell("Summary", "", "Utilisation (%)")), r.kpis.utilization);
    assert.equal(Number(cell("Summary", "", "Booked room-hours")), r.kpis.bookedHours);
    assert.equal(Number(cell("Summary", "", "Available room-hours")), r.kpis.availableHours);
    assert.equal(Number(cell("Summary", "", "Pending approvals (all)")), r.kpis.pending.total);
    assert.equal(Number(cell("Summary", "", "Bookings")), r.kpis.bookings.total);
    assert.equal(Number(cell("Summary", "", "Forecast accuracy (%)")), r.forecast.accuracy);
    assert.equal(Number(cell("Bookings by status", "Approved", "Bookings")), r.kpis.bookings.approved);
    assert.equal(Number(cell("Bookings by status", "Rejected", "Bookings")), r.kpis.bookings.rejected);
    assert.equal(r.topRooms.length, 10);
    for (const room of r.topRooms) {
      assert.equal(Number(cell("Most requested rooms", room.name, "Requests")), room.requests);
      assert.equal(Number(cell("Most requested rooms", room.name, "Booked hours")), room.hours);
    }
    assert.equal(Number(cell("Most requested rooms", r.topRooms[0].name, "Rank")), 1);
    for (const h of r.hours) {
      const label = String(h.hour).padStart(2, "0") + ":00";
      assert.equal(Number(cell("Busiest hours", label, "Utilisation (%)")), h.utilization);
      assert.equal(Number(cell("Busiest hours", label, "Requests starting")), h.requests);
    }
    const done = r.forecast.weeks.filter(w => w.status === "compared");
    assert.ok(done.length > 0);
    for (const w of done) assert.equal(Number(cell("Forecast vs actual", `${w.start} to ${w.end}`, "Actual (h)")), w.actual);
    assert.equal(Number(cell("User feedback", "", "Ratings")), r.feedback.count);
    assert.deepEqual(table.slice(1).map(x => x.join("|")), exportsLib.analyticsRows(r).map(x => x.map(v => String(v)).join("|")).map(x => x), "the file is exactly the dashboard's figures");
  });

  test("Scenario 3: a Student calls the admin report export endpoints → access is denied and no file is generated", async () => {
    const student = await login("student"), faculty = await login("faculty");
    for (const tok of [student, faculty]) for (const fmt of ["csv", "pdf"]) {
      await rejects(api.exportAnalytics(tok, SEP, fmt), "ACCESS_DENIED");
      await rejects(api.exportOccupancy(tok, SEP, fmt), "ACCESS_DENIED");
    }
    assert.deepEqual(await exportsLogged(), [], "nothing was exported, so nothing is in the audit log");
    const server = buildApp(api, { demo: false }).listen(0);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      for (const path of ["/api/export/analytics.csv", "/api/export/analytics.pdf", "/api/export/occupancy.pdf", "/api/export/occupancy.csv", "/api/occupancy.csv"]) {
        const res = await fetch(`${base}${path}?from=${SEP.from}&to=${SEP.to}`, { headers: { authorization: "Bearer " + student } });
        assert.equal(res.status, 403, path);
        assert.match(res.headers.get("content-type"), /application\/json/, "an error message, not a file");
        assert.equal(res.headers.get("content-disposition"), null);
        assert.equal((await res.json()).code, "ACCESS_DENIED");
      }
      assert.equal((await fetch(`${base}/api/export/schedule.pdf`)).status, 401, "no session: no export at all");
    } finally { server.close(); }
  });
});

describe("US19 — rules", () => {
  test("the personal schedule is exported for the date range the user selects, as PDF or CSV, and only for the signed-in user", async () => {
    const room = await idOf("H03");
    const inOct = await insert(room, "faculty", at(1, 10), at(1, 12), "Approved", "October seminar");
    const inNov = await insert(room, "faculty", new Date(2026, 10, 10, 10), new Date(2026, 10, 10, 11), "Approved", "November seminar");
    const tok = await login("faculty");
    const ids = async range => csvRows((await api.exportSchedule(tok, { ...range, tz: TZ }, "csv")).body).slice(1).map(x => x[0]);
    const oct = await ids(OCT), nov = await ids({ from: "2026-11-01", to: "2026-11-30" }), one = await ids({ from: "2026-11-10", to: "2026-11-10" });
    assert.ok(oct.includes(inOct) && !oct.includes(inNov));
    assert.ok(nov.includes(inNov) && !nov.includes(inOct));
    assert.deepEqual(one, [inNov], "a single day is a valid range");
    const mine = (await rows("SELECT id FROM bookings WHERE username = 'faculty' AND status IN ('Pending', 'Approved') AND start_ts >= $1 AND start_ts < $2", [new Date(2026, 9, 1), new Date(2026, 10, 1)])).map(x => x.id);
    assert.deepEqual([...oct].sort(), mine.sort(), "exactly the bookings My calendar shows for the month");
    const csv = (await api.exportSchedule(tok, OCT, "csv")).body;
    assert.equal(csv.split("\r\n")[0], "Request ID,Date,Start,End,Room,Building,Purpose,Attendees,Status");
    assert.ok(csv.includes(`${inOct},2026-10-06,10:00,12:00,H03,`), "local date and times");
    // an empty period is still a valid file
    const empty = await api.exportSchedule(tok, { from: "2027-03-01", to: "2027-03-31", tz: TZ }, "pdf");
    assert.ok(shown(pdfText(empty)).includes("No pending or confirmed bookings in this period."));
    await rejects(api.exportSchedule(tok, { from: "2026-10-31", to: "2026-10-01" }, "pdf"), "VALIDATION");
    await rejects(api.exportSchedule(tok, { from: "2026-01-01", to: "2027-06-01" }, "pdf"), "VALIDATION");
    await rejects(api.exportSchedule(tok, { from: "next week", to: "2026-10-01" }, "pdf"), "VALIDATION");
    await rejects(api.exportSchedule(tok, OCT, "docx"), "VALIDATION");
    await rejects(api.exportSchedule(null, OCT, "pdf"), "UNAUTH");
  });

  test("the utilisation and occupancy reports are exported as CSV and PDF by Admin and Facility Manager, with the dashboard's figures", async () => {
    await seedHistory(db, clock);
    const admin = await login("admin"), mgr = await login("manager");
    const r = await api.analytics(admin, SEP), occ = await api.occupancy(mgr, SEP);
    const pdf = shown(pdfText(await api.exportAnalytics(mgr, SEP, "pdf")));
    assert.ok(pdf.includes("Facility utilisation report"));
    assert.ok(pdf.includes(`${r.kpis.utilization}%`), "utilisation");
    assert.ok(pdf.includes(String(r.kpis.bookings.total)), "number of bookings");
    assert.ok(pdf.includes(`${r.forecast.accuracy}%`), "forecast accuracy");
    for (const room of r.topRooms) assert.ok(pdf.includes(encode(room.name)), `top room ${room.name}`);
    const occPdf = shown(pdfText(await api.exportOccupancy(admin, { ...SEP, building: "Block D" }, "pdf")));
    const d = await api.occupancy(admin, { ...SEP, building: "Block D" });
    assert.ok(occPdf.includes("Occupancy report") && occPdf.includes(`${d.overall.utilization}%`));
    for (const room of d.rooms) assert.ok(occPdf.includes(encode(room.name)), `room ${room.name}`);
    assert.ok(!occPdf.includes("E101"), "the building filter of the page applies to the file");
    const occCsv = await api.exportOccupancy(mgr, SEP, "csv");
    assert.equal(occCsv.filename, "occupancy_2026-09-01_2026-09-30.csv");
    assert.ok(occCsv.body.includes(`Overall utilisation (%),${occ.overall.utilization}`));
    assert.deepEqual(await api.occupancyCsv(mgr, SEP), { filename: occCsv.filename, csv: occCsv.body }, "the US10 export is the same file");
  });

  test("every page of every PDF carries the university logo and the generation timestamp", async () => {
    await seedHistory(db, clock);
    const admin = await login("admin"), when = `Generated ${encode(exportsLib.stamp(clock, TZ))}`;
    for (const f of [await api.exportOccupancy(admin, SEP, "pdf"), await api.exportAnalytics(admin, SEP, "pdf"), await api.exportSchedule(admin, OCT, "pdf")]) {
      const s = pdfText(f), pages = pagesOf(s);
      assert.equal(pages.length, Number(s.match(/\/Type \/Pages \/Count (\d+)/)[1]));
      pages.forEach((p, i) => {
        assert.ok(p.includes(LOGO_TAG), `${f.filename}: logo on page ${i + 1}`);
        assert.ok(shown(p).includes(when), `${f.filename}: timestamp on page ${i + 1}`);
        assert.ok(shown(p).includes(`Page ${i + 1} of ${pages.length}`));
      });
    }
    const occ = pagesOf(pdfText(await api.exportOccupancy(admin, SEP, "pdf")));
    assert.ok(occ.length > 1, "a long report continues on further pages");
    assert.ok(occ.every(p => !/[^\x00-\xFF]/.test(p)));
  });

  test("CSV files are UTF-8 with a header row; text is quoted safely and non-Latin text survives", async () => {
    const room = await idOf("H01");
    await insert(room, "student", at(1, 10), at(1, 11), "Approved", 'Дәріс, "Алгебра"');
    await insert(room, "student", at(2, 10), at(2, 11), "Approved", "=SUM(A1:A9)");
    const tok = await login("student");
    const server = buildApp(api, { demo: false }).listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/export/schedule.csv?from=${OCT.from}&to=${OCT.to}&tz=${TZ}`, { headers: { authorization: "Bearer " + tok } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/csv; charset=utf-8");
      assert.match(res.headers.get("content-disposition"), /^attachment; filename="schedule_student_2026-10-01_2026-10-31\.csv"$/);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF], "UTF-8 byte-order mark, so spreadsheets read the file as UTF-8");
      const text = bytes.subarray(3).toString("utf8"), lines = text.trimEnd().split("\r\n");
      assert.equal(lines[0], exportsLib.SCHEDULE_HEADER.join(","), "the first row is the header");
      assert.ok(text.includes('"Дәріс, ""Алгебра"""'), "UTF-8 text, quoted because of the comma and the quotes");
      assert.ok(text.includes("'=SUM(A1:A9)"), "a cell that looks like a formula is neutralised");
      const pdf = await fetch(`http://127.0.0.1:${server.address().port}/api/export/schedule.pdf?from=${OCT.from}&to=${OCT.to}&tz=${TZ}`, { headers: { authorization: "Bearer " + tok } });
      assert.equal(pdf.headers.get("content-type"), "application/pdf");
      assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    } finally { server.close(); }
    // the PDF fonts cover Latin text only: other scripts are transliterated, never dropped or broken
    assert.ok(shown(pdfText(await api.exportSchedule(tok, OCT, "pdf"))).includes('Daris, "Algebra"'));
  });

  test("every export is recorded in the audit log with who, what and the period", async () => {
    const admin = await login("admin"), student = await login("student");
    await api.exportSchedule(student, OCT, "pdf");
    await api.exportSchedule(student, OCT, "csv");
    await api.exportAnalytics(admin, SEP, "csv");
    await api.exportOccupancy(admin, { ...SEP, building: "Block D" }, "pdf");
    const log = await exportsLogged();
    assert.deepEqual(log.map(x => x.username), ["student", "student", "admin", "admin"]);
    assert.match(log[0].detail, /^Personal schedule \(PDF\), 2026-10-01 to 2026-10-31, \d+ bookings?$/);
    assert.match(log[1].detail, /^Personal schedule \(CSV\)/);
    assert.equal(log[2].detail, "Utilisation report (CSV), 2026-09-01 to 2026-09-30");
    assert.equal(log[3].detail, "Occupancy report (PDF), 2026-09-01 to 2026-09-30, Block D");
    const seen = (await api.logs(admin)).audit.filter(x => x.action === "Export");
    assert.equal(seen.length, 4, "the Admin sees the exports in the audit log (Users & roles page)");
  });
});
