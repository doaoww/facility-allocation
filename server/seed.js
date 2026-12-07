/* Demo data: roles and booking policy, users, equipment list, facility catalogue and some bookings.
   Booking times are relative to "now" so the demo always has future, current and past bookings. */
"use strict";
const { compose } = require("./notifications");

const ROLE_POLICY = [
  // name, max active bookings, max minutes per booking
  ["Student", 2, 120],
  ["Faculty", 5, 480],
  ["Facility Manager", 10, 720],
  ["Admin", 10, 720]
];
const CANCEL_MIN_HOURS = 24;
const EQUIPMENT = ["Projector", "Whiteboard", "Microphone", "Video conferencing", "Computers", "Lab instruments", "Smart display", "Fume hood"];
const USERS = [
  ["student", "Aruzhan K.", "student@campus.example", "Student"],
  ["student2", "Nurlan O.", "student2@campus.example", "Student"],
  ["faculty", "Dr. Bekov", "faculty@campus.example", "Faculty"],
  ["faculty2", "Dr. Sadykova", "faculty2@campus.example", "Faculty"],
  ["manager", "Timur I.", "manager@campus.example", "Facility Manager"],
  ["admin", "Saule A.", "admin@campus.example", "Admin"]
];
/* University catalogue: blocks D-I, floors 1-3, rooms <block><floor>01..05 on every floor,
   a lecture hall <block><floor>13 on every floor (D113, E213 ...), and ground-floor rooms H01-H05.
   Room kinds and seat counts are defaults; change them on the Facility management page or here before the first start. */
const BLOCKS = ["D", "E", "F", "G", "H", "I"];
const ROOM_KINDS = {
  // room number on the floor -> [type, capacity, equipment, label]
  "01": ["Classroom", 30, ["Projector", "Whiteboard"]],
  "02": ["Classroom", 30, ["Projector", "Whiteboard"]],
  "03": ["Classroom", 30, ["Projector", "Whiteboard"]],
  "04": ["Laboratory", 25, ["Computers", "Projector", "Whiteboard"], "Computer Lab"],
  "05": ["Conference Room", 12, ["Smart display", "Video conferencing", "Whiteboard"], "Meeting Room"],
  "13": ["Classroom", 120, ["Projector", "Microphone", "Video conferencing", "Whiteboard"], "Lecture Hall"]
};
const FACILITIES = [];
for (const block of BLOCKS) {
  for (const floor of [1, 2, 3]) {
    for (const [no, [type, capacity, equipment, label]] of Object.entries(ROOM_KINDS)) {
      const code = `${block}${floor}${no}`;
      // G-block labs are science labs
      const eq = block === "G" && no === "04" ? ["Lab instruments", "Fume hood", "Whiteboard"] : equipment;
      FACILITIES.push([label ? `${code} ${block === "G" && no === "04" ? "Science Lab" : label}` : code, type, `Block ${block}`, floor, capacity, eq]);
    }
  }
}
for (let i = 1; i <= 5; i++) FACILITIES.push([`H0${i}`, "Classroom", "Block H", 0, 20, ["Whiteboard"]]);
FACILITIES.find(f => f[0] === "I305 Meeting Room").push("Under Maintenance");

/* Local date `days` weekdays from now, at hh:mm. */
function weekdayAt(nowMs, days, hh, mm) {
  const d = new Date(nowMs);
  let k = days;
  while (k > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) k--; }
  while (k < 0) { d.setDate(d.getDate() - 1); if (d.getDay() !== 0 && d.getDay() !== 6) k++; }
  d.setHours(hh, mm || 0, 0, 0);
  return d;
}

async function seed(db, nowMs) {
  const q = (s, p) => db.query(s, p);
  for (const [i, r] of ROLE_POLICY.entries()) await q("INSERT INTO roles (name, max_active, max_minutes, sort_order) VALUES ($1,$2,$3,$4)", [...r, i]);
  /* US17: staff may cancel or change a confirmed booking until it starts; everyone else until 24 hours before (roles.cancel_min_hours) */
  await q("UPDATE roles SET cancel_min_hours = CASE WHEN name IN ('Admin', 'Facility Manager') THEN 0 ELSE $1 END", [CANCEL_MIN_HOURS]);
  for (const [i, e] of EQUIPMENT.entries()) await q("INSERT INTO equipment (name, sort_order) VALUES ($1,$2)", [e, i]);
  for (const u of USERS) await q("INSERT INTO users (username, name, email, role) VALUES ($1,$2,$3,$4)", u);
  const ids = {};
  for (const [name, type, building, floor, capacity, eq, status] of FACILITIES) {
    const { rows: [r] } = await q(
      "INSERT INTO facilities (id, name, type, building, floor, capacity, status) VALUES ('F-' || lpad(nextval('facility_seq')::text, 3, '0'), $1,$2,$3,$4,$5,$6) RETURNING id",
      [name, type, building, floor, capacity, status || "Active"]);
    ids[name.split(" ")[0]] = r.id;
    for (const e of eq) await q("INSERT INTO facility_equipment (facility_id, equipment_id) SELECT $1, id FROM equipment WHERE name = $2", [r.id, e]);
  }
  const now = new Date(nowMs), hourStart = new Date(nowMs); hourStart.setMinutes(0, 0, 0);
  const B = [
    // code, user, start, end, purpose, attendees, status
    ["D101", "faculty", weekdayAt(nowMs, 3, 14), weekdayAt(nowMs, 3, 16), "Midterm exam", 28, "Approved"],
    ["E205", "student", weekdayAt(nowMs, 1, 13), weekdayAt(nowMs, 1, 14, 30), "Study group", 6, "Pending"],
    ["F113", "faculty2", weekdayAt(nowMs, 2, 10), weekdayAt(nowMs, 2, 12), "Guest lecture", 100, "Approved"],
    ["E113", "faculty2", new Date(hourStart.getTime() - 3600e3), new Date(hourStart.getTime() + 2 * 3600e3), "Lecture: Databases", 90, "Approved"],
    // history (used by the recommendation engine's "historical preference")
    ["F113", "faculty", weekdayAt(nowMs, -5, 10), weekdayAt(nowMs, -5, 12), "Lecture", 95, "Approved"],
    ["F113", "faculty", weekdayAt(nowMs, -10, 10), weekdayAt(nowMs, -10, 12), "Lecture", 98, "Approved"],
    ["E205", "student", weekdayAt(nowMs, -3, 15), weekdayAt(nowMs, -3, 16), "Project meeting", 5, "Approved"],
    ["G305", "manager", weekdayAt(nowMs, -2, 9), weekdayAt(nowMs, -2, 10), "Facilities review", 8, "Approved"]
  ];
  for (const [code, user, s, e, purpose, att, status] of B) {
    const fname = FACILITIES.find(f => f[0] === code || f[0].startsWith(code + " "))[0];
    await q(
      "INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status, created_at) " +
      "VALUES ('REQ-' || $9 || '-' || lpad(nextval('booking_seq')::text, 4, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$10)",
      [ids[code], fname, user, s, e, purpose, att, status, String(now.getFullYear()), new Date(Math.min(s.getTime(), nowMs) - 86400e3)]);
  }
  await seedCalendar(db, nowMs);
  await seedMaintenance(db, nowMs);
}

/* US10: rooms that are Under Maintenance get an open maintenance period (started two weeks ago in the demo). */
async function seedMaintenance(db, nowMs) {
  await db.query(`INSERT INTO maintenance_periods (facility_id, start_ts, reason)
    SELECT f.id, $1, 'Scheduled renovation' FROM facilities f WHERE f.status = 'Under Maintenance'
      AND NOT EXISTS (SELECT 1 FROM maintenance_periods m WHERE m.facility_id = f.id AND m.end_ts IS NULL)`, [new Date(nowMs - 14 * 86400e3)]);
}

/* US9: academic calendar and enrollment for the previous, current and next academic year (an academic year starts in September). */
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
function calendarFor(nowMs) {
  const now = new Date(nowMs), ay = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  const periods = [], terms = [];
  // students per term, relative to the current academic year: enrollment grows a little every year
  const students = { [-1]: [3950, 3880], 0: [4200, 4120], 1: [4450, 4380] };
  for (const k of [-1, 0, 1]) {
    const y = ay + k, z = y + 1;
    periods.push(
      ["Fall semester (first half)", "Teaching", ymd(y, 9, 1), ymd(y, 10, 18)],
      ["Fall midterm exams", "Exams", ymd(y, 10, 19), ymd(y, 10, 25)],
      ["Fall semester (second half)", "Teaching", ymd(y, 10, 26), ymd(y, 12, 6)],
      ["Fall final exams", "Exams", ymd(y, 12, 7), ymd(y, 12, 20)],
      ["Winter break", "Break", ymd(y, 12, 21), ymd(z, 1, 18)],
      ["Spring semester (first half)", "Teaching", ymd(z, 1, 19), ymd(z, 3, 8)],
      ["Spring midterm exams", "Exams", ymd(z, 3, 9), ymd(z, 3, 15)],
      ["Spring semester (second half)", "Teaching", ymd(z, 3, 16), ymd(z, 5, 3)],
      ["Spring final exams", "Exams", ymd(z, 5, 4), ymd(z, 5, 17)],
      ["Summer break", "Break", ymd(z, 5, 18), ymd(z, 8, 31)]);
    terms.push([`Fall ${y}`, ymd(y, 9, 1), ymd(z, 1, 18), students[k][0]], [`Spring ${z}`, ymd(z, 1, 19), ymd(z, 8, 31), students[k][1]]);
  }
  return { periods, terms };
}
async function seedCalendar(db, nowMs) {
  const { periods, terms } = calendarFor(nowMs);
  for (const p of periods) await db.query("INSERT INTO academic_calendar (name, kind, start_date, end_date) VALUES ($1,$2,$3,$4)", p);
  for (const t of terms) await db.query("INSERT INTO enrollment (term, start_date, end_date, students) VALUES ($1,$2,$3,$4) ON CONFLICT (term) DO NOTHING", t);
}

/* US9/US10 demo history: 13 weeks of timetable bookings up to now, so occupancy and forecasts have data.
   Busier in blocks D-F, on lower floors and around midday; quieter in breaks, busier in exam weeks; demand grows slowly.
   Booked by a separate "timetable" account so the demo users' own limits and recommendations are not affected.
   Deterministic (fixed random seed) and never overlaps bookings that already exist. */
const HISTORY_USER = ["timetable", "Timetable import", "timetable@campus.example", "Faculty"];
async function seedHistory(db, nowMs) {
  await db.query("INSERT INTO users (username, name, email, role) VALUES ($1,$2,$3,$4) ON CONFLICT (username) DO NOTHING", HISTORY_USER);
  let x = 20261012; // mulberry32
  const rand = () => { x |= 0; x = x + 0x6D2B79F5 | 0; let t = Math.imul(x ^ x >>> 15, 1 | x); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const rooms = (await db.query("SELECT id, name, type, building, floor, capacity FROM facilities WHERE status = 'Active' ORDER BY id")).rows;
  const cal = (await db.query("SELECT kind, to_char(start_date, 'YYYY-MM-DD') AS s, to_char(end_date, 'YYYY-MM-DD') AS e FROM academic_calendar")).rows;
  const kindOf = day => (cal.find(c => c.s <= day && day <= c.e) || { kind: "Teaching" }).kind;
  const first = new Date(nowMs); first.setDate(first.getDate() - 7 * 13); first.setHours(0, 0, 0, 0);
  const busy = {};
  for (const b of (await db.query("SELECT facility_id, start_ts, end_ts FROM bookings WHERE status IN ('Pending', 'Approved') AND end_ts > $1", [first])).rows)
    (busy[b.facility_id] = busy[b.facility_id] || []).push([new Date(b.start_ts).getTime(), new Date(b.end_ts).getTime()]);
  const free = (id, s, e) => !(busy[id] || []).some(([a, z]) => a < e && z > s);
  const BLOCK = { "Block D": 1.3, "Block E": 1.2, "Block F": 1.1, "Block G": 0.8, "Block H": 0.6, "Block I": 0.45 };
  const FLOOR = [0.5, 1.1, 1, 0.75];
  const HOUR = { 8: 0.45, 9: 0.8, 10: 1, 11: 1, 12: 0.7, 13: 0.9, 14: 1, 15: 0.85, 16: 0.6, 17: 0.4, 18: 0.25, 19: 0.12 };
  const KIND = { Teaching: 1, Exams: 1.3, Break: 0.15 };
  const pop = Object.fromEntries(rooms.map(r => [r.id, (BLOCK[r.building] || 0.8) * (FLOOR[r.floor] || 1) * (0.7 + 0.6 * rand())
    * (r.capacity >= 100 ? 1.3 : r.type === "Laboratory" ? 0.9 : r.type === "Conference Room" ? 0.7 : 1)]));
  const PURPOSE = { Classroom: ["Lecture", "Seminar", "Tutorial"], Laboratory: ["Lab session", "Practical"], "Conference Room": ["Meeting", "Thesis defence"], Other: ["Event"] };
  const rows = [];
  for (let d = new Date(first), w = 0; d.getTime() < nowMs; d.setDate(d.getDate() + 1), w += 1 / 7) {
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const day = ymd(d.getFullYear(), d.getMonth() + 1, d.getDate()), kind = kindOf(day), growth = 1 + 0.004 * w;
    for (const r of rooms) {
      for (let h = 8; h < 20;) {
        if (rand() >= Math.min(0.95, 0.42 * pop[r.id] * HOUR[h] * KIND[kind] * growth)) { h++; continue; }
        const u = rand(), dur = Math.min(u < 0.4 ? 1 : u < 0.85 ? 2 : 3, 20 - h);
        const s = new Date(d); s.setHours(h, 0, 0, 0); const e = new Date(s.getTime() + dur * 3600e3);
        if (s.getTime() >= nowMs || !free(r.id, s.getTime(), e.getTime())) { h++; continue; }
        const rejected = rand() < 0.06, created = new Date(s.getTime() - (1 + Math.floor(rand() * 14)) * 86400e3);
        const purposes = kind === "Exams" && r.type === "Classroom" ? ["Exam"] : PURPOSE[r.type] || PURPOSE.Other;
        rows.push({ id: `HIST-${day.replace(/-/g, "")}-${r.id}-${String(h).padStart(2, "0")}`, facility_id: r.id, facility_name: r.name, username: HISTORY_USER[0],
          start_ts: s.toISOString(), end_ts: e.toISOString(), purpose: purposes[Math.floor(rand() * purposes.length)],
          attendees: Math.max(1, Math.round(r.capacity * (0.45 + 0.5 * rand()))), status: rejected ? "Rejected" : "Approved",
          created_at: created.toISOString(), decided_by: "manager", decided_at: new Date(created.getTime() + 86400e3).toISOString() });
        if (!rejected) (busy[r.id] = busy[r.id] || []).push([s.getTime(), e.getTime()]);
        h += rejected ? 1 : dur;
      }
    }
  }
  /* The generator already avoids overlaps, so the per-row overlap trigger is skipped for this bulk load (inside one transaction). */
  await db.tx(async t => {
  await t.query("ALTER TABLE bookings DISABLE TRIGGER bookings_no_overlap");
  for (let i = 0; i < rows.length; i += 2000)
    await t.query(`INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status, created_at, decided_by, decided_at)
      SELECT id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status, created_at, decided_by, decided_at
      FROM json_to_recordset($1::json) AS x(id text, facility_id text, facility_name text, username text, start_ts timestamptz, end_ts timestamptz, purpose text,
        attendees int, status text, created_at timestamptz, decided_by text, decided_at timestamptz)`, [JSON.stringify(rows.slice(i, i + 2000))]);
  await t.query("ALTER TABLE bookings ENABLE TRIGGER bookings_no_overlap");
  });
  return rows.length;
}

/* US11/US12 demo: upcoming bookings for the next two weeks by the demo users (ids DEMO-…), so the calendars have pending
   and confirmed entries and the optimizer has small groups in big rooms, a request in a room that went under maintenance,
   and a request that no longer fits its room. Added once per start whenever no DEMO booking lies in the future; slots that
   are already taken are skipped. Users: faculty 4 active (limit 5), faculty2 4 (5), student2 2 (2), manager, admin. */
const UPCOMING = [
  // code, user, weekday offset, start h, end h, purpose, attendees, status
  ["D113", "faculty2", 1, 10, 12, "Research seminar", 8, "Approved"],
  ["E101", "student2", 1, 14, 15.5, "Project meeting", 5, "Pending"],
  ["F213", "faculty", 2, 15, 17, "Thesis committee", 10, "Pending"],
  ["I305", "manager", 2, 9, 10, "Vendor meeting", 4, "Pending"],
  ["D213", "faculty", 3, 9, 12, "Workshop", 60, "Approved"],
  ["H01", "admin", 3, 16, 17, "Staff briefing", 25, "Pending"],
  ["G101", "faculty", 4, 11, 12, "Office hours", 4, "Pending"],
  ["E104", "faculty2", 4, 13, 15, "Lab practical", 20, "Approved"],
  ["F313", "manager", 6, 9, 10, "Facilities review", 6, "Approved"],
  ["D301", "student2", 7, 10, 12, "Exam prep", 8, "Pending"],
  ["E313", "faculty2", 8, 14, 16, "Guest talk", 45, "Approved"]
];
async function seedUpcoming(db, nowMs) {
  const { rows: [f] } = await db.query("SELECT count(*)::int AS n FROM bookings WHERE id LIKE 'DEMO-%' AND start_ts > $1", [new Date(nowMs)]);
  if (f.n) return 0;
  const { rows: [{ n: next }] } = await db.query("SELECT coalesce(max(substring(id FROM 6)::int), 0) + 1 AS n FROM bookings WHERE id ~ '^DEMO-[0-9]+$'");
  let seq = next, made = 0;
  for (const [code, user, days, h1, h2, purpose, att, status] of UPCOMING) {
    const r = (await db.query("SELECT id, name FROM facilities WHERE name = $1 OR name LIKE $2", [code, code + " %"])).rows[0];
    if (!r) continue;
    const s = weekdayAt(nowMs, days, Math.floor(h1), Math.round((h1 % 1) * 60)), e = weekdayAt(nowMs, days, Math.floor(h2), Math.round((h2 % 1) * 60));
    const clash = (await db.query("SELECT 1 FROM bookings WHERE facility_id = $1 AND status IN ('Pending', 'Approved') AND start_ts < $3 AND end_ts > $2", [r.id, s, e])).rows.length;
    if (clash) continue;
    await db.query(`INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status, created_at, decided_by, decided_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [`DEMO-${String(seq++).padStart(4, "0")}`, r.id, r.name, user, s, e, purpose, att, status, new Date(nowMs - 3 * 86400e3),
        status === "Approved" ? "manager" : null, status === "Approved" ? new Date(nowMs - 2 * 86400e3) : null]);
    made++;
  }
  return made;
}

/* US13 demo: in-app notifications for the demo users' recent and upcoming bookings (submitted, then approved / rejected /
   cancelled), written with the same texts the notification service produces. Only into an empty notifications table. */
async function seedNotifications(db, nowMs) {
  const { rows: [c] } = await db.query("SELECT count(*)::int AS n FROM notifications");
  if (c.n) return 0;
  const rows = (await db.query(`SELECT b.*, d.name AS decided_name FROM bookings b LEFT JOIN users d ON d.username = b.decided_by
    WHERE b.username <> $1 AND b.end_ts > $2 ORDER BY b.created_at, b.id`, [HISTORY_USER[0], new Date(nowMs - 21 * 86400e3)])).rows;
  const opts = { timeZone: process.env.APP_TIMEZONE };
  let made = 0;
  const add = async (b, type, at, ctx, read) => {
    const n = compose(type, b, ctx, opts);
    await db.query(`INSERT INTO notifications (user_id, booking_id, type, title, message, data, in_app, email_status, is_read, created_at)
                    VALUES ($1,$2,$3,$4,$5,$6::jsonb,true,'off',$7,$8)`, [b.username, b.id, n.type, n.title, n.message, JSON.stringify(n.data), read, new Date(Math.min(new Date(at).getTime(), nowMs))]);
    made++;
  };
  for (const b of rows) {
    const past = new Date(b.end_ts).getTime() < nowMs, created = new Date(b.created_at).getTime();
    await add({ ...b, status: "Pending" }, "Submitted", created, {}, past || b.status !== "Pending");
    if (["Approved", "Rejected", "Cancelled"].includes(b.status))
      await add(b, b.status, b.decided_at || created + 3600e3, { actor: b.decided_name || undefined, note: b.decision_note || undefined, via: "requester" }, past);
  }
  return made;
}

/* US18 demo: two ratings of completed bookings, so the analytics dashboard has feedback to show. Only into an empty
   feedback table; the other completed bookings of the demo users stay unrated so the rating prompt can be tried. */
const DEMO_FEEDBACK = [["faculty", 5, "The lecture hall was ready and the projector worked first time."], ["manager", 3, "Fine for a short meeting, but the smart display took a while to connect."]];
async function seedFeedback(db, nowMs) {
  const { rows: [c] } = await db.query("SELECT count(*)::int AS n FROM feedback");
  if (c.n) return 0;
  let made = 0;
  for (const [user, rating, comment] of DEMO_FEEDBACK) {
    const { rows: [b] } = await db.query("SELECT id, end_ts FROM bookings WHERE username = $1 AND status = 'Approved' AND end_ts < $2 ORDER BY end_ts LIMIT 1", [user, new Date(nowMs)]);
    if (!b) continue;
    await db.query("INSERT INTO feedback (user_id, booking_id, rating, comment, created_at) VALUES ($1,$2,$3,$4,$5)", [user, b.id, rating, comment, new Date(Math.min(new Date(b.end_ts).getTime() + 3600e3, nowMs))]);
    made++;
  }
  return made;
}

/* Extra science labs (same kind as G104/G204/G304): Block F rooms 101-103, 107, 108 on floor 1 and Block I rooms
   105-107 in the basement (floor -1). A room that already exists under that number is turned into a lab and keeps its id
   and bookings; the others are added. Runs once: skipped as soon as the first room that it adds (F107) exists, so later
   edits on the Facility management page are not undone. */
const SCIENCE_LABS = [["F", 1, ["101", "102", "103", "107", "108"]], ["I", -1, ["105", "106", "107"]]];
const LAB_EQUIPMENT = ["Lab instruments", "Fume hood", "Whiteboard"], LAB_SEATS = 25;
async function seedScienceLabs(db) {
  const find = code => db.query("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [code, code + " %"]).then(r => r.rows[0]);
  if (await find("F107")) return 0;
  let made = 0;
  for (const [block, floor, numbers] of SCIENCE_LABS) {
    for (const no of numbers) {
      const code = block + no, name = code + " Science Lab", old = await find(code);
      let id = old && old.id;
      if (id) await db.query("UPDATE facilities SET name = $2, type = 'Laboratory', capacity = $3, floor = $4 WHERE id = $1", [id, name, LAB_SEATS, floor]);
      else id = (await db.query(`INSERT INTO facilities (id, name, type, building, floor, capacity, status)
        VALUES ('F-' || lpad(nextval('facility_seq')::text, 3, '0'), $1, 'Laboratory', $2, $3, $4, 'Active') RETURNING id`, [name, "Block " + block, floor, LAB_SEATS])).rows[0].id;
      await db.query("DELETE FROM facility_equipment WHERE facility_id = $1", [id]);
      await db.query("INSERT INTO facility_equipment (facility_id, equipment_id) SELECT $1, id FROM equipment WHERE name = ANY($2::text[])", [id, LAB_EQUIPMENT]);
      await db.query("UPDATE bookings SET facility_name = $2 WHERE facility_id = $1 AND end_ts > now()", [id, name]);
      made++;
    }
  }
  return made;
}

/* Empty every table and load the demo data again. */
async function reset(db, nowMs) {
  await db.exec(`TRUNCATE feedback, recommendations, timetable_conflicts, timetable_imports, notifications, notification_prefs, audit_log, optimization_changes, optimization_runs, bookings, facility_equipment, equipment, facilities, login_log, login_locks, sessions, users, roles, academic_calendar, enrollment, maintenance_periods RESTART IDENTITY CASCADE;
                 ALTER SEQUENCE facility_seq RESTART WITH 1; ALTER SEQUENCE booking_seq RESTART WITH 1;`);
  await seed(db, nowMs);
}

/* Seed only an empty database (first start). */
async function seedIfEmpty(db, nowMs) {
  const { rows: [r] } = await db.query("SELECT count(*)::int AS n FROM roles");
  if (r.n === 0) { await seed(db, nowMs); return true; }
  return false;
}

/* Databases created before US8-US10 get the calendar, enrollment and booking history once. */
async function seedExtrasIfMissing(db, nowMs) {
  const { rows: [c] } = await db.query("SELECT count(*)::int AS n FROM academic_calendar");
  if (c.n === 0) await seedCalendar(db, nowMs);
  await seedMaintenance(db, nowMs);
  const { rows: [h] } = await db.query("SELECT count(*)::int AS n FROM users WHERE username = $1", [HISTORY_USER[0]]);
  const hist = h.n === 0 ? await seedHistory(db, nowMs) : 0;
  await seedScienceLabs(db);
  await seedUpcoming(db, nowMs);
  await seedNotifications(db, nowMs);
  await seedFeedback(db, nowMs);
  return hist;
}

module.exports = { seed, seedMaintenance, reset, seedIfEmpty, seedHistory, seedScienceLabs, seedUpcoming, seedNotifications, seedFeedback, seedExtrasIfMissing, CANCEL_MIN_HOURS, ROLE_POLICY, EQUIPMENT, FACILITIES, weekdayAt };
