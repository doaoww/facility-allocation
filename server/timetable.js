/* US16: the university timetable feed. This file only reads a feed (JSON or CSV, see docs/timetable-feed.md) and turns it
   into validated class sessions; service.js → importTimetable() writes them to the bookings table.

   A feed is a list of class sessions, one per meeting of a course:
     { "id": "CSS216-L-20261207-0900", "course": "CSS 216", "title": "Mobile Programming", "room": "D201",
       "start": "2026-12-07T09:00:00+05:00", "end": "2026-12-07T11:00:00+05:00", "attendees": 28,
       "instructor": "Dr. Bekov", "status": "active" }
   `id` is the session's stable id at the registrar: it is what makes the import idempotent. */
"use strict";
const { weekdayAt } = require("./seed");

const MAX_ENTRIES = 5000, MAX_BYTES = 5 * 1024 * 1024, MAX_HOURS = 16;
const COLUMNS = ["id", "course", "title", "room", "start", "end", "attendees", "instructor", "status"];
const str = v => String(v == null ? "" : v).trim();
const feedError = (msg, down) => Object.assign(new Error(msg), { feed: true, down: !!down }); // down: the feed could not be fetched

/* RFC 4180 CSV: quoted fields, doubled quotes, commas and line breaks inside quotes. Returns rows of strings. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = String(text).replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(x => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(x => x.trim() !== "")) rows.push(row);
  return rows;
}

/* Accepts what the API or a file gives us: an array of entries, { entries: [...] }, JSON text or CSV text.
   Returns the raw entries; throws a feed error (shown to the user and written to the import log) if it is not a feed. */
function readFeed(input) {
  let v = input;
  if (typeof v === "string") {
    const text = v.trim();
    if (!text) throw feedError("The timetable feed is empty.");
    if (text[0] === "[" || text[0] === "{") {
      try { v = JSON.parse(text); } catch (e) { throw feedError("The timetable feed is not valid JSON: " + e.message); }
    } else {
      const rows = parseCsv(text), head = rows[0].map(h => h.trim().toLowerCase());
      for (const need of ["room", "start", "end"]) if (!head.includes(need)) throw feedError(`The CSV timetable feed needs a "${need}" column (columns: ${COLUMNS.join(", ")}).`);
      v = rows.slice(1).map(r => Object.fromEntries(head.map((h, k) => [h, r[k] == null ? "" : r[k]])));
    }
  }
  if (v && !Array.isArray(v) && Array.isArray(v.entries)) v = v.entries;
  if (!Array.isArray(v)) throw feedError('The timetable feed must be a list of class sessions (a JSON array, { "entries": [...] } or CSV).');
  if (v.length > MAX_ENTRIES) throw feedError(`The timetable feed has ${v.length} entries; at most ${MAX_ENTRIES} are imported in one run.`);
  return v;
}

/* One raw entry → { key, room, start, end, purpose, attendees (null = not given), cancelled } or { error }. */
function normalise(raw, index) {
  const r = raw && typeof raw === "object" ? raw : {};
  const label = str(r.id) || `entry ${index + 1}`;
  const bad = message => ({ error: { entry: label, message } });
  const course = str(r.course), title = str(r.title), instructor = str(r.instructor), room = str(r.room);
  if (!room) return bad("No room given.");
  const start = new Date(str(r.start)), end = new Date(str(r.end));
  if (!str(r.start) || isNaN(start) || !str(r.end) || isNaN(end)) return bad("Start and end must be date-times (ISO 8601, e.g. 2026-12-07T09:00:00+05:00).");
  if (end <= start) return bad("The end time must be after the start time.");
  if (end - start > MAX_HOURS * 3600e3) return bad(`A class session cannot be longer than ${MAX_HOURS} hours.`);
  if (!course && !title) return bad("Give the course code or a title.");
  let attendees = null;
  if (str(r.attendees)) {
    if (!/^\d+$/.test(str(r.attendees)) || Number(str(r.attendees)) < 1) return bad("Attendees must be a whole number greater than 0.");
    attendees = Number(str(r.attendees));
  }
  const status = str(r.status).toLowerCase() || "active";
  if (!["active", "cancelled", "canceled"].includes(status)) return bad('Status must be "active" or "cancelled".');
  const purpose = ([course, title].filter(Boolean).join(" · ") + (instructor ? ` (${instructor})` : "")).slice(0, 200);
  /* without an id the session is identified by course, room and start time */
  const key = (str(r.id) || `${course || title}|${room}|${start.toISOString()}`).slice(0, 200);
  return { entry: { key, label, room, start, end, purpose, attendees, cancelled: status !== "active" } };
}

/* The whole feed: valid sessions and the errors found while reading it (bad rows never stop the others). */
function parseFeed(input) {
  const raw = readFeed(input), entries = [], errors = [], seen = new Set();
  raw.forEach((r, i) => {
    const n = normalise(r, i);
    if (n.error) { errors.push(n.error); return; }
    if (seen.has(n.entry.key)) { errors.push({ entry: n.entry.label, message: "This id appears more than once in the feed; only the first one is used." }); return; }
    seen.add(n.entry.key); entries.push(n.entry);
  });
  return { total: raw.length, entries, errors };
}

/* Downloads the feed from the university (TIMETABLE_FEED_URL, optional bearer token). */
async function fetchFeed(url, token, fetchImpl) {
  const f = fetchImpl || fetch;
  let res;
  try {
    res = await f(url, { headers: { accept: "application/json, text/csv", ...(token ? { authorization: "Bearer " + token } : {}) }, signal: AbortSignal.timeout(15000), redirect: "follow" });
  } catch (e) { throw feedError("The timetable feed could not be reached: " + (e.name === "TimeoutError" ? "no answer within 15 seconds" : e.message) + ".", true); }
  if (!res.ok) throw feedError(`The timetable feed answered with HTTP ${res.status}.`, true);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw feedError("The timetable feed is larger than 5 MB.");
  return text;
}

/* Demo feed (used when no TIMETABLE_FEED_URL is set and the demo tools are on): two weeks of classes relative to today.
   The Calculus tutorial claims E101 tomorrow afternoon, where the demo data has a student's pending project meeting,
   so the first import shows a conflict on the admin report. */
const DEMO_COURSES = [
  // course, title, instructor, room, weekday offsets from today, start hour, end hour, students
  ["CSS 216", "Mobile Programming (lecture)", "Dr. Bekov", "D102", [1, 3, 6, 8], 9, 11, 28],
  ["CSS 216", "Mobile Programming (lab)", "Dr. Bekov", "E104", [2, 7], 15, 17, 24],
  ["MAT 101", "Calculus I (lecture)", "Dr. Sadykova", "E213", [1, 4, 6, 9], 11, 13, 110],
  ["MAT 101", "Calculus I (tutorial)", "Dr. Sadykova", "E101", [1, 6], 14, 16, 30],
  ["PHI 201", "Philosophy (seminar)", "Dr. Akhmetov", "D202", [2, 5, 7, 10], 13, 15, 26],
  ["INF 305", "Databases (lab)", "Dr. Sadykova", "D204", [3, 8], 10, 12, 22],
  ["BUS 110", "Entrepreneurship (lecture)", "Dr. Omarova", "F113", [4, 9], 14, 16, 95],
  ["CHE 120", "General Chemistry (lab)", "Dr. Iskakov", "G204", [2, 5, 7, 10], 9, 12, 20]
];
function demoFeed(nowMs) {
  const pad = n => String(n).padStart(2, "0"), entries = [];
  for (const [course, title, instructor, room, days, h1, h2, attendees] of DEMO_COURSES) {
    for (const d of days) {
      const start = weekdayAt(nowMs, d, h1), end = weekdayAt(nowMs, d, h2);
      const kind = (/lab|tutorial|seminar/.exec(title) || ["lecture"])[0][0].toUpperCase();
      entries.push({ id: `${course.replace(/\s+/g, "")}-${kind}-${start.getFullYear()}${pad(start.getMonth() + 1)}${pad(start.getDate())}-${pad(h1)}00`,
        course, title, instructor, room, start: start.toISOString(), end: end.toISOString(), attendees, status: "active" });
    }
  }
  return { term: "Demo timetable", generatedAt: new Date(nowMs).toISOString(), entries };
}

module.exports = { parseFeed, parseCsv, fetchFeed, demoFeed, COLUMNS, MAX_ENTRIES };
