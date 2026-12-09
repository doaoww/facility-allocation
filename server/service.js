/* Business logic for user stories 1-18. Every public method checks the session and the role first (RBAC on the backend),
   then validates input, then reads/writes PostgreSQL. server.js maps these methods to HTTP endpoints; the QA tests call
   them directly. Pass { now } to control the clock in tests. */
"use strict";
const crypto = require("crypto");
const SSO = require("./sso");
const seedData = require("./seed");
const analytics = require("./analytics");
const optimizer = require("./optimizer");
const { createMailer } = require("./mailer");
const { createNotifier, toPrefs } = require("./notifications");
const { createSupabaseAuth } = require("./supabaseAuth");
const timetable = require("./timetable");
const exportsLib = require("./exports");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, MIN_PASSWORD = 8;

const ROLES = ["Student", "Faculty", "Facility Manager", "Admin"];
const TYPES = ["Classroom", "Laboratory", "Conference Room", "Other"];
const STATUSES = ["Active", "Under Maintenance", "Inactive"];
const STAFF = ["Admin", "Facility Manager"];
const SESSION_MINUTES = 30, MAX_FAILS = 5, LOCK_SECONDS = 60;
const ACTIVE = "('Pending', 'Approved')"; // bookings that hold a room and count towards the limit
const DECISIONS = ["Approved", "Rejected", "Changes Requested"]; // US8
const HORIZONS = ["day", "week", "semester"]; // US11
const REMINDER_HOURS = 24; // US13
const TIMETABLE_USER = ["timetable", "Timetable import", "timetable@campus.example", "Faculty"]; // US16: owns the imported classes
const OPEN = ["Pending", "Approved", "Changes Requested"]; // US17: bookings that can still be cancelled or changed
const parseJson = v => typeof v === "string" ? JSON.parse(v) : v;

class ApiError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; this.extra = extra; }
}
const fail = (code, msg, extra) => { throw new ApiError(code, msg, extra); };
const hash = t => crypto.createHash("sha256").update(t).digest("hex");
const str = v => String(v == null ? "" : v).trim();
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;
const fmtMinutes = m => m % 60 === 0 ? plural(m / 60, "hour") : m < 60 ? plural(m, "minute") : `${Math.floor(m / 60)} h ${m % 60} min`;
const list = v => (Array.isArray(v) ? v : str(v) ? str(v).split(",") : []).map(str).filter(Boolean);
const posInt = v => { const s = str(v); return /^\d+$/.test(s) && Number(s) > 0 ? Number(s) : null; };
const time = v => { const s = str(v); if (!s) return null; const d = new Date(s); return isNaN(d) ? fail("VALIDATION", "Enter a valid date and time.") : d; };
const likeEsc = s => s.replace(/[\\%_]/g, c => "\\" + c);

function createService(opts) {
  const db = opts.db;
  const now = opts.now || (() => Date.now());
  const nowDate = () => new Date(now());
  let ssoDown = false;
  /* Self-registered accounts (Supabase Auth). null when SUPABASE_URL / SUPABASE_ANON_KEY are not set. */
  const accounts = opts.auth !== undefined ? opts.auth : createSupabaseAuth();
  const authFail = e => {
    if (e.kind === "rate") fail("RATE_LIMIT", "Too many attempts. Wait a few minutes and try again.");
    if (e.kind === "rejected") fail("VALIDATION", e.message);
    if (e.kind === "down") fail("SSO_DOWN", "The sign-in service is unavailable. Try again in a few minutes.");
    throw e;
  };

  const q =(sql, params) => db.query(sql, params).then(r => r.rows);
  const one = (sql, params) => q(sql, params).then(r => r[0]);
  const audit = (who, action, detail, t) => (t || db).query("INSERT INTO audit_log (ts, username, action, detail) VALUES ($1,$2,$3,$4)", [nowDate(), who, action, detail]);
  const logLogin = (username, ok, detail) => db.query("INSERT INTO login_log (ts, username, ok, detail) VALUES ($1,$2,$3,$4)", [nowDate(), username, ok, detail]);
  const policyOf = role => one("SELECT max_active, max_minutes, cancel_min_hours FROM roles WHERE name = $1", [role]);
  /* US13: every notification goes through this one service (server/notifications.js). */
  const notifier = createNotifier({ db, now, mailer: opts.mailer || createMailer(), timeZone: opts.timeZone || process.env.APP_TIMEZONE, appUrl: opts.appUrl || process.env.APP_URL });
  /* Runs fn(t, outbox) in a transaction; the e-mails queued by notifier.notify() are sent only after it has committed. */
  async function txNotify(fn) {
    const outbox = [];
    const result = await db.tx(t => fn(t, outbox));
    await notifier.deliver(outbox);
    return result;
  }
  const toNotification = r => ({ id: Number(r.id), type: r.type, title: r.title, message: r.message, bookingId: r.booking_id, data: parseJson(r.data),
    read: r.is_read, email: r.email_status, createdAt: new Date(r.created_at).toISOString() });
  const unreadCount = username => one("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND in_app AND NOT is_read", [username]).then(r => r.n);

  /* Session + role check used by every endpoint. Throws UNAUTH, EXPIRED or ACCESS_DENIED. */
  async function auth(token, ...roles) {
    if (!token) fail("UNAUTH", "Please log in.");
    const h = hash(String(token));
    const s = await one("SELECT s.username, s.role, s.last_seen, u.name, u.email FROM sessions s JOIN users u USING (username) WHERE s.token_hash = $1", [h]);
    if (!s) fail("UNAUTH", "Please log in.");
    if (now() - new Date(s.last_seen).getTime() > SESSION_MINUTES * 60000) {
      await db.query("DELETE FROM sessions WHERE token_hash = $1", [h]);
      fail("EXPIRED", "Session expired, please log in again");
    }
    if (roles.length && !roles.includes(s.role)) fail("ACCESS_DENIED", "Access Denied");
    await db.query("UPDATE sessions SET last_seen = $2 WHERE token_hash = $1", [h, nowDate()]);
    return { username: s.username, role: s.role, name: s.name, email: s.email, tokenHash: h };
  }

  /* ---------- facilities: shared query used by search (US4), recommendations (US6) and inventory (US3) ---------- */
  function facilityQuery(f, mode) {
    const p = [], add = v => { p.push(v); return "$" + p.length; };
    const where = [f.includeInactive ? "TRUE" : "f.status <> 'Inactive'"];
    if (f.id) where.push(`f.id = ${add(f.id)}`);
    if (f.text) {
      const t = add("%" + likeEsc(f.text) + "%");
      where.push(`((f.name || ' ' || f.type || ' ' || f.building) ILIKE ${t} OR EXISTS (SELECT 1 FROM facility_equipment x JOIN equipment e ON e.id = x.equipment_id WHERE x.facility_id = f.id AND e.name ILIKE ${t}))`);
    }
    if (f.type) where.push(`f.type = ${add(f.type)}`);
    if (f.building) where.push(`f.building = ${add(f.building)}`);
    if (f.floor != null) where.push(`f.floor = ${add(f.floor)}`);
    if (f.capMin) where.push(`f.capacity >= ${add(f.capMin)}`);
    if (f.capMax) where.push(`f.capacity <= ${add(f.capMax)}`);
    /* US14: AND logic. f.equipment holds distinct catalogue ids; the room must be linked to every one of them. */
    if (f.equipment && f.equipment.length)
      where.push(`(SELECT count(*) FROM facility_equipment x WHERE x.facility_id = f.id AND x.equipment_id = ANY(${add(f.equipment)}::int[])) = ${add(f.equipment.length)}`);
    if (f.start && f.end) {
      const start = add(f.start), end = add(f.end);
      where.push(`f.status = 'Active' AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.facility_id = f.id AND b.status IN ${ACTIVE} AND b.start_ts < ${end} AND b.end_ts > ${start})
        AND NOT EXISTS (SELECT 1 FROM recurring_room_schedule rs CROSS JOIN LATERAL generate_series(((${start}::timestamptz AT TIME ZONE 'Asia/Tashkent')::date), ((${end}::timestamptz AT TIME ZONE 'Asia/Tashkent')::date), interval '1 day') AS days(d)
          WHERE rs.facility_id=f.id AND rs.weekday=extract(isodow from d)::int AND d::date BETWEEN rs.start_date AND rs.end_date
            AND d + rs.start_minute * interval '1 minute' < ${end}::timestamptz AT TIME ZONE 'Asia/Tashkent'
            AND d + rs.end_minute * interval '1 minute' > ${start}::timestamptz AT TIME ZONE 'Asia/Tashkent')`);
    }
    if (mode === "count") return [`SELECT count(*)::int AS n FROM facilities f WHERE ${where.join(" AND ")}`, p];
    const n = add(nowDate());
    const order = f.text ? `(f.name ILIKE ${add(likeEsc(f.text) + "%")}) DESC, f.name` : "f.name";
    return [`SELECT f.id, f.name, f.type, f.capacity, f.building, f.floor, f.status,
        ARRAY(SELECT e.name FROM facility_equipment fe JOIN equipment e ON e.id = fe.equipment_id WHERE fe.facility_id = f.id ORDER BY e.sort_order, e.name) AS equipment,
        ARRAY(SELECT e.id FROM facility_equipment fe JOIN equipment e ON e.id = fe.equipment_id WHERE fe.facility_id = f.id ORDER BY e.sort_order, e.name) AS equipment_ids,
        (SELECT max(b.end_ts) FROM bookings b WHERE b.facility_id = f.id AND b.status = 'Approved' AND b.start_ts <= ${n} AND b.end_ts > ${n}) AS busy_until
      FROM facilities f WHERE ${where.join(" AND ")} ORDER BY ${order}`, p];
  }
  const toFacility = r => ({ id: r.id, name: r.name, type: r.type, capacity: r.capacity, building: r.building, floor: r.floor, status: r.status,
    equipment: r.equipment || [], equipmentIds: (r.equipment_ids || []).map(Number), busyUntil: r.busy_until ? new Date(r.busy_until).toISOString() : null });
  /* US14: the equipment catalogue (id + name) with the number of rooms that have each item. */
  const catalogue = t => (t || db).query(`SELECT e.id, e.name, (SELECT count(*)::int FROM facility_equipment fe WHERE fe.equipment_id = e.id) AS facilities
                                        FROM equipment e ORDER BY e.sort_order, e.name`).then(r => r.rows);
  /* Turns a list of catalogue ids and/or names (as sent by the UI, the API or older clients) into distinct catalogue ids.
     An item that is not in the catalogue gets a negative id, which no room has, so it can never be shown as present. */
  async function resolveEquipment(v) {
    const want = list(v), ids = [], names = {};
    if (!want.length) return { ids, names };
    const cat = await catalogue();
    want.forEach((w, k) => {
      const hit = cat.find(e => (/^\d+$/.test(w) && e.id === Number(w)) || e.name.toLowerCase() === w.toLowerCase());
      const id = hit ? hit.id : -(k + 1);
      if (!ids.includes(id)) { ids.push(id); names[id] = hit ? hit.name : w; }
    });
    return { ids, names };
  }
  const findFacilities = f => q(...facilityQuery(f)).then(rows => rows.map(toFacility));
  const countFacilities = f => one(...facilityQuery(f, "count")).then(r => r.n);
  const getFacilityRow = (id, includeInactive) => findFacilities({ id, includeInactive: includeInactive !== false }).then(r => r[0]);

  async function futureBookingsOf(id, t) {
    return (await (t || db).query(
      `SELECT b.id, b.start_ts, b.end_ts, b.status, u.name AS user_name FROM bookings b JOIN users u USING (username)
       WHERE b.facility_id = $1 AND b.status IN ${ACTIVE} AND b.end_ts > $2 ORDER BY b.start_ts`, [id, nowDate()])).rows
      .map(b => ({ id: b.id, start: new Date(b.start_ts).toISOString(), end: new Date(b.end_ts).toISOString(), status: b.status, user: b.user_name }));
  }

  /* Validates and normalises search filters (US4) */
  async function searchFilters(input) {
    const i = input || {}, eq = await resolveEquipment(i.equipment);
    const f = { text: str(i.q), type: str(i.type), building: str(i.building), equipment: eq.ids, eqNames: eq.names };
    if (f.type && !TYPES.includes(f.type)) fail("VALIDATION", "Unknown facility type.");
    const fl = str(i.floor);
    if (fl) { if (!/^-?\d+$/.test(fl)) fail("VALIDATION", "Floor must be a whole number."); f.floor = Number(fl); }
    for (const k of ["capMin", "capMax"]) if (str(i[k])) { f[k] = posInt(i[k]); if (!f[k]) fail("VALIDATION", "Capacity must be a whole number greater than 0."); }
    if (f.capMin && f.capMax && f.capMin > f.capMax) fail("VALIDATION", "Minimum capacity is larger than the maximum.");
    f.start = time(i.start); f.end = time(i.end);
    if (!!f.start !== !!f.end) fail("VALIDATION", "Choose both a start and an end time to check availability.");
    if (f.start && f.end <= f.start) fail("VALIDATION", "End time must be after the start time.");
    return f;
  }

  /* When nothing matches, try dropping one filter at a time and offer the ones that return rooms. */
  async function relaxations(f, kind) {
    const tries = [];
    for (const e of f.equipment) tries.push([`Remove "${f.eqNames[e]}"`, { equipment: f.equipment.filter(x => x !== e) }]);
    if (kind === "search") {
      if (f.capMin) tries.push(["Remove the minimum capacity", { capMin: null }]);
      if (f.capMax) tries.push(["Remove the maximum capacity", { capMax: null }]);
      if (f.type) tries.push(["Allow any type", { type: "" }]);
      if (f.building) tries.push(["Allow any building", { building: "" }]);
      if (f.floor != null) tries.push(["Allow any floor", { floor: null }]);
      if (f.start) tries.push(["Ignore the time window", { start: null, end: null }]);
      if (f.text) tries.push(["Clear the search text", { text: "" }]);
    } else {
      const len = f.end - f.start;
      const shift = (ms, label) => { const s = new Date(f.start.getTime() + ms); if (s > nowDate()) tries.push([label, { start: s, end: new Date(s.getTime() + len) }]); };
      shift(3600e3, "1 hour later"); shift(-3600e3, "1 hour earlier"); shift(86400e3, "Same time the next day");
      const bigger = await findFacilities({ ...f, capMin: null });
      const maxCap = bigger.reduce((m, r) => Math.max(m, r.capacity), 0);
      if (maxCap && maxCap < f.capMin) tries.push([`Lower the group size to ${maxCap}`, { capMin: maxCap }]);
    }
    /* One change at a time first; if none helps, pairs of changes; then "clear all filters". */
    const merge = (a, b) => ({ ...a, ...b, ...(a.equipment && b.equipment ? { equipment: a.equipment.filter(e => b.equipment.includes(e)) } : {}) });
    const out = [];
    const attempt = async (label, patch) => {
      const n = await countFacilities({ ...f, ...patch });
      if (n > 0) out.push({ label, count: n, patch: Object.fromEntries(Object.entries(patch).map(([k, v]) => [k === "text" ? "q" : k, v instanceof Date ? v.toISOString() : v])) });
    };
    for (const [label, patch] of tries) await attempt(label, patch);
    if (!out.length && kind === "search") {
      for (let i = 0; i < tries.length; i++) for (let j = i + 1; j < tries.length; j++)
        await attempt(`${tries[i][0]} and ${tries[j][0].charAt(0).toLowerCase() + tries[j][0].slice(1)}`, merge(tries[i][1], tries[j][1]));
      if (!out.length && tries.length) await attempt("Clear all filters", { text: "", type: "", building: "", floor: null, capMin: null, capMax: null, equipment: [], start: null, end: null });
    }
    return out.sort((a, b) => b.count - a.count).slice(0, 5);
  }

  /* US6: rule-based scoring. capacity fit 45 + equipment 25 + location 20 + history 10 = 100. */
  async function rank(user, f, preferredBuilding) {
    const rooms = await findFacilities(f);
    const hist = await q(`SELECT b.facility_id, f.building, count(*)::int AS n FROM bookings b LEFT JOIN facilities f ON f.id = b.facility_id
                          WHERE b.username = $1 AND b.status IN ${ACTIVE} GROUP BY 1, 2`, [user]);
    const byRoom = {}, byBuilding = {};
    for (const h of hist) { byRoom[h.facility_id] = h.n; byBuilding[h.building] = (byBuilding[h.building] || 0) + h.n; }
    return rooms.map(r => {
      const fit = f.capMin / r.capacity, reasons = [];
      reasons.push(fit >= 0.75 ? `${r.capacity} seats for ${f.capMin} people: close fit` : `${r.capacity} seats for ${f.capMin} people: larger than needed`);
      if (f.equipment.length) reasons.push("Has " + f.equipment.map(e => f.eqNames[e]).join(", "));
      let loc = 1;
      if (preferredBuilding) {
        loc = r.building === preferredBuilding ? 1 : 0;
        reasons.push(loc ? `In ${r.building}, your preferred building` : `In ${r.building}, not your preferred building`);
      }
      const h = byRoom[r.id] ? 1 : byBuilding[r.building] ? 0.5 : 0;
      if (byRoom[r.id]) reasons.push(`You have booked this room before (${plural(byRoom[r.id], "time")})`);
      else if (h) reasons.push(`You often book in ${r.building}`);
      reasons.push("Free for the whole requested time");
      const score = Math.round(45 * fit + 25 + 20 * loc + 10 * h);
      return { ...r, score, reasons };
    }).sort((a, b) => b.score - a.score || a.capacity - b.capacity || a.name.localeCompare(b.name));
  }

  async function recommendInput(i) {
    const eq = await resolveEquipment(i.equipment);
    const f = { capMin: posInt(i.capacity), equipment: eq.ids, eqNames: eq.names, start: time(i.start), end: time(i.end) };
    if (!f.capMin) fail("VALIDATION", "Enter how many people the room must hold (a whole number greater than 0).");
    if (!f.start || !f.end) fail("VALIDATION", "Choose the date, start time and end time.");
    if (f.end <= f.start) fail("VALIDATION", "End time must be after the start time.");
    return f;
  }

  const toBooking = r => ({ id: r.id, facilityId: r.facility_id, facilityName: r.facility_name, building: r.building || null, username: r.username, userName: r.user_name,
    start: new Date(r.start_ts).toISOString(), end: new Date(r.end_ts).toISOString(), purpose: r.purpose, attendees: r.attendees, status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
    decidedBy: r.decided_by_name || r.decided_by || null, decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null, note: r.decision_note || null,
    /* US16: a class from the university timetable is protected; US18: the requester's own rating of a completed booking */
    source: r.source || "user", protected: r.source === "timetable",
    feedback: r.fb_rating == null ? null : { rating: r.fb_rating, comment: r.fb_comment || "", createdAt: new Date(r.fb_at).toISOString() } });
  const BOOKING_SELECT = `SELECT b.*, u.name AS user_name, f.building, d.name AS decided_by_name, fb.rating AS fb_rating, fb.comment AS fb_comment, fb.created_at AS fb_at
    FROM bookings b JOIN users u USING (username)
    LEFT JOIN facilities f ON f.id = b.facility_id LEFT JOIN users d ON d.username = b.decided_by
    LEFT JOIN feedback fb ON fb.booking_id = b.id AND fb.user_id = b.username`;
  /* US17: the facility managers hear about a cancelled or changed CONFIRMED booking (not the one who did it). */
  async function notifyManagers(t, event, actor, outbox) {
    const managers = (await t.query("SELECT username FROM users WHERE role = 'Facility Manager' AND username <> $1 AND username <> $2 ORDER BY username", [actor, event.booking.username])).rows;
    for (const m of managers) await notifier.notify(t, { ...event, to: m.username, audience: "staff" }, outbox);
  }
  /* US17: a requester may cancel or change a CONFIRMED booking only until roles.cancel_min_hours before it starts.
     `h` is that limit (cancelLimit, read before any transaction is opened); staff are not held to it. */
  const cancelLimit = async s => STAFF.includes(s.role) ? 0 : (await policyOf(s.role)).cancel_min_hours;
  function nearTermCheck(h, b, verb) {
    if (b.status !== "Approved") return;
    if (new Date(b.start_ts).getTime() - now() < h * 3600e3)
      fail("POLICY", `A confirmed booking can be ${verb} until ${plural(h, "hour")} before it starts. ${b.id} starts sooner than that: ask a facility manager.`);
  }

  /* US5 + US7: validate a request and save it as Pending. `existing` is a request being resubmitted (US8) or a booking
     being changed (US17): it is updated in place and excluded from its own limit and conflict checks. `owner` is the
     requester when staff change someone else's booking (limits and policy are the requester's, not the staff member's). */
  async function placeBooking(s, d, existing, owner) {
    d = d || {}; owner = owner || s;
    const byStaff = owner.username !== s.username;
    const purpose = str(d.purpose), start = time(d.start), end = time(d.end), att = str(d.attendees);
    if (!start || !end) fail("VALIDATION", "Choose the date, start time and end time.");
    if (end <= start) fail("VALIDATION", "End time must be after the start time.");
    if (start.getTime() <= now()) fail("VALIDATION", "The start time must be in the future.");
    if (!purpose) fail("VALIDATION", "Enter the purpose of the booking.");
    if (purpose.length > 200) fail("VALIDATION", "Keep the purpose under 200 characters.");
    if (!posInt(att)) fail("VALIDATION", "Expected attendees must be a whole number greater than 0.");
    const attendees = Number(att), minutes = Math.round((end - start) / 60000);
    const p = await policyOf(owner.role);
    if (minutes > p.max_minutes)
      fail("POLICY", `${owner.role} accounts can book a room for at most ${fmtMinutes(p.max_minutes)} at a time. This request is ${fmtMinutes(minutes)}.`);
    /* A resubmitted request may ask for a new recommendation; a booking that is being changed keeps its room unless another is chosen. */
    const edit = !!existing && existing.status !== "Changes Requested";
    let facilityId = str(d.facilityId) || (edit ? existing.facility_id || "" : ""), recommended = false;
    if (!facilityId) {
      const eq = await resolveEquipment(d.equipment);
      const top = (await rank(owner.username, { capMin: attendees, equipment: eq.ids, eqNames: eq.names, start, end }, str(d.building)))[0];
      if (!top) fail("NO_MATCH", "No room is free for that time and group size. Try another time or a smaller group.");
      facilityId = top.id; recommended = true;
    }
    const self = existing ? existing.id : "";
    const asConflicts = rows => ({ conflicts: rows.map(c => ({ id: c.id, start: new Date(c.start_ts).toISOString(), end: new Date(c.end_ts).toISOString(), status: c.status })) });
    return txNotify(async (t, outbox) => {
      /* Locks serialise concurrent requests by the same user (limit) and for the same room (double booking). */
      await t.query("SELECT username FROM users WHERE username = $1 FOR UPDATE", [owner.username]);
      if (existing) {
        const cur = (await t.query("SELECT status FROM bookings WHERE id = $1 FOR UPDATE", [self])).rows[0];
        if (!cur || cur.status !== existing.status) fail("VALIDATION", `Request ${self} can no longer be edited.`);
      }
      const { n } = (await t.query(`SELECT count(*)::int AS n FROM bookings WHERE username = $1 AND status IN ${ACTIVE} AND end_ts > $2 AND id <> $3`, [owner.username, nowDate(), self])).rows[0];
      if (n >= p.max_active) fail("POLICY", `${owner.role} accounts can hold ${plural(p.max_active, "active booking")} at a time. ${byStaff ? owner.name + " has" : "You have"} ${n}.`);
      const f = (await t.query("SELECT id, name, capacity, status FROM facilities WHERE id = $1 FOR UPDATE", [facilityId])).rows[0];
      if (!f || f.status === "Inactive") fail("NOT_FOUND", "Facility not found.");
      if (f.status !== "Active") fail("VALIDATION", `${f.name} is under maintenance and cannot be booked.`);
      if (attendees > f.capacity) fail("CAPACITY", `${f.name} seats ${f.capacity}, but you expect ${attendees} people.`);
      const clash = (await t.query(`SELECT id, start_ts, end_ts, status FROM bookings WHERE facility_id = $1 AND status IN ${ACTIVE} AND id <> $4
                                    AND start_ts < $3 AND end_ts > $2 ORDER BY start_ts`, [f.id, start, end, self])).rows;
      if (clash.length) fail("CONFLICT", `${f.name} is already booked during that time.`, asConflicts(clash));
      const recurringClash = (await t.query(`SELECT rs.schedule_key AS id FROM recurring_room_schedule rs
        CROSS JOIN LATERAL generate_series((($2::timestamptz AT TIME ZONE 'Asia/Tashkent')::date), (($3::timestamptz AT TIME ZONE 'Asia/Tashkent')::date), interval '1 day') AS days(d)
        WHERE rs.facility_id=$1 AND rs.weekday=extract(isodow from d)::int AND d::date BETWEEN rs.start_date AND rs.end_date
          AND d + rs.start_minute * interval '1 minute' < $3::timestamptz AT TIME ZONE 'Asia/Tashkent'
          AND d + rs.end_minute * interval '1 minute' > $2::timestamptz AT TIME ZONE 'Asia/Tashkent' LIMIT 1`, [f.id, start, end])).rows[0];
      if (recurringClash) fail("CONFLICT", `${f.name} is reserved by the university timetable during that time.`);
      /* The same person cannot be in two rooms at once. */
      const mine = (await t.query(`SELECT id, facility_name, start_ts, end_ts, status FROM bookings WHERE username = $1 AND status IN ${ACTIVE} AND id <> $4
                                   AND start_ts < $3 AND end_ts > $2 ORDER BY start_ts`, [owner.username, start, end, self])).rows;
      if (mine.length) fail("CONFLICT", `${byStaff ? owner.name + " already has" : "You already have"} ${mine[0].facility_name} booked during that time (${mine[0].id}).`, asConflicts(mine));
      let row;
      if (edit) {
        /* US17: what changed, and whether a confirmed booking has to be approved again. A new room, a new time or a
           larger group needs re-approval; a new purpose or a smaller group does not. Staff changing someone else's
           booking decide it themselves, so it stays confirmed. */
        const moved = f.id !== existing.facility_id, retimed = start.getTime() !== new Date(existing.start_ts).getTime() || end.getTime() !== new Date(existing.end_ts).getTime();
        const changes = [];
        if (moved) changes.push(`room: ${existing.facility_name} → ${f.name}`);
        if (retimed) changes.push(`time: ${new Date(existing.start_ts).toISOString()}–${new Date(existing.end_ts).toISOString()} → ${start.toISOString()}–${end.toISOString()}`);
        if (attendees !== existing.attendees) changes.push(`attendees: ${existing.attendees} → ${attendees}`);
        if (purpose !== existing.purpose) changes.push(`purpose: ${existing.purpose} → ${purpose}`);
        if (!changes.length) fail("VALIDATION", "Nothing was changed. Change the room, the time, the number of attendees or the purpose.");
        const confirmed = existing.status === "Approved";
        const reapproval = confirmed && !byStaff && (moved || retimed || attendees > existing.attendees);
        const status = confirmed && !reapproval ? "Approved" : "Pending";
        const decided = status !== "Approved" ? [null, null, null] : byStaff ? [s.username, nowDate(), existing.decision_note] : [existing.decided_by, existing.decided_at, existing.decision_note];
        row = (await t.query(`UPDATE bookings SET facility_id = $2, facility_name = $3, start_ts = $4, end_ts = $5, purpose = $6, attendees = $7, status = $8,
                                decided_by = $9, decided_at = $10, decision_note = $11, reminder_sent_at = CASE WHEN start_ts = $4 THEN reminder_sent_at ELSE NULL END WHERE id = $1 RETURNING *`,
          [self, f.id, f.name, start, end, purpose, attendees, status, ...decided])).rows[0];
        await audit(s.username, "Booking modified", `${row.id} · ${changes.join("; ")} · ${reapproval ? "sent back for approval" : status === "Approved" ? "stays confirmed" : "pending"}` + (byStaff ? ` · booking of ${owner.username}` : ""), t);
        const event = { type: "Modified", booking: row, via: "edit", reapproval, actor: byStaff ? s.name : undefined, fromRoom: moved ? existing.facility_name : undefined };
        await notifier.notify(t, event, outbox);
        if (confirmed && !byStaff) await notifyManagers(t, { ...event, requester: owner.name }, s.username, outbox);
        return { ...toBooking((await t.query(`${BOOKING_SELECT} WHERE b.id = $1`, [row.id])).rows[0]), recommended, reapproval, changes };
      }
      if (existing) {
        row = (await t.query(`UPDATE bookings SET facility_id = $2, facility_name = $3, start_ts = $4, end_ts = $5, purpose = $6, attendees = $7, status = 'Pending',
                                decided_by = NULL, decided_at = NULL, decision_note = NULL, reminder_sent_at = NULL WHERE id = $1 RETURNING *`,
          [self, f.id, f.name, start, end, purpose, attendees])).rows[0];
        await audit(s.username, "Booking resubmitted", `${row.id} · ${f.name} · ${plural(attendees, "attendee")}`, t);
      } else {
        row = (await t.query(`INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status, created_at)
              VALUES ('REQ-' || $8 || '-' || lpad(nextval('booking_seq')::text, 4, '0'), $1,$2,$3,$4,$5,$6,$7,'Pending',$9) RETURNING *`,
          [f.id, f.name, owner.username, start, end, purpose, attendees, String(start.getFullYear()), nowDate()])).rows[0];
        await audit(s.username, "Booking requested", `${row.id} · ${f.name} · ${plural(attendees, "attendee")}`, t);
      }
      await notifier.notify(t, { type: existing ? "Modified" : "Submitted", booking: row }, outbox);
      return { ...toBooking({ ...row, user_name: owner.name }), recommended };
    });
  }

  /* US9/US10 helpers: the browser UTC offset (minutes) and local dates. */
  const tzOf = v => { const n = Number(str(v) || NaN); return Number.isInteger(n) && Math.abs(n) <= 14 * 60 ? n : new Date(now()).getTimezoneOffset(); };
  const dateDay = v => { const s = str(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) fail("VALIDATION", "Enter dates as YYYY-MM-DD."); return analytics.dayFromStr(s); };
  async function calendarRows() {
    return {
      calendar: await q("SELECT name, kind, to_char(start_date, 'YYYY-MM-DD') AS start, to_char(end_date, 'YYYY-MM-DD') AS end FROM academic_calendar ORDER BY start_date"),
      terms: await q("SELECT term, to_char(start_date, 'YYYY-MM-DD') AS start, to_char(end_date, 'YYYY-MM-DD') AS end, students FROM enrollment ORDER BY start_date")
    };
  }

  /* US11 helpers: an optimization run as the API returns it. */
  const toRun = (r, full) => ({ id: r.id, at: new Date(r.ts).toISOString(), username: r.username, userName: r.user_name || r.username, horizon: r.horizon, params: parseJson(r.params),
    from: new Date(r.range_start).toISOString(), to: new Date(r.range_end).toISOString(), status: r.status, summary: parseJson(r.summary),
    suggestionCount: r.n != null ? r.n : parseJson(r.suggestions).length, accepted: r.accepted || 0,
    decidedBy: r.decided_name || r.decided_by || null, decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    ...(full ? { suggestions: parseJson(r.suggestions), changes: r.changes || [] } : {}) });
  async function runOf(id) {
    const r = await one(`SELECT r.*, u.name AS user_name, d.name AS decided_name FROM optimization_runs r JOIN users u USING (username) LEFT JOIN users d ON d.username = r.decided_by WHERE r.id = $1`, [posInt(id) || 0]);
    if (!r) return null;
    r.changes = (await q("SELECT suggestion_id, booking_id, from_name, to_name, accepted_by, accepted_at, result FROM optimization_changes WHERE run_id = $1 ORDER BY id", [r.id]))
      .map(c => ({ suggestionId: c.suggestion_id, bookingId: c.booking_id, from: c.from_name, to: c.to_name, by: c.accepted_by, at: new Date(c.accepted_at).toISOString(), result: c.result }));
    r.accepted = r.changes.filter(c => c.result === "applied").length;
    return toRun(r, true);
  }
  /* US12 helpers: a validated [from, to) window of at most 93 days, and a booking as a calendar event. */
  function calendarRange(o) {
    o = o || {};
    const from = time(o.from), to = time(o.to);
    if (!from || !to) fail("VALIDATION", "Give the calendar range as from and to.");
    if (to <= from) fail("VALIDATION", "The end of the range must be after its start.");
    if (to - from > 93 * 86400e3) fail("VALIDATION", "Choose a range of at most three months.");
    return { from, to };
  }
  const toEvent = (b, s, full) => {
    /* US16: a timetable class is public information, so everyone sees which course it is */
    const own = b.username === s.username, show = own || full || b.source === "timetable";
    return { id: b.id, facilityId: b.facility_id, facilityName: b.facility_name, building: b.building || null, start: new Date(b.start_ts).toISOString(), end: new Date(b.end_ts).toISOString(),
      status: b.status, own, protected: b.source === "timetable", attendees: show ? b.attendees : null, purpose: show ? b.purpose : null, userName: show ? b.user_name : null, username: show ? b.username : null,
      title: show ? b.purpose : "Booked" };
  };

  /* US10 report without the role check (also used by the US11 optimizer). */
  async function occupancyReport(o) {
    o = o || {};
    const tz = tzOf(o.tz), t0 = Date.now();
    const today = analytics.dayOf(now(), tz);
    const fromDay = str(o.from) ? dateDay(o.from) : today - 29, toDay = str(o.to) ? dateDay(o.to) : today;
    if (toDay < fromDay) fail("VALIDATION", "The end date must be on or after the start date.");
    if (toDay - fromDay > 366) fail("VALIDATION", "Choose a range of at most one year.");
    const building = str(o.building), type = str(o.type);
    if (type && !TYPES.includes(type)) fail("VALIDATION", "Choose a facility type.");
    const p = [], where = ["status <> 'Inactive'"];
    if (building) { p.push(building); where.push(`building = $${p.length}`); }
    if (type) { p.push(type); where.push(`type = $${p.length}`); }
    const rooms = await q(`SELECT id, name, type, building, floor, capacity, status FROM facilities WHERE ${where.join(" AND ")} ORDER BY name`, p);
    const ids = rooms.map(r => r.id);
    /* the range in UTC, padded by a day on each side for time zones; analytics.js clips to the local days */
    const lo = new Date((fromDay - 1) * 86400e3), hi = new Date((toDay + 2) * 86400e3);
    const toBk = b => ({ id: b.id, facilityId: b.facility_id, start: new Date(b.start_ts).getTime(), end: new Date(b.end_ts).getTime(), attendees: b.attendees, purpose: b.purpose });
    const sel = "SELECT id, facility_id, start_ts, end_ts, attendees, purpose FROM bookings WHERE status = 'Approved' AND facility_id = ANY($1::text[])";
    const bookings = (await q(`${sel} AND start_ts < $3 AND end_ts > $2`, [ids, lo, hi])).map(toBk);
    const current = (await q(`${sel} AND start_ts <= $2 AND end_ts > $2`, [ids, nowDate()])).map(toBk);
    if (ids.length) {
      const recurring = await q(`SELECT rs.schedule_key AS id,rs.facility_id,
        ((d::date + rs.start_minute * interval '1 minute') AT TIME ZONE 'Asia/Tashkent') AS start_ts,
        ((d::date + rs.end_minute * interval '1 minute') AT TIME ZONE 'Asia/Tashkent') AS end_ts,
        1 AS attendees,'University timetable' AS purpose
        FROM recurring_room_schedule rs CROSS JOIN LATERAL generate_series(GREATEST(rs.start_date,$2::date),LEAST(rs.end_date,$3::date),interval '1 day') AS days(d)
        WHERE rs.facility_id=ANY($1::text[]) AND rs.weekday=extract(isodow from d)::int AND rs.start_date <= $3::date AND rs.end_date >= $2::date`, [ids, lo, hi]);
      const expanded = recurring.map(toBk);
      bookings.push(...expanded);
      const nowMs=now(); current.push(...expanded.filter(b=>b.start<=nowMs && b.end>nowMs));
    }
    const maintenance = (await q(`SELECT facility_id, start_ts, end_ts FROM maintenance_periods WHERE facility_id = ANY($1::text[])
                                  AND start_ts < GREATEST($3::timestamptz, $4::timestamptz) AND (end_ts IS NULL OR end_ts > LEAST($2::timestamptz, $4::timestamptz))`, [ids, lo, hi, nowDate()]))
      .map(m => ({ facilityId: m.facility_id, start: new Date(m.start_ts).getTime(), end: m.end_ts ? new Date(m.end_ts).getTime() : null }));
    return { ...analytics.occupancy({ rooms, bookings, maintenance, current, fromDay, toDay, nowMs: now(), tz }),
      building: building || null, type: type || null, ms: Date.now() - t0 };
  }
  /* US9 report without the role check (also used by the US11 optimizer). */
  async function forecastReport(o) {
    o = o || {};
    const tz = tzOf(o.tz), weeks = o.weeks == null || o.weeks === "" ? 8 : posInt(o.weeks), t0 = Date.now();
    if (!weeks || weeks > 26) fail("VALIDATION", "Forecast between 1 and 26 weeks ahead.");
    const today = analytics.dayOf(now(), tz), HIST = 12;
    const rooms = await q("SELECT id, name, type, building, floor, capacity FROM facilities WHERE status = 'Active' ORDER BY name");
    /* Demand = requested hours. Past: every request except cancelled ones (rejected requests were still demand).
       Future: only requests that still hold or may hold a room. */
    const rows = await q(`SELECT f.id, f.type, b.start_ts, b.end_ts FROM bookings b JOIN facilities f ON f.id = b.facility_id
                          WHERE b.status <> 'Cancelled' AND (b.start_ts < $3 OR b.status IN ('Pending', 'Approved', 'Changes Requested'))
                          AND b.start_ts >= $1 AND b.start_ts < $2`,
      [new Date((today - 7 * (HIST + 1) - 1) * 86400e3), new Date((today + 7 * (weeks + 1) + 1) * 86400e3), nowDate()]);
    const demand = rows.map(r => ({ facilityId: r.id, type: r.type, start: new Date(r.start_ts).getTime(), hours: (new Date(r.end_ts) - new Date(r.start_ts)) / 3600e3 }));
    const { calendar, terms } = await calendarRows();
    return { ...analytics.forecast({ rooms, demand, calendar, terms, nowMs: now(), tz, weeks, historyWeeks: HIST }), calendar, terms, ms: Date.now() - t0 };
  }

  /* US15: every figure of the admin analytics dashboard for one date range (local dates), computed from the live tables.
     Utilisation, hours by hour of day and the heat-map come from the US10 occupancy report; forecast vs actual is a
     back-test of the US9 forecast (analytics.forecastAccuracy); counts and the top rooms are aggregation queries. */
  async function analyticsReport(o) {
    o = o || {};
    const tz = tzOf(o.tz), t0 = Date.now(), DAY = analytics.DAY, today = analytics.dayOf(now(), tz), HIST = 12;
    const monthStart = today - (new Date(today * DAY).getUTCDate() - 1);
    const fromDay = str(o.from) ? dateDay(o.from) : monthStart, toDay = str(o.to) ? dateDay(o.to) : today;
    if (toDay < fromDay) fail("VALIDATION", "The end date must be on or after the start date.");
    if (toDay - fromDay > 366) fail("VALIDATION", "Choose a range of at most one year.");
    const from = new Date(fromDay * DAY + tz * 60000), to = new Date((toDay + 1) * DAY + tz * 60000); // [from, to) in UTC
    const occ = await occupancyReport({ tz, from: analytics.dayStr(fromDay), to: analytics.dayStr(toDay) });
    const [counts, pending, top, byHour, rooms, demandRows, cal] = await Promise.all([
      one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'Approved')::int AS approved, count(*) FILTER (WHERE status = 'Pending')::int AS pending,
             count(*) FILTER (WHERE status = 'Rejected')::int AS rejected, count(*) FILTER (WHERE status = 'Cancelled')::int AS cancelled,
             count(*) FILTER (WHERE status = 'Changes Requested')::int AS changes FROM bookings WHERE start_ts >= $1 AND start_ts < $2`, [from, to]),
      /* pending approvals: the whole backlog (every Pending row), how many of them fall in the period, and how many can still be decided */
      one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE start_ts >= $1 AND start_ts < $2)::int AS in_period,
             count(*) FILTER (WHERE start_ts > $3)::int AS open FROM bookings WHERE status = 'Pending'`, [from, to, nowDate()]),
      q(`SELECT b.facility_id AS id, coalesce(f.name, b.facility_name) AS name, f.building, f.type, f.capacity, count(*)::int AS requests,
           count(*) FILTER (WHERE b.status = 'Approved')::int AS approved, round((sum(extract(epoch FROM b.end_ts - b.start_ts)) / 3600.0)::numeric, 1)::float8 AS hours
         FROM bookings b LEFT JOIN facilities f ON f.id = b.facility_id
         WHERE b.start_ts >= $1 AND b.start_ts < $2 AND b.status <> 'Cancelled'
         GROUP BY b.facility_id, coalesce(f.name, b.facility_name), f.building, f.type, f.capacity
         ORDER BY requests DESC, hours DESC, name LIMIT 10`, [from, to]),
      q(`SELECT extract(hour FROM (start_ts - $3::int * interval '1 minute') AT TIME ZONE 'UTC')::int AS hour, count(*)::int AS requests
         FROM bookings WHERE start_ts >= $1 AND start_ts < $2 AND status <> 'Cancelled' GROUP BY 1`, [from, to, tz]),
      q("SELECT id, name, type, building, floor, capacity FROM facilities WHERE status = 'Active' ORDER BY name"),
      q(`SELECT f.type, b.start_ts, b.end_ts, b.created_at FROM bookings b JOIN facilities f ON f.id = b.facility_id
         WHERE b.status <> 'Cancelled' AND b.start_ts >= $1 AND b.start_ts < $2`, [new Date((fromDay - 7 * (HIST + 2)) * DAY), new Date((toDay + 8) * DAY)]),
      calendarRows()
    ]);
    const demand = demandRows.map(r => ({ type: r.type, start: new Date(r.start_ts).getTime(), hours: (new Date(r.end_ts) - new Date(r.start_ts)) / 3600e3, created: new Date(r.created_at).getTime() }));
    const forecast = analytics.forecastAccuracy({ rooms, demand, calendar: cal.calendar, terms: cal.terms, fromDay, toDay, nowMs: now(), tz, historyWeeks: HIST });
    const reqAt = Object.fromEntries(byHour.map(h => [h.hour, h.requests]));
    const hours = occ.hours.map(h => ({ hour: h.hour, utilization: h.utilization, requests: reqAt[h.hour] || 0 }));
    const busy = occ.overall.bookedHours > 0;
    return {
      from: occ.from, to: occ.to, days: toDay - fromDay + 1, openDays: occ.openDays, openHours: occ.openHours, generatedAt: nowDate().toISOString(),
      kpis: {
        utilization: occ.overall.utilization, bookedHours: occ.overall.bookedHours, availableHours: occ.overall.availableHours, rooms: occ.overall.rooms,
        pending: { total: pending.total, inPeriod: pending.in_period, open: pending.open },
        bookings: counts
      },
      topRooms: top.map(r => ({ id: r.id, name: r.name, building: r.building, type: r.type, capacity: r.capacity, requests: r.requests, approved: r.approved, hours: Number(r.hours) })),
      hours, heatmap: occ.heatmap,
      /* no confirmed booking in the period → there is no peak hour (never the first hour by default) */
      peakHour: busy ? occ.peakHour : null,
      peakRequests: counts.total - counts.cancelled > 0 ? hours.reduce((a, b) => b.requests > a.requests ? b : a, hours[0]) : null,
      forecast, feedback: await feedbackStats(from, to), ms: Date.now() - t0
    };
  }

  /* US19 helpers: the file format, a file name part, what the PDF template prints, and the file itself. */
  const exportFormat = f => ["pdf", "csv"].includes(str(f).toLowerCase()) ? str(f).toLowerCase() : fail("VALIDATION", "Choose PDF or CSV.");
  const fileSlug = v => str(v).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  const orgName = () => str(opts.university !== undefined ? opts.university : process.env.UNIVERSITY_NAME);
  const exportMeta = (s, o) => ({ by: `${s.name} (${s.role})`, generatedAt: now(), tz: tzOf((o || {}).tz), org: orgName() });
  const exportFile = (name, fmt, csv, pdf) => fmt === "csv" ? { filename: name + ".csv", type: "text/csv; charset=utf-8", body: csv() } : { filename: name + ".pdf", type: "application/pdf", body: pdf() };

  /* US18: ratings left in [from, to): how many, the average, the split between bookings and recommendations and the
     number of ratings per star. Averages are null when there is nothing to average. */
  async function feedbackStats(from, to) {
    const r = await one(`SELECT count(*)::int AS n, avg(rating)::float8 AS avg,
        count(booking_id)::int AS bn, (avg(rating) FILTER (WHERE booking_id IS NOT NULL))::float8 AS bavg,
        count(recommendation_id)::int AS rn, (avg(rating) FILTER (WHERE recommendation_id IS NOT NULL))::float8 AS ravg,
        count(*) FILTER (WHERE comment <> '')::int AS comments,
        ${[1, 2, 3, 4, 5].map(k => `count(*) FILTER (WHERE rating = ${k})::int AS s${k}`).join(", ")}
      FROM feedback WHERE created_at >= $1 AND created_at < $2`, [from, to]);
    const avg = v => v == null ? null : Math.round(v * 100) / 100;
    return { count: r.n, average: avg(r.avg), comments: r.comments, bookings: { count: r.bn, average: avg(r.bavg) }, recommendations: { count: r.rn, average: avg(r.ravg) },
      distribution: [1, 2, 3, 4, 5].map(k => ({ stars: k, count: r["s" + k] })) };
  }
  const toFeedback = r => ({ id: Number(r.id), rating: r.rating, comment: r.comment, bookingId: r.booking_id, recommendationId: r.recommendation_id, createdAt: new Date(r.created_at).toISOString() });

  /* US16: one import run as the API returns it. */
  const toImport = r => ({ id: r.id, at: new Date(r.ts).toISOString(), by: r.user_name || r.username, feed: r.feed, status: r.status, total: r.total, created: r.created, updated: r.updated,
    unchanged: r.unchanged, cancelled: r.cancelled, skipped: r.skipped, conflicts: r.conflicts, errors: parseJson(r.errors), ms: r.duration_ms });
  const feedUrl = () => str(opts.timetableUrl !== undefined ? opts.timetableUrl : process.env.TIMETABLE_FEED_URL);
  const feedHost = () => { try { return new URL(feedUrl()).host; } catch (e) { return "the configured feed"; } };
  /* US16: imports a feed (load() returns JSON / CSV text or the entries). Every class session becomes a Confirmed booking
     owned by the "timetable" account and marked source = 'timetable'. Idempotent: a session is found again by its key, so
     a second run changes nothing; a session that moved is updated, one marked cancelled is cancelled. An ad-hoc booking
     in a slot the timetable claims is cancelled (the timetable takes precedence), its requester is notified and the
     case is written to the conflict report. The run is logged with its counts and errors, also when it fails. */
  async function importFeed(actor, feed, load) {
    const t0 = Date.now(), outbox = [];
    const logFailed = async message => toImport(await one(`INSERT INTO timetable_imports (ts, username, feed, status, errors, duration_ms) VALUES ($1,$2,$3,'Failed',$4::jsonb,$5) RETURNING *`,
      [nowDate(), actor, feed, JSON.stringify([{ entry: null, message }]), Date.now() - t0]));
    let parsed;
    try { parsed = timetable.parseFeed(await load()); }
    catch (e) {
      if (!e.feed) throw e;
      const run = await logFailed(e.message);
      await audit(actor, "Timetable import failed", `#${run.id} · ${feed} · ${e.message}`);
      fail(e.down ? "FEED_UNAVAILABLE" : "VALIDATION", e.message, { run });
    }
    const errors = parsed.errors.slice(), c = { created: 0, updated: 0, unchanged: 0, cancelled: 0, skipped: 0, conflicts: 0 };
    const lc = v => String(v).toLowerCase();
    let id;
    try {
      id = await db.tx(async t => {
        await t.query("SELECT pg_advisory_xact_lock(20261204)"); // one import at a time
        await t.query("INSERT INTO users (username, name, email, role) VALUES ($1,$2,$3,$4) ON CONFLICT (username) DO NOTHING", TIMETABLE_USER);
        const run = (await t.query("INSERT INTO timetable_imports (ts, username, feed, status) VALUES ($1,$2,$3,'Completed') RETURNING id", [nowDate(), actor, feed])).rows[0].id;
        const rooms = (await t.query("SELECT id, name, capacity, status FROM facilities")).rows;
        const roomOf = v => rooms.find(r => r.id === v) || rooms.find(r => lc(r.name) === lc(v)) || rooms.find(r => lc(r.name.split(" ")[0]) === lc(v));
        const known = Object.fromEntries((await t.query("SELECT * FROM bookings WHERE timetable_key = ANY($1::text[])", [parsed.entries.map(e => e.key)])).rows.map(b => [b.timetable_key, b]));
        const locked = new Set();
        for (const e of parsed.entries) {
          const cur = known[e.key], err = message => errors.push({ entry: e.label, message });
          if (e.cancelled) {
            if (cur && ["Pending", "Approved"].includes(cur.status)) {
              await t.query("UPDATE bookings SET status = 'Cancelled', decided_by = NULL, decided_at = $2, decision_note = 'Removed from the university timetable' WHERE id = $1", [cur.id, nowDate()]);
              c.cancelled++;
            } else c.unchanged++;
            continue;
          }
          const room = roomOf(e.room);
          if (!room || room.status === "Inactive") { err(`Room "${e.room}" is not in the facility catalogue.`); continue; }
          const attendees = e.attendees || room.capacity;
          if (attendees > room.capacity) { err(`${room.name} seats ${room.capacity}, but the class has ${attendees} students.`); continue; }
          /* a class that staff cancelled in the app stays cancelled until the registrar changes it */
          const keptCancelled = cur && cur.status === "Cancelled" && cur.decided_by;
          const same = cur && cur.facility_id === room.id && new Date(cur.start_ts).getTime() === e.start.getTime() && new Date(cur.end_ts).getTime() === e.end.getTime()
            && cur.purpose === e.purpose && cur.attendees === attendees;
          if (same && (cur.status === "Approved" || keptCancelled)) { c.unchanged++; continue; }
          if (e.end.getTime() <= now()) { cur ? c.unchanged++ : c.skipped++; continue; } // a class that is over is never written
          if (room.status !== "Active") { err(`${room.name} is under maintenance, so the class cannot be placed there.`); continue; }
          if (!locked.has(room.id)) { await t.query("SELECT id FROM facilities WHERE id = $1 FOR UPDATE", [room.id]); locked.add(room.id); }
          const clash = (await t.query(`SELECT b.*, u.name AS user_name FROM bookings b JOIN users u USING (username) WHERE b.facility_id = $1 AND b.status IN ${ACTIVE} AND b.id <> $4
                                        AND b.start_ts < $3 AND b.end_ts > $2 ORDER BY b.start_ts`, [room.id, e.start, e.end, cur ? cur.id : ""])).rows;
          const other = clash.find(b => b.source === "timetable");
          if (other) { err(`Clashes with another timetable class in ${room.name} at that time (${other.purpose}, ${other.id}).`); continue; }
          for (const b of clash)
            await t.query("UPDATE bookings SET status = 'Cancelled', decided_by = NULL, decided_at = $2, decision_note = $3 WHERE id = $1", [b.id, nowDate(), ("The official timetable has a class in the room: " + e.purpose).slice(0, 200)]);
          const note = "Imported from the university timetable";
          const row = cur
            ? (await t.query(`UPDATE bookings SET facility_id = $2, facility_name = $3, start_ts = $4, end_ts = $5, purpose = $6, attendees = $7, status = 'Approved', source = 'timetable',
                                decided_by = NULL, decided_at = $8, decision_note = $9 WHERE id = $1 RETURNING *`, [cur.id, room.id, room.name, e.start, e.end, e.purpose, attendees, nowDate(), note])).rows[0]
            : (await t.query(`INSERT INTO bookings (id, facility_id, facility_name, username, start_ts, end_ts, purpose, attendees, status, created_at, decided_at, decision_note, source, timetable_key)
                              VALUES ('TT-' || $8 || '-' || lpad(nextval('booking_seq')::text, 4, '0'), $1,$2,$3,$4,$5,$6,$7,'Approved',$9,$9,$10,'timetable',$11) RETURNING *`,
                [room.id, room.name, TIMETABLE_USER[0], e.start, e.end, e.purpose, attendees, String(e.start.getFullYear()), nowDate(), note, e.key])).rows[0];
          cur ? c.updated++ : c.created++;
          for (const b of clash) {
            await t.query(`INSERT INTO timetable_conflicts (import_id, timetable_key, class_booking, class_purpose, facility_id, facility_name, start_ts, end_ts, booking_id, booking_user,
                             booking_purpose, booking_start, booking_end, booking_status, resolution, created_at)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
              [run, e.key, row.id, e.purpose, room.id, room.name, e.start, e.end, b.id, b.username, b.purpose, b.start_ts, b.end_ts, b.status,
                "Timetable took precedence: the ad-hoc booking was cancelled and its requester notified.", nowDate()]);
            await audit(actor, "Booking cancelled by timetable import", `${b.id} · ${room.name} · booking of ${b.username} (${b.status}) · class ${row.id} ${e.purpose}`, t);
            await notifier.notify(t, { type: "Cancelled", booking: { ...b, status: "Cancelled" }, via: "timetable", note: e.purpose }, outbox);
            c.conflicts++;
          }
        }
        await t.query(`UPDATE timetable_imports SET status = $2, total = $3, created = $4, updated = $5, unchanged = $6, cancelled = $7, skipped = $8, conflicts = $9, errors = $10::jsonb, duration_ms = $11 WHERE id = $1`,
          [run, errors.length ? "Completed with errors" : "Completed", parsed.total, c.created, c.updated, c.unchanged, c.cancelled, c.skipped, c.conflicts, JSON.stringify(errors.slice(0, 200)), Date.now() - t0]);
        await audit(actor, "Timetable imported", `#${run} · ${feed} · ${parsed.total} entries: ${c.created} created, ${c.updated} updated, ${c.unchanged} unchanged, ${c.cancelled} cancelled, ${c.skipped} skipped, ${plural(c.conflicts, "conflict")}, ${plural(errors.length, "error")}`, t);
        return run;
      });
    } catch (e) {
      /* nothing was written (the transaction rolled back); the failure itself is still logged */
      const message = e && e.code === "23P01" ? "A room was booked while the import was running. Run the import again." : "The import stopped: " + (e && e.message);
      const run = await logFailed(message);
      await audit(actor, "Timetable import failed", `#${run.id} · ${feed} · ${message}`);
      if (e && e.code === "23P01") fail("CONFLICT", message, { run });
      throw e;
    }
    await notifier.deliver(outbox);
    return toImport(await one("SELECT i.*, u.name AS user_name FROM timetable_imports i LEFT JOIN users u USING (username) WHERE i.id = $1", [id]));
  }

  const api = {
    /* ===================== US1: Login & Authentication ===================== */
    async login(username, password) {
      username = str(username).toLowerCase();
      if (!username || !password) fail("VALIDATION", "Enter your username and password.");
      if (ssoDown) { await logLogin(username, false, "SSO unavailable"); fail("SSO_DOWN", "The university sign-in service is unavailable. Try again in a few minutes."); }
      const lock = await one("SELECT fails, locked_until FROM login_locks WHERE username = $1", [username]);
      if (lock && lock.locked_until && new Date(lock.locked_until).getTime() > now()) {
        await logLogin(username, false, "Blocked by rate limit");
        fail("RATE_LIMIT", `Too many failed attempts. Try again in ${Math.ceil((new Date(lock.locked_until).getTime() - now()) / 1000)} seconds.`);
      }
      /* An e-mail address is a self-registered account (Supabase Auth); anything else is a university SSO username. */
      let acc = null;
      if (!username.includes("@")) acc = SSO.verify(username, String(password));
      else if (accounts) {
        try { const a = await accounts.signIn(username, String(password)); acc = { username, name: a.name || username.split("@")[0], email: a.email }; }
        catch (e) {
          if (e.kind === "unconfirmed") {
            await logLogin(username, false, "E-mail address not confirmed");
            fail("UNCONFIRMED", "Confirm your e-mail address first: open the link in the message we sent you.", { email: username });
          }
          if (e.kind !== "invalid") { await logLogin(username, false, "Sign-in service unavailable"); authFail(e); }
        }
      }
      if (!acc) {
        const fails = (lock ? lock.fails : 0) + 1, locked = fails >= MAX_FAILS;
        await db.query(`INSERT INTO login_locks (username, fails, locked_until) VALUES ($1,$2,$3)
                        ON CONFLICT (username) DO UPDATE SET fails = EXCLUDED.fails, locked_until = EXCLUDED.locked_until`,
          [username, locked ? 0 : fails, locked ? new Date(now() + LOCK_SECONDS * 1000) : null]);
        await logLogin(username, false, "Invalid credentials");
        if (locked) await logLogin(username, false, `Locked for ${LOCK_SECONDS} s after ${MAX_FAILS} failed attempts`);
        fail("INVALID", "Invalid username or password");
      }
      await db.query("DELETE FROM login_locks WHERE username = $1", [username]);
      /* First sign-in creates the user with the default role. The role is read here and fixed for this session (US2). */
      const u = await one(`INSERT INTO users (username, name, email, role) VALUES ($1,$2,$3,'Student')
                           ON CONFLICT (username) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email RETURNING username, name, email, role`,
        [username, acc.name, acc.email]);
      const token = crypto.randomBytes(32).toString("hex");
      await db.query("DELETE FROM sessions WHERE last_seen < $1", [new Date(now() - SESSION_MINUTES * 60000)]);
      await db.query("INSERT INTO sessions (token_hash, username, role, created_at, last_seen) VALUES ($1,$2,$3,$4,$4)", [hash(token), u.username, u.role, nowDate()]);
      await logLogin(username, true, "Signed in as " + u.role);
      return { redirect: "dashboard", token, user: { username: u.username, name: u.name, role: u.role } };
    },
    /* Registration: Supabase Auth creates the account and e-mails the confirmation link. The row in `users` (role
       Student) is created at the first sign-in, as for SSO accounts. */
    registrationEnabled() { return !!accounts; },
    async register(input, redirectTo) {
      const i = input || {}, name = str(i.name).replace(/\s+/g, " "), email = str(i.email).toLowerCase(), password = String(i.password == null ? "" : i.password);
      if (!accounts) fail("NOT_CONFIGURED", "Registration is not set up on this server yet.");
      if (name.length < 2 || name.length > 80) fail("VALIDATION", "Enter your full name (2 to 80 characters).");
      if (email.length > 254 || !EMAIL_RE.test(email)) fail("VALIDATION", "Enter a valid e-mail address.");
      if (password.length < MIN_PASSWORD) fail("VALIDATION", `Choose a password of at least ${MIN_PASSWORD} characters.`);
      if (password.length > 72) fail("VALIDATION", "Choose a password of at most 72 characters.");
      let r;
      try { r = await accounts.signUp({ email, password, name, redirectTo }); }
      catch (e) {
        if (e.kind === "exists") fail("VALIDATION", "An account with this e-mail address already exists. Log in instead.");
        authFail(e);
      }
      await logLogin(email, true, r.confirmed ? "Registered" : "Registered; confirmation e-mail requested");
      return { ok: true, email, needsConfirmation: !r.confirmed };
    },
    async resendConfirmation(emailInput, redirectTo) {
      const email = str(emailInput).toLowerCase();
      if (!accounts) fail("NOT_CONFIGURED", "Registration is not set up on this server yet.");
      if (email.length > 254 || !EMAIL_RE.test(email)) fail("VALIDATION", "Enter a valid e-mail address.");
      try { await accounts.resend(email, redirectTo); } catch (e) { authFail(e); }
      return { ok: true, email };
    },
    async logout(token) {
      if (token) {
        const s = await one("DELETE FROM sessions WHERE token_hash = $1 RETURNING username", [hash(String(token))]);
        if (s) await logLogin(s.username, true, "Logged out");
      }
      return { redirect: "login" };
    },
    async me(token) {
      const s = await auth(token), p = await policyOf(s.role);
      const { n } = await one(`SELECT count(*)::int AS n FROM bookings WHERE username = $1 AND status IN ${ACTIVE} AND end_ts > $2`, [s.username, nowDate()]);
      return { username: s.username, name: s.name, email: s.email, role: s.role, limits: { active: n, maxActive: p.max_active, maxMinutes: p.max_minutes, cancelMinHours: STAFF.includes(s.role) ? 0 : p.cancel_min_hours },
        unread: await unreadCount(s.username) };
    },

    /* ===================== US2: User Role Management ===================== */
    async listUsers(token) {
      await auth(token, "Admin");
      return q(`SELECT u.username, u.name, u.email, u.role, r.max_active AS "maxActive", r.max_minutes AS "maxMinutes"
                FROM users u JOIN roles r ON r.name = u.role ORDER BY r.sort_order, u.username`);
    },
    async setRole(token, username, role) {
      const s = await auth(token, "Admin");
      if (!ROLES.includes(role)) fail("VALIDATION", "Unknown role.");
      if (username === s.username) fail("VALIDATION", "You cannot change your own role. Ask another Admin.");
      const u = await one("SELECT username, name, role FROM users WHERE username = $1", [username]);
      if (!u) fail("NOT_FOUND", "User not found.");
      if (u.role === role) return u;
      await db.query("UPDATE users SET role = $2 WHERE username = $1", [username, role]);
      await audit(s.username, "Role changed", `${username}: ${u.role} → ${role}`);
      return { ...u, role };
    },
    async policy() { return q(`SELECT name AS role, max_active AS "maxActive", max_minutes AS "maxMinutes", cancel_min_hours AS "cancelMinHours" FROM roles ORDER BY sort_order`); },
    async logs(token) {
      await auth(token, "Admin");
      return {
        audit: await q("SELECT ts, username AS user, action, detail FROM audit_log ORDER BY id DESC LIMIT 50"),
        loginLog: await q("SELECT ts, username, ok, detail FROM login_log ORDER BY id DESC LIMIT 50")
      };
    },

    /* ===================== US3: Facility Inventory Management ===================== */
    async listFacilities(token) { await auth(token, ...STAFF); return findFacilities({ includeInactive: true }); },
    async saveFacility(token, d) {
      const s = await auth(token, ...STAFF);
      d = d || {};
      const name = str(d.name), building = str(d.building), cap = str(d.capacity), floor = str(d.floor);
      if (!name) fail("VALIDATION", "Name is required.");
      if (!TYPES.includes(d.type)) fail("VALIDATION", "Choose a facility type.");
      if (!posInt(cap)) fail("VALIDATION", "Capacity must be a whole number greater than 0.");
      if (!building) fail("VALIDATION", "Building is required.");
      if (floor && !/^-?\d+$/.test(floor)) fail("VALIDATION", "Floor must be a whole number.");
      if (!STATUSES.includes(d.status)) fail("VALIDATION", "Choose a status.");
      /* US14: equipment comes as catalogue ids (or names); only catalogue items are stored, in catalogue order. */
      const wanted = (await resolveEquipment(d.equipment)).ids;
      const items = (await catalogue()).filter(e => wanted.includes(e.id));
      const rec = { name, type: d.type, capacity: Number(cap), building, floor: floor ? Number(floor) : 0, status: d.status, equipment: items.map(e => e.name) };
      const clash = await one("SELECT id FROM facilities WHERE lower(name) = lower($1) AND id <> $2", [name, d.id || ""]);
      if (clash) fail("VALIDATION", "A facility with this name already exists.");
      const old = d.id ? await getFacilityRow(d.id) : null;
      if (d.id && !old) fail("NOT_FOUND", "Facility not found.");
      return txNotify(async (t, outbox) => {
        let id = d.id, action, detail, cancelled = 0;
        if (id) {
          /* Bookings this edit would make invalid: all of them if the room leaves service, else those larger than the new capacity. */
          await t.query("SELECT id FROM facilities WHERE id = $1 FOR UPDATE", [id]);
          const hit = (await t.query(`SELECT b.*, u.name AS user_name FROM bookings b JOIN users u USING (username)
              WHERE b.facility_id = $1 AND b.status IN ${ACTIVE} AND b.end_ts > $2 AND ($3 OR b.attendees > $4) ORDER BY b.start_ts`,
            [id, nowDate(), rec.status !== "Active", rec.capacity])).rows;
          if (hit.length) {
            const why = rec.status !== "Active" ? `setting it to ${rec.status}` : `reducing it to ${rec.capacity} seats`;
            if (!d.force) fail("HAS_BOOKINGS", `${plural(hit.length, "future booking")} would become invalid by ${why}.`,
              { conflicts: hit.map(b => ({ id: b.id, start: new Date(b.start_ts).toISOString(), end: new Date(b.end_ts).toISOString(), status: b.status, user: b.user_name, attendees: b.attendees })) });
            if (s.role !== "Admin") fail("ACCESS_DENIED", "Access Denied");
            await t.query("UPDATE bookings SET status = 'Cancelled' WHERE id = ANY($1)", [hit.map(b => b.id)]);
            for (const b of hit) await notifier.notify(t, { type: "Cancelled", booking: { ...b, status: "Cancelled" }, via: "facility-edit", actor: s.name }, outbox);
            cancelled = hit.length;
          }
          await t.query("UPDATE facilities SET name=$2, type=$3, capacity=$4, building=$5, floor=$6, status=$7 WHERE id=$1", [id, rec.name, rec.type, rec.capacity, rec.building, rec.floor, rec.status]);
          /* US10: a status change to / from Under Maintenance opens / closes a maintenance period. */
          if (old.status !== rec.status && rec.status === "Under Maintenance")
            await t.query("INSERT INTO maintenance_periods (facility_id, start_ts, reason) VALUES ($1,$2,$3)", [id, nowDate(), `Set by ${s.username}`]);
          if (old.status === "Under Maintenance" && rec.status !== "Under Maintenance")
            await t.query("UPDATE maintenance_periods SET end_ts = $2 WHERE facility_id = $1 AND end_ts IS NULL AND start_ts < $2", [id, nowDate()]);
          await t.query("DELETE FROM facility_equipment WHERE facility_id = $1", [id]);
          const changes = Object.keys(rec).filter(k => JSON.stringify(old[k]) !== JSON.stringify(rec[k]))
            .map(k => `${k}: ${[].concat(old[k]).join(", ") || "—"} → ${[].concat(rec[k]).join(", ") || "—"}`);
          action = changes.length ? "Facility updated" : null;
          detail = `${id} ${rec.name} · ${changes.join("; ")}` + (cancelled ? ` · ${plural(cancelled, "booking")} cancelled` : "");
        } else {
          id = (await t.query(`INSERT INTO facilities (id, name, type, capacity, building, floor, status)
                VALUES ('F-' || lpad(nextval('facility_seq')::text, 3, '0'), $1,$2,$3,$4,$5,$6) RETURNING id`,
            [rec.name, rec.type, rec.capacity, rec.building, rec.floor, rec.status])).rows[0].id;
          if (rec.status === "Under Maintenance")
            await t.query("INSERT INTO maintenance_periods (facility_id, start_ts, reason) VALUES ($1,$2,$3)", [id, nowDate(), `Set by ${s.username}`]);
          action = "Facility created"; detail = `${id} ${rec.name} · ${rec.type}, ${rec.capacity} seats, ${rec.building}`;
        }
        for (const e of items) await t.query("INSERT INTO facility_equipment (facility_id, equipment_id) VALUES ($1,$2)", [id, e.id]);
        if (action) await audit(s.username, action, detail, t);
        return { id, ...rec, equipmentIds: items.map(e => e.id), cancelled };
      });
    },
    async futureBookings(token, id) { await auth(token, ...STAFF); return futureBookingsOf(id); },
    async deleteFacility(token, id, o) {
      const s = await auth(token, ...STAFF), force = !!(o && o.force);
      return txNotify(async (t, outbox) => {
        const f = (await t.query("SELECT id, name FROM facilities WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!f) fail("NOT_FOUND", "Facility not found.");
        const conflicts = await futureBookingsOf(id, t);
        if (conflicts.length && !force) fail("HAS_BOOKINGS", `${f.name} cannot be deleted: it has ${plural(conflicts.length, "future booking")}.`, { conflicts });
        if (conflicts.length && s.role !== "Admin") fail("ACCESS_DENIED", "Access Denied");
        const gone = (await t.query(`UPDATE bookings SET status = 'Cancelled' WHERE facility_id = $1 AND status IN ${ACTIVE} AND end_ts > $2 RETURNING *`, [id, nowDate()])).rows;
        for (const b of gone) await notifier.notify(t, { type: "Cancelled", booking: b, via: "facility-delete", actor: s.name }, outbox);
        await t.query("DELETE FROM facilities WHERE id = $1", [id]);
        await audit(s.username, conflicts.length ? "Facility force-deleted" : "Facility deleted",
          `${f.id} ${f.name}` + (conflicts.length ? ` · ${plural(conflicts.length, "booking")} cancelled` : ""), t);
        return { deleted: f.id, cancelled: conflicts.length };
      });
    },

    /* ===================== US14: Equipment catalogue (read: everyone; edit: Admin / Facility Manager) ===================== */
    async listEquipment(token) { await auth(token); return catalogue(); },
    /* Adds an item (no id) or renames one. Names are unique regardless of case. */
    async saveEquipment(token, d) {
      const s = await auth(token, ...STAFF);
      d = d || {};
      const name = str(d.name).replace(/\s+/g, " "), hasId = d.id != null && d.id !== "", id = hasId ? posInt(d.id) : null;
      if (hasId && !id) fail("NOT_FOUND", "Equipment item not found.");
      if (!name) fail("VALIDATION", "Enter the equipment name.");
      if (name.length > 60) fail("VALIDATION", "Keep the equipment name under 60 characters.");
      return db.tx(async t => {
        const old = id ? (await t.query("SELECT id, name FROM equipment WHERE id = $1 FOR UPDATE", [id])).rows[0] : null;
        if (id && !old) fail("NOT_FOUND", "Equipment item not found.");
        const clash = (await t.query("SELECT id FROM equipment WHERE lower(name) = lower($1) AND id <> $2", [name, id || 0])).rows[0];
        if (clash) fail("VALIDATION", `"${name}" is already in the equipment catalogue.`);
        let row;
        if (old) {
          row = (await t.query("UPDATE equipment SET name = $2 WHERE id = $1 RETURNING id, name", [id, name])).rows[0];
          if (old.name !== name) await audit(s.username, "Equipment renamed", `#${id}: ${old.name} → ${name}`, t);
        } else {
          row = (await t.query("INSERT INTO equipment (name, sort_order) SELECT $1, coalesce(max(sort_order), -1) + 1 FROM equipment RETURNING id, name", [name])).rows[0];
          await audit(s.username, "Equipment added", `#${row.id} ${name}`, t);
        }
        return (await catalogue(t)).find(e => e.id === row.id);
      });
    },
    /* Removing an item that rooms still have is blocked unless forced; forcing also removes it from those rooms. */
    async deleteEquipment(token, id, o) {
      const s = await auth(token, ...STAFF), force = !!(o && o.force);
      return db.tx(async t => {
        const e = (await t.query("SELECT id, name FROM equipment WHERE id = $1 FOR UPDATE", [posInt(id) || 0])).rows[0];
        if (!e) fail("NOT_FOUND", "Equipment item not found.");
        const rooms = (await t.query("SELECT f.name FROM facility_equipment fe JOIN facilities f ON f.id = fe.facility_id WHERE fe.equipment_id = $1 ORDER BY f.name", [e.id])).rows.map(r => r.name);
        if (rooms.length && !force) fail("IN_USE", `${plural(rooms.length, "facility", "facilities")} still list ${e.name}.`, { facilities: rooms });
        await t.query("DELETE FROM equipment WHERE id = $1", [e.id]);
        await audit(s.username, "Equipment removed", `#${e.id} ${e.name}` + (rooms.length ? ` · removed from ${plural(rooms.length, "facility", "facilities")}` : ""), t);
        return { deleted: e.id, name: e.name, facilities: rooms.length };
      });
    },

    /* ===================== US4: Search & Browse Facilities ===================== */
    async search(token, input) {
      await auth(token);
      const f = await searchFilters(input), t0 = Date.now();
      const results = await findFacilities(f);
      return { results, suggestions: results.length ? [] : await relaxations(f, "search"), message: results.length ? null : "No facilities match your criteria", ms: Date.now() - t0 };
    },
    async facility(token, id) {
      const s = await auth(token), staff = STAFF.includes(s.role);
      const f = await getFacilityRow(id, staff);
      if (!f) fail("NOT_FOUND", "Facility not found.");
      const sched = await q(`SELECT start_ts, end_ts, status, purpose FROM bookings WHERE facility_id = $1 AND status IN ${ACTIVE}
                             AND end_ts > $2 AND start_ts < $3 ORDER BY start_ts`, [id, nowDate(), new Date(now() + 14 * 86400e3)]);
      return { ...f, schedule: sched.map(b => ({ start: new Date(b.start_ts).toISOString(), end: new Date(b.end_ts).toISOString(), status: b.status, purpose: staff ? b.purpose : null })) };
    },
    async filterOptions(token) {
      await auth(token);
      return {
        buildings: (await q("SELECT DISTINCT building FROM facilities WHERE status <> 'Inactive' ORDER BY building")).map(r => r.building),
        floors: (await q("SELECT DISTINCT floor FROM facilities WHERE status <> 'Inactive' ORDER BY floor")).map(r => r.floor),
        equipment: (await catalogue()).map(e => ({ id: e.id, name: e.name }))
      };
    },

    /* ===================== US5: Request Facility Allocation ===================== */
    async createBooking(token, d) { return placeBooking(await auth(token), d, null); },
    /* US8: the requester edits a request that staff sent back ("Changes Requested") and submits it again. */
    async resubmitBooking(token, id, d) {
      const s = await auth(token);
      const b = await one("SELECT * FROM bookings WHERE id = $1", [str(id)]);
      if (!b || b.username !== s.username) fail("NOT_FOUND", "Request not found.");
      if (b.status !== "Changes Requested") fail("VALIDATION", `Request ${b.id} is ${b.status.toLowerCase()}; only requests with changes requested can be edited.`);
      return placeBooking(s, d, b);
    },
    /* ===================== US17: Cancel / Modify Booking ===================== */
    /* The requester cancels their own request or booking (Pending, Changes Requested or Approved) before it starts; a
       confirmed one only until the policy limit (roles.cancel_min_hours). Admin / Facility Manager can cancel anyone's
       booking and must give a reason. A timetable class (US16) cannot be cancelled by ordinary users. The slot is free
       the moment the status changes; the action is audited and the requester (and the facility managers, for a
       confirmed booking) notified. */
    async cancelBooking(token, id, reason) {
      const s = await auth(token), staff = STAFF.includes(s.role), limit = await cancelLimit(s);
      reason = str(reason);
      if (reason.length > 200) fail("VALIDATION", "Keep the reason under 200 characters.");
      return txNotify(async (t, outbox) => {
        const b = (await t.query("SELECT b.*, u.name AS user_name FROM bookings b JOIN users u USING (username) WHERE b.id = $1 FOR UPDATE OF b", [str(id)])).rows[0];
        if (!b) fail("NOT_FOUND", "Request not found.");
        const own = b.username === s.username, isClass = b.source === "timetable";
        if (isClass && !staff) fail("PROTECTED", `${b.id} is protected by the official university timetable and cannot be cancelled. Timetable classes are changed by the registrar.`);
        if (!own && !staff) fail("ACCESS_DENIED", "You can only manage your own bookings");
        if (!OPEN.includes(b.status)) fail("VALIDATION", `Request ${b.id} is already ${b.status.toLowerCase()}.`);
        if (new Date(b.start_ts).getTime() <= now()) fail("VALIDATION", `Request ${b.id} has already started and can no longer be cancelled.`);
        if (own) nearTermCheck(limit, b, "cancelled");
        if (!own && !reason) fail("VALIDATION", "Enter a reason for the cancellation. The requester will see it.");
        if (own) await t.query("UPDATE bookings SET status = 'Cancelled', decided_by = NULL, decided_at = $2, decision_note = 'Cancelled by the requester' WHERE id = $1", [b.id, nowDate()]);
        else await t.query("UPDATE bookings SET status = 'Cancelled', decided_by = $2, decided_at = $3, decision_note = $4 WHERE id = $1", [b.id, s.username, nowDate(), reason]);
        await audit(s.username, "Booking cancelled", `${b.id} · ${b.facility_name} · ` + (own ? "cancelled by the requester" : `${isClass ? "timetable class" : "booking of " + b.username} · cancelled by staff · ${reason}`), t);
        const after = { ...b, status: "Cancelled" };
        if (own) {
          await notifier.notify(t, { type: "Cancelled", booking: after, via: "requester" }, outbox);
          if (b.status === "Approved") await notifyManagers(t, { type: "Cancelled", booking: after, requester: b.user_name }, s.username, outbox);
        } else if (!isClass) await notifier.notify(t, { type: "Cancelled", booking: after, via: "staff", actor: s.name, note: reason }, outbox);
        return toBooking((await t.query(`${BOOKING_SELECT} WHERE b.id = $1`, [b.id])).rows[0]);
      });
    },
    /* Change the room, time, attendees or purpose of a Pending or Approved booking (or resubmit one that was sent back).
       Same ownership, timetable and near-term rules as cancelling; every change passes the conflict, capacity and policy
       checks again. A confirmed booking goes back to Pending when its room or time changes or the group grows. */
    async modifyBooking(token, id, d) {
      const s = await auth(token), staff = STAFF.includes(s.role);
      const b = await one("SELECT b.*, u.name AS user_name, u.role AS user_role FROM bookings b JOIN users u USING (username) WHERE b.id = $1", [str(id)]);
      if (!b) fail("NOT_FOUND", "Request not found.");
      const own = b.username === s.username;
      if (b.source === "timetable") fail("PROTECTED", staff ? `${b.id} is a timetable class: it changes through the timetable feed. You can cancel it here.`
        : `${b.id} is protected by the official university timetable and cannot be changed.`);
      if (!own && !staff) fail("ACCESS_DENIED", "You can only manage your own bookings");
      if (!OPEN.includes(b.status)) fail("VALIDATION", `Request ${b.id} is ${b.status.toLowerCase()} and can no longer be changed.`);
      if (new Date(b.start_ts).getTime() <= now()) fail("VALIDATION", `Request ${b.id} has already started and can no longer be changed.`);
      if (own) nearTermCheck(await cancelLimit(s), b, "changed");
      return placeBooking(s, d, b, own ? s : { username: b.username, role: b.user_role, name: b.user_name });
    },
    /* Own requests only, unless Admin / Facility Manager asks for all. */
    async listBookings(token, o) {
      const s = await auth(token), all = !!(o && o.all) && STAFF.includes(s.role);
      const rows = all ? await q(`${BOOKING_SELECT} ORDER BY b.start_ts DESC LIMIT 200`)
        : await q(`${BOOKING_SELECT} WHERE b.username = $1 ORDER BY b.start_ts DESC LIMIT 200`, [s.username]);
      return rows.map(toBooking);
    },

    /* ===================== Approval (Admin / Facility Manager) ===================== */
    /* Pending requests that have not started yet, soonest first. */
    async pendingBookings(token) {
      await auth(token, ...STAFF);
      return (await q(`${BOOKING_SELECT} WHERE b.status = 'Pending' AND b.start_ts > $1 ORDER BY b.start_ts LIMIT 200`, [nowDate()])).map(toBooking);
    },
    /* US8: approve, reject or request changes to a Pending request. Rejecting or requesting changes needs a note
       the requester will see; staff cannot decide their own requests. Approval re-checks room, capacity, conflicts and policy. */
    async decideBooking(token, id, decision, note) {
      const s = await auth(token, ...STAFF);
      decision = str(decision); note = str(note);
      if (!DECISIONS.includes(decision)) fail("VALIDATION", "Choose Approve, Reject or Request changes.");
      if (decision === "Rejected" && !note) fail("VALIDATION", "Enter a reason for the rejection. The requester will see it.");
      if (decision === "Changes Requested" && !note) fail("VALIDATION", "Describe the changes you need. The requester will see it.");
      if (note.length > 200) fail("VALIDATION", "Keep the reason under 200 characters.");
      return txNotify(async (t, outbox) => {
        const b = (await t.query("SELECT * FROM bookings WHERE id = $1 FOR UPDATE", [str(id)])).rows[0];
        if (!b) fail("NOT_FOUND", "Request not found.");
        if (b.username === s.username) fail("ACCESS_DENIED", "You cannot decide your own request. Ask another staff member.");
        if (b.status !== "Pending") fail("VALIDATION", `Request ${b.id} is already ${b.status.toLowerCase()}.`);
        if (new Date(b.start_ts).getTime() <= now()) fail("VALIDATION", `Request ${b.id} has already started and can no longer be decided.`);
        if (decision === "Approved") {
          /* Lock the room so two approvals for the same slot cannot pass at the same time. */
          const f = b.facility_id && (await t.query("SELECT id, name, status, capacity FROM facilities WHERE id = $1 FOR UPDATE", [b.facility_id])).rows[0];
          if (!f || f.status === "Inactive") fail("NOT_FOUND", `${b.facility_name} is no longer in the catalogue. Reject this request instead.`);
          if (f.status !== "Active") fail("VALIDATION", `${f.name} is under maintenance. Reject this request or set the room back to Active first.`);
          if (b.attendees > f.capacity) fail("CAPACITY", `${f.name} now seats ${f.capacity}, but this request is for ${b.attendees} people. Reject it instead.`);
          const clash = (await t.query(`SELECT id, start_ts, end_ts, status FROM bookings WHERE facility_id = $1 AND id <> $2 AND status = 'Approved'
                                        AND start_ts < $4 AND end_ts > $3 ORDER BY start_ts`, [f.id, b.id, b.start_ts, b.end_ts])).rows;
          if (clash.length) fail("CONFLICT", `${f.name} already has an approved booking during that time.`,
            { conflicts: clash.map(c => ({ id: c.id, start: new Date(c.start_ts).toISOString(), end: new Date(c.end_ts).toISOString(), status: c.status })) });
          /* Policy is enforced against the requester's current role (it may have changed since the request was made). */
          const r = (await t.query("SELECT u.role, r.max_minutes FROM users u JOIN roles r ON r.name = u.role WHERE u.username = $1", [b.username])).rows[0];
          const minutes = Math.round((new Date(b.end_ts) - new Date(b.start_ts)) / 60000);
          if (r && minutes > r.max_minutes) fail("POLICY", `This request is ${fmtMinutes(minutes)}, but ${r.role} accounts can book at most ${fmtMinutes(r.max_minutes)}. Request changes or reject it.`);
        }
        await t.query("UPDATE bookings SET status = $2, decided_by = $3, decided_at = $4, decision_note = $5 WHERE id = $1",
          [b.id, decision, s.username, nowDate(), note || null]);
        await audit(s.username, { Approved: "Booking approved", Rejected: "Booking rejected", "Changes Requested": "Booking changes requested" }[decision],
          `${b.id} · ${b.facility_name} · requested by ${b.username}` + (note ? ` · ${note}` : ""), t);
        /* US13: the requester is told about every decision (in-app and/or e-mail, as they chose). */
        await notifier.notify(t, { type: decision, booking: { ...b, status: decision }, actor: s.name, note }, outbox);
        const row = (await t.query(`${BOOKING_SELECT} WHERE b.id = $1`, [b.id])).rows[0];
        return toBooking(row);
      });
    },

    /* ===================== US6: Intelligent Room Recommendations ===================== */
    async recommend(token, input) {
      const s = await auth(token), i = input || {}, f = await recommendInput(i), t0 = Date.now();
      const results = (await rank(s.username, f, str(i.building))).slice(0, 10);
      /* US18: a list that was shown is stored, so the user can rate it (feedback.recommendation_id) */
      const rec = results.length ? await one("INSERT INTO recommendations (user_id, created_at, params, results) VALUES ($1,$2,$3::jsonb,$4::jsonb) RETURNING id",
        [s.username, nowDate(), JSON.stringify({ capacity: f.capMin, equipment: f.equipment.map(e => f.eqNames[e]), building: str(i.building) || null, start: f.start.toISOString(), end: f.end.toISOString() }),
          JSON.stringify(results.map(r => ({ id: r.id, name: r.name, score: r.score })))]) : null;
      return { results, recommendationId: rec ? rec.id : null, message: results.length ? null : "No match: no free room meets all your requirements for that time.",
        suggestions: results.length ? [] : await relaxations(f, "recommend"), ms: Date.now() - t0 };
    },

    /* ===================== US10: Occupancy Analysis ===================== */
    /* Utilisation of confirmed (Approved) bookings for a date range (local dates YYYY-MM-DD), optionally for one building
       and/or facility type, with maintenance periods taken out of the available hours; plus the live state of every room. */
    async occupancy(token, o) { await auth(token, ...STAFF); return occupancyReport(o); },
    /* The same report as CSV (per-room utilisation + heat-map). */
    async occupancyCsv(token, o) {
      const f = await api.exportOccupancy(token, o, "csv");
      return { filename: f.filename, csv: f.body };
    },

    /* ===================== US9: Demand Forecasting ===================== */
    async forecast(token, o) { await auth(token, ...STAFF); return forecastReport(o); },
    /* Enrollment per term is an input to the forecast; Admin and Facility Manager can correct it. */
    async setEnrollment(token, term, students) {
      const s = await auth(token, ...STAFF);
      const n = str(students);
      if (!/^\d+$/.test(n) || Number(n) > 1000000) fail("VALIDATION", "Enrollment must be a whole number of students (0 or more).");
      const old = await one("SELECT term, students FROM enrollment WHERE term = $1", [str(term)]);
      if (!old) fail("NOT_FOUND", "Term not found.");
      if (old.students === Number(n)) return { term: old.term, students: old.students };
      await db.query("UPDATE enrollment SET students = $2 WHERE term = $1", [old.term, Number(n)]);
      await audit(s.username, "Enrollment updated", `${old.term}: ${old.students} → ${Number(n)} students`);
      return { term: old.term, students: Number(n) };
    },

    /* ===================== US11: Resource Optimization Suggestions (Admin / Facility Manager) ===================== */
    /* Generates a plan for the horizon (day = next opening day, week = next 7 days, semester = to the end of the current term)
       and logs the run. Nothing is changed in the bookings table until suggestions are accepted. */
    async optimize(token, o) {
      const s = await auth(token, ...STAFF);
      o = o || {};
      const horizon = str(o.horizon) || "week", t0 = Date.now();
      if (!HORIZONS.includes(horizon)) fail("VALIDATION", "Choose a horizon: day, week or semester.");
      const seed = o.seed == null || o.seed === "" ? 1 : posInt(o.seed);
      if (!seed || seed > 1e9) fail("VALIDATION", "The seed must be a whole number between 1 and 1000000000.");
      const tz = tzOf(o.tz), today = analytics.dayOf(now(), tz);
      let fromDay = today + 1, toDay;
      if (horizon === "day") { while (!analytics.isWeekday(fromDay)) fromDay++; toDay = fromDay; }
      else if (horizon === "week") toDay = today + 7;
      else {
        const term = await one("SELECT term, to_char(end_date, 'YYYY-MM-DD') AS e FROM enrollment WHERE start_date <= $1::date AND end_date >= $1::date ORDER BY end_date LIMIT 1", [analytics.dayStr(today)]);
        toDay = Math.min(term ? analytics.dayFromStr(term.e) : today + 16 * 7, today + 26 * 7);
        if (toDay < fromDay + 6) toDay = fromDay + 6;
      }
      const fromMs = fromDay * analytics.DAY + tz * 60000, toMs = (toDay + 1) * analytics.DAY + tz * 60000;
      const rooms = (await q(`SELECT f.id, f.name, f.type, f.building, f.floor, f.capacity, f.status,
          ARRAY(SELECT e.name FROM facility_equipment fe JOIN equipment e ON e.id = fe.equipment_id WHERE fe.facility_id = f.id ORDER BY e.name) AS equipment FROM facilities f ORDER BY f.name`))
        .map(r => ({ ...r, equipment: r.equipment || [] }));
      /* US16: timetable classes are fixed: they block their rooms but are never suggested for a move */
      const bookings = (await q(`SELECT b.id, b.facility_id, b.facility_name, b.username, u.name AS user_name, b.start_ts, b.end_ts, b.attendees, b.purpose, b.status, b.source
          FROM bookings b JOIN users u USING (username) WHERE b.status IN ${ACTIVE} AND b.start_ts < $2 AND b.end_ts > $1`, [new Date(fromMs), new Date(toMs)]))
        .map(b => ({ id: b.id, facilityId: b.facility_id, facilityName: b.facility_name, username: b.username, userName: b.user_name,
          start: new Date(b.start_ts).getTime(), end: new Date(b.end_ts).getTime(), attendees: b.attendees, purpose: b.purpose, status: b.status, fixed: b.source === "timetable" }));
      const users = [...new Set(bookings.map(b => b.username))];
      const prefs = {};
      for (const h of await q(`SELECT b.username, f.building, count(*)::int AS n FROM bookings b JOIN facilities f ON f.id = b.facility_id
                               WHERE b.username = ANY($1::text[]) AND b.status <> 'Cancelled' GROUP BY 1, 2`, [users]))
        (prefs[h.username] = prefs[h.username] || {})[h.building] = h.n;
      /* demand: US9 per-room forecast for the weeks of the horizon, US10 occupancy of the last 4 weeks for the current week */
      const weeks = Math.min(26, Math.ceil((toDay - today) / 7) + 1);
      const fc = await forecastReport({ tz, weeks }), occ = await occupancyReport({ tz, from: analytics.dayStr(today - 27), to: analytics.dayStr(today) });
      const demand = {};
      for (const r of fc.rooms) { demand[r.id] = {}; for (const w of r.weeks) demand[r.id][w.start] = { utilization: w.utilization, flag: w.flag }; }
      for (const r of occ.rooms) { demand[r.id] = demand[r.id] || {}; demand[r.id].recent = r.utilization == null ? 0 : r.utilization; demand[r.id].recentFlag = r.flag; }
      const plan = optimizer.optimize({ rooms, bookings, fromMs, toMs, nowMs: now(), seed, prefs, demand, fromDay, toDay, tz });
      const params = { horizon, seed, tz, from: analytics.dayStr(fromDay), to: analytics.dayStr(toDay), weights: plan.method.weights, minGain: plan.method.minGain, restarts: plan.method.restarts,
        inputs: { bookings: bookings.length, candidates: plan.candidates, rooms: rooms.filter(r => r.status === "Active").length, forecastWeeks: weeks, occupancyFrom: occ.from, occupancyTo: occ.to } };
      const summary = { before: plan.before, after: plan.after, suggestions: plan.suggestions.length, confirmed: plan.suggestions.filter(x => x.confirmed).length,
        placements: plan.suggestions.filter(x => x.kind === "place").length, checks: plan.checks };
      const row = await one(`INSERT INTO optimization_runs (ts, username, horizon, params, range_start, range_end, suggestions, summary)
                             VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7::jsonb,$8::jsonb) RETURNING id`,
        [nowDate(), s.username, horizon, JSON.stringify(params), new Date(fromMs), new Date(toMs), JSON.stringify(plan.suggestions), JSON.stringify(summary)]);
      await audit(s.username, "Optimization run", `#${row.id} · ${horizon} · seed ${seed} · ${plural(plan.suggestions.length, "suggestion")} · ${params.from} to ${params.to}`);
      return { ...(await runOf(row.id)), ms: Date.now() - t0 };
    },
    async optimizationRuns(token) {
      await auth(token, ...STAFF);
      return (await q(`SELECT r.*, u.name AS user_name, d.name AS decided_name, jsonb_array_length(r.suggestions)::int AS n,
          (SELECT count(*)::int FROM optimization_changes c WHERE c.run_id = r.id AND c.result = 'applied') AS accepted
          FROM optimization_runs r JOIN users u USING (username) LEFT JOIN users d ON d.username = r.decided_by ORDER BY r.id DESC LIMIT 30`)).map(r => toRun(r, false));
    },
    async optimizationRun(token, id) {
      await auth(token, ...STAFF);
      const r = await runOf(id);
      if (!r) fail("NOT_FOUND", "Optimization run not found.");
      return r;
    },
    /* Applies the selected suggestions (ids like "S3"). Each one is re-checked against the live bookings table inside one
       transaction: the booking must be unchanged since the run, the room Active and big enough, and the slot free. Stale
       suggestions are skipped and reported. Confirmed (Approved) bookings move only with allowConfirmed = true. */
    async applyOptimization(token, id, o) {
      const s = await auth(token, ...STAFF);
      o = o || {};
      const ids = list(o.ids), allowConfirmed = o.allowConfirmed === true || o.allowConfirmed === "true";
      if (!ids.length) fail("VALIDATION", "Select at least one suggestion to accept.");
      let out;
      try {
        out = await txNotify(async (t, outbox) => {
          const run = (await t.query("SELECT * FROM optimization_runs WHERE id = $1 FOR UPDATE", [posInt(id) || 0])).rows[0];
          if (!run) fail("NOT_FOUND", "Optimization run not found.");
          if (run.status === "Discarded") fail("VALIDATION", `Run #${run.id} was discarded. Generate a new plan.`);
          const all = parseJson(run.suggestions);
          const done = new Set((await t.query("SELECT suggestion_id FROM optimization_changes WHERE run_id = $1 AND result = 'applied'", [run.id])).rows.map(c => c.suggestion_id));
          const chosen = all.filter(x => ids.includes(x.id));
          if (!chosen.length) fail("VALIDATION", "None of the selected suggestions belong to this run.");
          const confirmed = chosen.filter(x => x.confirmed && !done.has(x.id));
          if (confirmed.length && !allowConfirmed)
            fail("VALIDATION", `${plural(confirmed.length, "confirmed booking")} would be moved (${confirmed.map(x => x.bookingId).join(", ")}). Confirm explicitly that they may be moved.`, { confirmed: confirmed.map(x => x.id) });
          const bids = [...new Set(chosen.map(x => x.bookingId))].sort(), rids = [...new Set(chosen.map(x => x.to.id))].sort();
          const bk = Object.fromEntries((await t.query("SELECT * FROM bookings WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE", [bids])).rows.map(b => [b.id, b]));
          const rm = Object.fromEntries((await t.query("SELECT id, name, status, capacity FROM facilities WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE", [rids])).rows.map(r => [r.id, r]));
          const lo = new Date(Math.min(...chosen.map(x => new Date(x.start).getTime()))), hi = new Date(Math.max(...chosen.map(x => new Date(x.end).getTime())));
          const occ = {};
          for (const b of (await t.query(`SELECT id, facility_id, start_ts, end_ts FROM bookings WHERE facility_id = ANY($1::text[]) AND status IN ${ACTIVE} AND start_ts < $3 AND end_ts > $2`, [rids, lo, hi])).rows)
            (occ[b.facility_id] = occ[b.facility_id] || []).push({ id: b.id, start: new Date(b.start_ts).getTime(), end: new Date(b.end_ts).getTime() });
          const applied = [], skipped = [];
          for (const x of chosen) {
            const b = bk[x.bookingId], room = rm[x.to.id], why = r => skipped.push({ id: x.id, bookingId: x.bookingId, reason: r });
            if (done.has(x.id)) { why("Already applied."); continue; }
            if (!b) { why("The booking no longer exists."); continue; }
            if (!["Pending", "Approved"].includes(b.status)) { why(`The booking is now ${b.status.toLowerCase()}.`); continue; }
            if (b.source === "timetable") { why("The booking is a timetable class and cannot be moved."); continue; }
            if ((b.facility_id || null) !== (x.from.id || null) || new Date(b.start_ts).toISOString() !== x.start || new Date(b.end_ts).toISOString() !== x.end) { why("The booking changed since the plan was made."); continue; }
            if (new Date(b.start_ts).getTime() <= now()) { why("The booking has already started."); continue; }
            if (!room || room.status !== "Active") { why(`${x.to.name} is no longer available.`); continue; }
            if (room.capacity < b.attendees) { why(`${room.name} now seats ${room.capacity}, fewer than the ${b.attendees} people expected.`); continue; }
            const st = new Date(b.start_ts).getTime(), en = new Date(b.end_ts).getTime();
            if ((occ[room.id] || []).some(y => y.id !== b.id && y.start < en && y.end > st)) { why(`${room.name} is already booked at that time.`); continue; }
            if (b.facility_id && occ[b.facility_id]) occ[b.facility_id] = occ[b.facility_id].filter(y => y.id !== b.id);
            (occ[room.id] = occ[room.id] || []).push({ id: b.id, start: st, end: en });
            applied.push({ x, b, room });
          }
          /* two phases so the no-overlap trigger never sees a booking in its old room while another moves into it */
          if (applied.length) await t.query("UPDATE bookings SET facility_id = NULL WHERE id = ANY($1::text[])", [applied.map(a => a.b.id)]);
          for (const a of applied) await t.query("UPDATE bookings SET facility_id = $2, facility_name = $3 WHERE id = $1", [a.b.id, a.room.id, a.room.name]);
          for (const a of applied) {
            await t.query(`INSERT INTO optimization_changes (run_id, suggestion_id, booking_id, from_facility, to_facility, from_name, to_name, accepted_by, accepted_at, result)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'applied')`, [run.id, a.x.id, a.b.id, a.x.from.id, a.room.id, a.x.from.name, a.room.name, s.username, nowDate()]);
            await audit(s.username, "Booking moved by optimization", `${a.b.id} · ${a.x.from.name} → ${a.room.name} · ${a.b.status} · run #${run.id}`, t);
            await notifier.notify(t, { type: "Modified", booking: { ...a.b, facility_id: a.room.id, facility_name: a.room.name }, via: "optimization", fromRoom: a.x.from.name, actor: s.name }, outbox);
          }
          for (const k of skipped)
            await t.query(`INSERT INTO optimization_changes (run_id, suggestion_id, booking_id, from_facility, to_facility, from_name, to_name, accepted_by, accepted_at, result)
                           VALUES ($1,$2,$3,NULL,NULL,NULL,NULL,$4,$5,$6)`, [run.id, k.id, k.bookingId, s.username, nowDate(), "skipped: " + k.reason]);
          const total = (await t.query("SELECT count(*)::int AS n FROM optimization_changes WHERE run_id = $1 AND result = 'applied'", [run.id])).rows[0].n;
          const status = total >= all.length ? "Applied" : total > 0 ? "Partially applied" : run.status;
          await t.query("UPDATE optimization_runs SET status = $2, decided_by = $3, decided_at = $4 WHERE id = $1", [run.id, status, s.username, nowDate()]);
          return { applied: applied.map(a => ({ id: a.x.id, bookingId: a.b.id, from: a.x.from.name, to: a.room.name })), skipped };
        });
      } catch (e) {
        if (e && e.code === "23P01") fail("CONFLICT", "A room in the plan was booked in the meantime. Generate a new plan.");
        throw e;
      }
      return { ...out, run: await runOf(id) };
    },
    async discardOptimization(token, id) {
      const s = await auth(token, ...STAFF);
      const run = await one("SELECT id, status FROM optimization_runs WHERE id = $1", [posInt(id) || 0]);
      if (!run) fail("NOT_FOUND", "Optimization run not found.");
      if (run.status === "Open") {
        await db.query("UPDATE optimization_runs SET status = 'Discarded', decided_by = $2, decided_at = $3 WHERE id = $1", [run.id, s.username, nowDate()]);
        await audit(s.username, "Optimization discarded", `#${run.id}`);
      }
      return runOf(run.id);
    },

    /* ===================== US12: Personal & Room Calendar ===================== */
    /* The logged-in user's own Pending and Approved bookings in [from, to). Never anyone else's. */
    async myCalendar(token, o) {
      const s = await auth(token), { from, to } = calendarRange(o);
      return (await q(`${BOOKING_SELECT} WHERE b.username = $1 AND b.status IN ${ACTIVE} AND b.start_ts < $3 AND b.end_ts > $2 ORDER BY b.start_ts`, [s.username, from, to]))
        .map(b => toEvent(b, s, true));
    },
    /* One room's confirmed bookings in [from, to) by everyone, plus the user's own pending ones (staff also see other
       pending requests). Other requesters' names and purposes are hidden from Students and Faculty. */
    async roomCalendar(token, id, o) {
      const s = await auth(token), staff = STAFF.includes(s.role), { from, to } = calendarRange(o);
      const f = await getFacilityRow(str(id), staff);
      if (!f) fail("NOT_FOUND", "Facility not found.");
      const rows = await q(`${BOOKING_SELECT} WHERE b.facility_id = $1 AND b.start_ts < $3 AND b.end_ts > $2
                            AND (b.status = 'Approved' OR (b.status = 'Pending' AND ($4 OR b.username = $5))) ORDER BY b.start_ts`, [f.id, from, to, staff, s.username]);
      const recurring = await q(`SELECT rs.schedule_key || ':' || to_char(d,'YYYYMMDD') AS id, rs.facility_id, f.name AS facility_name, f.building,
        'timetable' AS username, 'Timetable import' AS user_name,
        ((d::date + rs.start_minute * interval '1 minute') AT TIME ZONE 'Asia/Tashkent') AS start_ts,
        ((d::date + rs.end_minute * interval '1 minute') AT TIME ZONE 'Asia/Tashkent') AS end_ts,
        rs.schedule_key AS purpose, 1 AS attendees, 'Approved' AS status, 'timetable' AS source
        FROM recurring_room_schedule rs JOIN facilities f ON f.id=rs.facility_id
        CROSS JOIN LATERAL generate_series((($2::timestamptz AT TIME ZONE 'Asia/Tashkent')::date), (($3::timestamptz AT TIME ZONE 'Asia/Tashkent')::date), interval '1 day') AS days(d)
        WHERE rs.facility_id=$1 AND rs.weekday=extract(isodow from d)::int AND d::date BETWEEN rs.start_date AND rs.end_date
          AND ((d::date + rs.start_minute * interval '1 minute') AT TIME ZONE 'Asia/Tashkent') < $3
          AND ((d::date + rs.end_minute * interval '1 minute') AT TIME ZONE 'Asia/Tashkent') > $2`, [f.id, from, to]);
      rows.push(...recurring);
      rows.sort((a,b)=>new Date(a.start_ts)-new Date(b.start_ts));
      return { facility: { id: f.id, name: f.name, type: f.type, building: f.building, floor: f.floor, capacity: f.capacity, status: f.status, equipment: f.equipment },
        events: rows.map(b => toEvent(b, s, staff)) };
    },

    /* ===================== US13: Notifications & Reminders ===================== */
    /* The user's own in-app notifications, newest first, with the unread count. */
    async notifications(token, o) {
      const s = await auth(token), limit = Math.min(posInt((o || {}).limit) || 50, 200);
      const rows = await q("SELECT * FROM notifications WHERE user_id = $1 AND in_app ORDER BY id DESC LIMIT $2", [s.username, limit]);
      return { items: rows.map(toNotification), unread: await unreadCount(s.username) };
    },
    async markNotificationRead(token, id) {
      const s = await auth(token);
      const r = await one("UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2 AND in_app RETURNING *", [posInt(id) || 0, s.username]);
      if (!r) fail("NOT_FOUND", "Notification not found.");
      return { notification: toNotification(r), unread: await unreadCount(s.username) };
    },
    async markAllNotificationsRead(token) {
      const s = await auth(token);
      const r = await q("UPDATE notifications SET is_read = true WHERE user_id = $1 AND in_app AND NOT is_read RETURNING id", [s.username]);
      return { marked: r.length, unread: 0 };
    },
    /* Preferences: e-mail and in-app are switched independently; reminders can be switched off altogether. */
    async notificationPrefs(token) {
      const s = await auth(token);
      return { ...toPrefs(await one("SELECT * FROM notification_prefs WHERE user_id = $1", [s.username])), address: s.email };
    },
    async setNotificationPrefs(token, d) {
      const s = await auth(token);
      d = d || {};
      const cur = toPrefs(await one("SELECT * FROM notification_prefs WHERE user_id = $1", [s.username])), next = { ...cur };
      for (const k of ["email", "inApp", "reminders"]) if (k in d) {
        if (typeof d[k] !== "boolean") fail("VALIDATION", "Each notification preference must be on or off.");
        next[k] = d[k];
      }
      await db.query(`INSERT INTO notification_prefs (user_id, email_enabled, inapp_enabled, reminders_enabled, updated_at) VALUES ($1,$2,$3,$4,$5)
                      ON CONFLICT (user_id) DO UPDATE SET email_enabled = EXCLUDED.email_enabled, inapp_enabled = EXCLUDED.inapp_enabled,
                        reminders_enabled = EXCLUDED.reminders_enabled, updated_at = EXCLUDED.updated_at`, [s.username, next.email, next.inApp, next.reminders, nowDate()]);
      return { ...next, address: s.email };
    },
    /* The scheduled reminder job (no session: server.js checks CRON_SECRET, or runs it on a timer locally).
       Reminds the requester of every confirmed (Approved) booking that starts within the next 24 hours. The UPDATE both
       selects and stamps the bookings in one statement, so a booking is handled exactly once even if two runs overlap;
       cancelled, pending and rejected bookings never match. */
    async sendReminders() {
      const outbox = [];
      const r = await db.tx(async t => {
        const due = (await t.query(`UPDATE bookings SET reminder_sent_at = $1 WHERE status = 'Approved' AND reminder_sent_at IS NULL AND source <> 'timetable'
                                    AND start_ts > $1 AND start_ts <= $2 RETURNING *`, [nowDate(), new Date(now() + REMINDER_HOURS * 3600e3)])).rows;
        let notified = 0;
        for (const b of due.sort((x, y) => new Date(x.start_ts) - new Date(y.start_ts))) if (await notifier.notify(t, { type: "Reminder", booking: b }, outbox)) notified++;
        return { due: due.length, notified, bookings: due.map(b => b.id) };
      });
      return { ...r, emails: await notifier.deliver(outbox) };
    },

    /* ===================== US15: Admin Analytics Dashboard (Admin / Facility Manager) ===================== */
    async analytics(token, o) { await auth(token, ...STAFF); return analyticsReport(o); },

    /* ===================== US19: Export & Share Schedules / Reports ===================== */
    /* Every export runs the same session and role check as the page it comes from, builds the file from the same report
       (so the figures match the screen) and is written to the audit log. Each returns { filename, type, body }: body is
       a string for CSV and a Buffer for PDF. format is "pdf" or "csv". */
    /* The signed-in user's own pending and confirmed bookings for local dates from..to (YYYY-MM-DD, at most one year;
       default: today and the next 30 days). Never anyone else's: the same rows as My calendar. */
    async exportSchedule(token, o, format) {
      const s = await auth(token); o = o || {};
      const fmt = exportFormat(format), tz = tzOf(o.tz), DAY = analytics.DAY, today = analytics.dayOf(now(), tz);
      const fromDay = str(o.from) ? dateDay(o.from) : today, toDay = str(o.to) ? dateDay(o.to) : fromDay + 30;
      if (toDay < fromDay) fail("VALIDATION", "The end date must be on or after the start date.");
      if (toDay - fromDay > 366) fail("VALIDATION", "Choose a range of at most one year.");
      const from = new Date(fromDay * DAY + tz * 60000), to = new Date((toDay + 1) * DAY + tz * 60000); // [from, to) in UTC
      const bookings = (await q(`${BOOKING_SELECT} WHERE b.username = $1 AND b.status IN ${ACTIVE} AND b.start_ts < $3 AND b.end_ts > $2 ORDER BY b.start_ts, b.id`, [s.username, from, to])).map(toBooking);
      const data = { user: { name: s.name, role: s.role }, from: analytics.dayStr(fromDay), to: analytics.dayStr(toDay), tz, bookings, generatedAt: now(), org: orgName() };
      await audit(s.username, "Export", `Personal schedule (${fmt.toUpperCase()}), ${data.from} to ${data.to}, ${plural(bookings.length, "booking")}`);
      return exportFile(`schedule_${fileSlug(s.username)}_${data.from}_${data.to}`, fmt, () => exportsLib.scheduleCsv(data), () => exportsLib.schedulePdf(data));
    },
    /* The analytics dashboard (US15) for the same date range: Admin and Facility Manager only. */
    async exportAnalytics(token, o, format) {
      const s = await auth(token, ...STAFF), fmt = exportFormat(format), r = await analyticsReport(o);
      await audit(s.username, "Export", `Utilisation report (${fmt.toUpperCase()}), ${r.from} to ${r.to}`);
      return exportFile(`utilisation-report_${r.from}_${r.to}`, fmt, () => exportsLib.analyticsCsv(r), () => exportsLib.analyticsPdf(r, exportMeta(s, o)));
    },
    /* The occupancy analysis (US10) with the same filters: Admin and Facility Manager only. */
    async exportOccupancy(token, o, format) {
      const s = await auth(token, ...STAFF), fmt = exportFormat(format), r = await occupancyReport(o);
      const slug = fileSlug([r.building, r.type].filter(Boolean).join("-"));
      await audit(s.username, "Export", `Occupancy report (${fmt.toUpperCase()}), ${r.from} to ${r.to}${r.building ? ", " + r.building : ""}${r.type ? ", " + r.type : ""}`);
      return exportFile(`occupancy_${r.from}_${r.to}${slug ? "_" + slug : ""}`, fmt, () => analytics.occupancyCsv(r, { building: r.building, type: r.type }),
        () => exportsLib.occupancyPdf(r, { ...exportMeta(s, o), building: r.building, type: r.type }));
    },

    /* ===================== US16: Integration with the University Timetable (Admin / Facility Manager) ===================== */
    /* The page: where the feed comes from, the import log, the conflict report (open cases first) and the next classes. */
    async timetable(token) {
      await auth(token, ...STAFF);
      const conflicts = await q(`SELECT c.*, u.name AS booking_user_name, r.name AS resolved_name FROM timetable_conflicts c
        LEFT JOIN users u ON u.username = c.booking_user LEFT JOIN users r ON r.username = c.resolved_by ORDER BY (c.status = 'Open') DESC, c.id DESC LIMIT 100`);
      const iso = v => new Date(v).toISOString();
      return {
        feed: { configured: !!feedUrl(), host: feedUrl() ? feedHost() : null },
        imports: (await q("SELECT i.*, u.name AS user_name FROM timetable_imports i LEFT JOIN users u USING (username) ORDER BY i.id DESC LIMIT 20")).map(toImport),
        open: conflicts.filter(x => x.status === "Open").length,
        conflicts: conflicts.map(x => ({ id: x.id, importId: x.import_id, status: x.status, room: x.facility_name, classId: x.class_booking, classPurpose: x.class_purpose, start: iso(x.start_ts), end: iso(x.end_ts),
          bookingId: x.booking_id, bookingUser: x.booking_user_name || x.booking_user, bookingPurpose: x.booking_purpose, bookingStart: iso(x.booking_start), bookingEnd: iso(x.booking_end),
          bookingStatus: x.booking_status, resolution: x.resolution, resolvedBy: x.resolved_name || x.resolved_by || null, resolvedAt: x.resolved_at ? iso(x.resolved_at) : null, at: iso(x.created_at) })),
        upcoming: (await one("SELECT count(*)::int AS n FROM bookings WHERE source = 'timetable' AND status = 'Approved' AND end_ts > $1", [nowDate()])).n,
        classes: (await q(`${BOOKING_SELECT} WHERE b.source = 'timetable' AND b.status = 'Approved' AND b.end_ts > $1 ORDER BY b.start_ts, b.facility_name LIMIT 25`, [nowDate()])).map(toBooking)
      };
    },
    /* Run an import now: an uploaded feed (entries, or JSON / CSV text), otherwise the university's feed (TIMETABLE_FEED_URL). */
    async importTimetable(token, d) {
      const s = await auth(token, ...STAFF);
      d = d || {};
      if (d.entries != null || str(d.text)) return importFeed(s.username, "upload", async () => d.entries != null ? d.entries : String(d.text));
      if (!feedUrl()) fail("NOT_CONFIGURED", "No timetable feed is configured (TIMETABLE_FEED_URL). Upload a timetable file instead.");
      return importFeed(s.username, feedHost(), () => timetable.fetchFeed(feedUrl(), opts.timetableToken || process.env.TIMETABLE_FEED_TOKEN, opts.fetch));
    },
    /* Demo tool: two weeks of classes relative to today (server/timetable.js → demoFeed). */
    async importDemoTimetable(token) {
      const s = await auth(token, ...STAFF);
      return importFeed(s.username, "demo feed", async () => timetable.demoFeed(now()));
    },
    /* The periodic import (no session: server.js checks CRON_SECRET, or runs it on a timer locally). Does nothing without a feed URL. */
    async runTimetableJob() {
      if (!feedUrl()) return { skipped: true, reason: "TIMETABLE_FEED_URL is not set." };
      try { return await importFeed("system", feedHost(), () => timetable.fetchFeed(feedUrl(), opts.timetableToken || process.env.TIMETABLE_FEED_TOKEN, opts.fetch)); }
      catch (e) { if (e instanceof ApiError && e.extra && e.extra.run) return e.extra.run; throw e; }
    },
    /* Staff mark a conflict as dealt with (for example after re-booking the requester elsewhere). */
    async resolveTimetableConflict(token, id) {
      const s = await auth(token, ...STAFF);
      const c = await one("UPDATE timetable_conflicts SET status = 'Resolved', resolved_by = $2, resolved_at = $3 WHERE id = $1 AND status = 'Open' RETURNING id, booking_id, facility_name", [posInt(id) || 0, s.username, nowDate()]);
      if (!c) fail("NOT_FOUND", "Open conflict not found.");
      await audit(s.username, "Timetable conflict resolved", `#${c.id} · ${c.booking_id} · ${c.facility_name}`);
      return { id: c.id, status: "Resolved" };
    },

    /* ===================== US18: Feedback on Recommendations & Allocations ===================== */
    /* One rating (1-5 stars, optional comment) per completed booking or per recommendation list, by the user it belongs
       to. A second attempt creates nothing and returns the existing rating in the error. */
    async submitFeedback(token, d) {
      const s = await auth(token);
      d = d || {};
      const bookingId = str(d.bookingId), recId = str(d.recommendationId), comment = str(d.comment);
      if (!!bookingId === !!recId) fail("VALIDATION", "Rate either a booking or a recommendation.");
      if (!(typeof d.rating === "number" || typeof d.rating === "string") || !/^[1-5]$/.test(str(d.rating))) fail("VALIDATION", "Choose a rating from 1 to 5 stars.");
      if (comment.length > 500) fail("VALIDATION", "Keep the comment under 500 characters.");
      let rec = null;
      if (bookingId) {
        const b = await one("SELECT id, username, status, end_ts FROM bookings WHERE id = $1", [bookingId]);
        if (!b || b.username !== s.username) fail("NOT_FOUND", "Booking not found.");
        if (b.status !== "Approved" || new Date(b.end_ts).getTime() > now()) fail("VALIDATION", "A booking can be rated once it has taken place.");
      } else {
        rec = posInt(recId) && await one("SELECT id FROM recommendations WHERE id = $1 AND user_id = $2", [posInt(recId), s.username]);
        if (!rec) fail("NOT_FOUND", "Recommendation not found.");
      }
      const row = await one(`INSERT INTO feedback (user_id, booking_id, recommendation_id, rating, comment, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`,
        [s.username, bookingId || null, rec ? rec.id : null, Number(str(d.rating)), comment, nowDate()]);
      if (!row) {
        const old = bookingId ? await one("SELECT * FROM feedback WHERE user_id = $1 AND booking_id = $2", [s.username, bookingId])
          : await one("SELECT * FROM feedback WHERE user_id = $1 AND recommendation_id = $2", [s.username, rec.id]);
        fail("ALREADY_RATED", `You have already rated this ${bookingId ? "booking" : "recommendation"}. Your rating is shown.`, { feedback: toFeedback(old) });
      }
      await audit(s.username, "Feedback submitted", `${bookingId || "recommendation #" + rec.id} · ${row.rating}/5`);
      return toFeedback(row);
    },
    /* Individual ratings and comments: Admin / Facility Manager only (never shown to other regular users). The period
       is given as local dates like the analytics dashboard; without one, the newest 200. Also the average per room. */
    async listFeedback(token, o) {
      await auth(token, ...STAFF);
      o = o || {};
      const tz = tzOf(o.tz), DAY = analytics.DAY, p = [], where = [];
      if (str(o.from)) { p.push(new Date(dateDay(o.from) * DAY + tz * 60000)); where.push(`fb.created_at >= $${p.length}`); }
      if (str(o.to)) { p.push(new Date((dateDay(o.to) + 1) * DAY + tz * 60000)); where.push(`fb.created_at < $${p.length}`); }
      if (p.length === 2 && p[1] <= p[0]) fail("VALIDATION", "The end date must be on or after the start date.");
      const rows = await q(`SELECT fb.*, u.name AS user_name, b.facility_name, b.start_ts, b.end_ts, b.purpose, r.results, r.params
        FROM feedback fb JOIN users u ON u.username = fb.user_id LEFT JOIN bookings b ON b.id = fb.booking_id LEFT JOIN recommendations r ON r.id = fb.recommendation_id
        ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY fb.id DESC LIMIT 200`, p);
      const rooms = await q(`SELECT b.facility_name AS name, count(*)::int AS count, round(avg(fb.rating)::numeric, 2)::float8 AS average
        FROM feedback fb JOIN bookings b ON b.id = fb.booking_id ${where.length ? "WHERE " + where.join(" AND ") : ""} GROUP BY 1 ORDER BY average, count DESC, name LIMIT 50`, p);
      return {
        items: rows.map(r => {
          const top = r.results ? parseJson(r.results)[0] : null, asked = r.params ? parseJson(r.params) : null;
          return { ...toFeedback(r), kind: r.booking_id ? "booking" : "recommendation", username: r.user_id, userName: r.user_name,
            room: r.booking_id ? r.facility_name : top ? top.name : null, purpose: r.purpose || null,
            start: r.start_ts ? new Date(r.start_ts).toISOString() : asked ? asked.start : null, end: r.end_ts ? new Date(r.end_ts).toISOString() : asked ? asked.end : null,
            detail: r.booking_id ? null : asked ? `${plural(parseJson(r.results).length, "room")} recommended for ${asked.capacity} people; best match ${top ? top.name + " (" + top.score + "%)" : "none"}` : null };
        }),
        rooms
      };
    },

    /* ===================== Dashboard ===================== */
    async dashboard(token) {
      const s = await auth(token);
      const c = await one(`SELECT count(*) FILTER (WHERE status = 'Active')::int AS active, count(*) FILTER (WHERE status = 'Under Maintenance')::int AS maint,
                           count(DISTINCT building) FILTER (WHERE status <> 'Inactive')::int AS buildings FROM facilities`);
      const pending = STAFF.includes(s.role) ? (await one("SELECT count(*)::int AS n FROM bookings WHERE status = 'Pending' AND start_ts > $1", [nowDate()])).n : null;
      const upcoming = (await q(`${BOOKING_SELECT} WHERE b.username = $1 AND b.status IN ${ACTIVE} AND b.end_ts > $2 ORDER BY b.start_ts LIMIT 5`, [s.username, nowDate()])).map(toBooking);
      const { n: changes } = await one("SELECT count(*)::int AS n FROM bookings WHERE username = $1 AND status = 'Changes Requested' AND start_ts > $2", [s.username, nowDate()]);
      /* US18: completed bookings of the last 30 days that the user has not rated yet (the rating prompt) */
      const toRate = (await q(`${BOOKING_SELECT} WHERE b.username = $1 AND b.status = 'Approved' AND b.end_ts <= $2 AND b.end_ts > $3 AND fb.id IS NULL ORDER BY b.end_ts DESC LIMIT 3`,
        [s.username, nowDate(), new Date(now() - 30 * 86400e3)])).map(toBooking);
      /* US16: open timetable conflicts, for staff */
      const conflicts = STAFF.includes(s.role) ? (await one("SELECT count(*)::int AS n FROM timetable_conflicts WHERE status = 'Open'")).n : null;
      return { activeFacilities: c.active, underMaintenance: c.maint, buildings: c.buildings, pendingRequests: pending, changesRequested: changes, upcoming, toRate, timetableConflicts: conflicts };
    },

    /* ===================== demo helpers (disabled with DEMO_TOOLS=off) ===================== */
    async demoAccounts() {
      const roles = Object.fromEntries((await q("SELECT username, role FROM users")).map(r => [r.username, r.role]));
      return Object.entries(SSO.DIRECTORY).map(([u, a]) => ({ username: u, name: a.name, role: roles[u] || "Student" }));
    },
    async simulateIdle(token) {
      const s = await auth(token);
      await db.query("UPDATE sessions SET last_seen = $2 WHERE token_hash = $1", [s.tokenHash, new Date(now() - (SESSION_MINUTES + 1) * 60000)]);
      return { ok: true };
    },
    setSsoDown(v) { ssoDown = !!v; return { ssoDown }; },
    isSsoDown() { return ssoDown; },
    async reset() { ssoDown = false; await seedData.reset(db, now()); await seedData.seedHistory(db, now()); await seedData.seedScienceLabs(db); await seedData.seedUpcoming(db, now()); await seedData.seedNotifications(db, now()); await seedData.seedFeedback(db, now()); return { ok: true }; }
  };
  return api;
}

module.exports = { createService, ApiError, ROLES, TYPES, STATUSES, HORIZONS, SESSION_MINUTES, MAX_FAILS, LOCK_SECONDS };
