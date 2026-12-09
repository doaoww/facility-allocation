/* US19 Export & Share: turns the reports the pages already show into files. Pure functions on plain data (no database
   access): service.js checks the session and the role, loads the same report as the live page and calls these.

   - CSV: UTF-8, one header row, RFC 4180 quoting; cells that a spreadsheet would run as a formula are neutralised.
   - PDF: the university template (logo, name, generation timestamp and page numbers on every page), drawn with pdf.js.
   Dates and times are local to the browser that asked: it sends its UTC offset (tz, minutes as in Date.getTimezoneOffset). */
"use strict";
const { createPdf } = require("./pdf");

const APP = "Campus Facility Allocation";
const INK = "#0A0A0A", BODY = "#3A3A3A", MUTED = "#6A6A6A", HAIR = "#DCD5C2", HAIR_SOFT = "#E5E5E5", SOFT = "#FAF5E8", CARD = "#F5F0E0";
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = n => String(n).padStart(2, "0");
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;

/* ---------- local dates and times ---------- */
const wall = (ms, tz) => new Date(new Date(ms).getTime() - tz * 60000); // read with getUTC*: the local wall clock
const isoDate = (ms, tz) => wall(ms, tz).toISOString().slice(0, 10);
const hhmm = (ms, tz) => { const d = wall(ms, tz); return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
const longDate = (ms, tz) => { const d = wall(ms, tz); return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const utcOffset = tz => { const m = -tz, a = Math.abs(m); return `UTC${m < 0 ? "-" : "+"}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`; };
/* "10 Dec 2026, 14:32 (UTC+05:00)": printed on every page of a PDF */
const stamp = (ms, tz) => { const d = wall(ms, tz); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} (${utcOffset(tz)})`; };
/* "1 Sep 2026" from YYYY-MM-DD */
const dayLabel = s => `${+s.slice(8, 10)} ${MONTHS[+s.slice(5, 7) - 1]} ${s.slice(0, 4)}`;
const periodLabel = (from, to) => from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;
const hourLabel = h => `${pad2(h)}:00`;
const statusLabel = s => s === "Approved" ? "Confirmed" : s; // the calendar calls an approved booking "Confirmed"

/* ---------- CSV ---------- */
function csvCell(v) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = "'" + s; // keep spreadsheets from running cell text as a formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = rows => rows.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

/* ---------- PDF template ---------- */
/* m: { title, period, by, generatedAt (ms), tz, org }. Returns a small layout helper: heading, para, kpis, table, end. */
function report(m) {
  const when = stamp(m.generatedAt, m.tz);
  const doc = createPdf({ title: `${m.title} - ${APP}`, author: m.org ? `${APP}, ${m.org}` : APP, subject: m.period, landscape: true, created: new Date(m.generatedAt) });
  const M = 40, right = doc.width - M, full = right - M, bottom = doc.height - 46;
  let y = 0;
  /* the template: logo and names on the left, report title and generation timestamp on the right, on every page */
  const header = () => {
    doc.logo(M, 26, 26);
    doc.text(M + 36, 37, APP, { size: 11, bold: true });
    doc.text(M + 36, 49, m.org || "University facilities", { size: 8.5, colour: MUTED });
    doc.text(right, 37, m.title, { size: 9, bold: true, colour: BODY, align: "right" });
    doc.text(right, 49, `Generated ${when}`, { size: 8.5, colour: MUTED, align: "right" });
    doc.line(M, 62, right, 62, HAIR);
    y = 62;
  };
  const newPage = () => { doc.addPage(); header(); y += 18; };
  const need = h => { if (y + h > bottom) newPage(); };
  header();
  doc.text(M, y + 34, m.title, { size: 20, bold: true });
  doc.text(M, y + 52, m.period, { size: 11, colour: BODY, maxWidth: full });
  doc.text(M, y + 67, `Exported by ${m.by} · generated ${when}`, { size: 9, colour: MUTED, maxWidth: full });
  y += 84;
  return {
    heading(text, note) {
      need(64); y += 8;
      doc.text(M, y + 12, text, { size: 12.5, bold: true });
      if (note) doc.text(right, y + 12, note, { size: 8.5, colour: MUTED, align: "right", maxWidth: full * 0.6 });
      y += 22;
    },
    para(text) {
      for (const ln of doc.wrap(text, 9.5, false, full)) { need(14); doc.text(M, y + 10, ln, { size: 9.5, colour: BODY }); y += 14; }
      y += 4;
    },
    /* a row of boxes: [{ label, value, sub }] */
    kpis(items) {
      need(66);
      const gap = 10, w = (full - gap * (items.length - 1)) / items.length;
      items.forEach((k, i) => {
        const x = M + i * (w + gap);
        doc.rect(x, y, w, 56, SOFT, 8);
        doc.text(x + 12, y + 16, k.label, { size: 8, bold: true, colour: MUTED, maxWidth: w - 24 });
        doc.text(x + 12, y + 36, k.value, { size: 16, bold: true, maxWidth: w - 24 });
        doc.text(x + 12, y + 49, k.sub || "", { size: 7.5, colour: MUTED, maxWidth: w - 24 });
      });
      y += 66;
    },
    /* cols: [{ label, w (relative width), right }]; rows: arrays of values or { text, bold, colour }. The header row is
       repeated on every page the table continues on. */
    table(cols, rows, empty) {
      const sum = cols.reduce((t, c) => t + c.w, 0);
      let x = M;
      const cs = cols.map(c => { const width = c.w / sum * full, o = { ...c, x, width }; x += width; return o; });
      const put = (c, top, text, o) => doc.text(c.right ? c.x + c.width - 8 : c.x + 8, top, text, { ...o, align: c.right ? "right" : "left", maxWidth: c.width - 14 });
      const head = () => { doc.rect(M, y, full, 20, CARD, 4); cs.forEach(c => put(c, y + 13.5, c.label, { size: 8, bold: true, colour: BODY })); y += 20; };
      need(20 + 18); head();
      if (!rows.length) { doc.text(M + 8, y + 14, empty || "Nothing to show for this period.", { size: 9, colour: MUTED }); y += 28; return; }
      for (const row of rows) {
        if (y + 18 > bottom) { newPage(); head(); }
        cs.forEach((c, i) => {
          const v = row[i], cell = v != null && typeof v === "object" ? v : { text: v };
          put(c, y + 12.5, cell.text == null ? "" : String(cell.text), { size: 9, bold: !!cell.bold, colour: cell.colour || (i === 0 ? INK : BODY) });
        });
        y += 18;
        doc.line(M, y, right, y, HAIR_SOFT, 0.5);
      }
      y += 8;
    },
    end() {
      const n = doc.pageCount;
      for (let i = 0; i < n; i++) {
        doc.page(i);
        doc.line(M, doc.height - 34, right, doc.height - 34, HAIR, 0.5);
        doc.text(M, doc.height - 22, `${APP} · ${m.title} · ${m.period} · generated ${when}`, { size: 8, colour: MUTED, maxWidth: full - 80 });
        doc.text(right, doc.height - 22, `Page ${i + 1} of ${n}`, { size: 8, colour: MUTED, align: "right" });
      }
      return doc.end();
    }
  };
}

/* ---------- personal schedule ---------- */
/* o: { user: { name, role }, from, to (YYYY-MM-DD), tz, bookings (as the API returns them), generatedAt (ms), org } */
const SCHEDULE_HEADER = ["Request ID", "Date", "Start", "End", "Room", "Building", "Purpose", "Attendees", "Status"];
const scheduleRows = o => o.bookings.map(b => [b.id, isoDate(b.start, o.tz), hhmm(b.start, o.tz), hhmm(b.end, o.tz), b.facilityName, b.building || "", b.purpose, b.attendees, statusLabel(b.status)]);
const scheduleCsv = o => csv([SCHEDULE_HEADER, ...scheduleRows(o)]);
function schedulePdf(o) {
  const B = o.bookings, hours = B.reduce((t, b) => t + (new Date(b.end) - new Date(b.start)) / 3600e3, 0);
  const r = report({ title: "Personal schedule", period: periodLabel(o.from, o.to), by: `${o.user.name} (${o.user.role})`, generatedAt: o.generatedAt, tz: o.tz, org: o.org });
  r.kpis([
    { label: "BOOKINGS", value: String(B.length), sub: "pending and confirmed" },
    { label: "CONFIRMED", value: String(B.filter(b => b.status === "Approved").length), sub: "approved by a facility manager" },
    { label: "PENDING", value: String(B.filter(b => b.status === "Pending").length), sub: "waiting for approval" },
    { label: "BOOKED TIME", value: `${Math.round(hours * 10) / 10} h`, sub: `times in ${utcOffset(o.tz)}` }
  ]);
  r.heading(`Bookings of ${o.user.name}`, plural(B.length, "booking"));
  r.table([{ label: "DATE", w: 12 }, { label: "TIME", w: 10 }, { label: "ROOM", w: 16 }, { label: "BUILDING", w: 12 }, { label: "PURPOSE", w: 24 }, { label: "PEOPLE", w: 7, right: true }, { label: "STATUS", w: 9 }, { label: "REQUEST ID", w: 13 }],
    B.map(b => [longDate(b.start, o.tz), `${hhmm(b.start, o.tz)}–${hhmm(b.end, o.tz)}`, b.facilityName, b.building || "", b.purpose, b.attendees,
      { text: statusLabel(b.status), bold: true, colour: b.status === "Approved" ? "#146C3A" : "#8A5300" }, b.id]),
    "No pending or confirmed bookings in this period.");
  return r.end();
}

/* ---------- analytics dashboard (US15) ---------- */
/* Rooms with the same number of requests share a rank, as on the page. */
function ranked(rooms) { let rank = 0, prev = null; return rooms.map((x, i) => { if (x.requests !== prev) { rank = i + 1; prev = x.requests; } return { ...x, rank }; }); }
const STATUSES = [["approved", "Approved"], ["pending", "Pending"], ["rejected", "Rejected"], ["cancelled", "Cancelled"], ["changes", "Changes requested"]];
const weekLabel = w => `${w.start} to ${w.end}`;
const weekNote = (w, F) => w.status === "open" ? "Not finished yet" : `Not enough history (${w.historyWeeks} of ${F.method.historyWeeks} weeks have bookings)`;

/* The dashboard as rows of [Section, Item, Metric, Value]: every figure the page shows for the period, once. */
const ANALYTICS_HEADER = ["Section", "Item", "Metric", "Value"];
function analyticsRows(r) {
  const K = r.kpis, B = K.bookings, F = r.forecast, FB = r.feedback, out = [];
  const add = (section, item, metric, value) => out.push([section, item, metric, value == null ? "" : value]);
  add("Report", "", "Period from", r.from); add("Report", "", "Period to", r.to); add("Report", "", "Opening days", r.openDays);
  add("Report", "", "Opening hours", `${hourLabel(r.openHours[0])}-${hourLabel(r.openHours[1])}, Mon-Fri`); add("Report", "", "Generated at (UTC)", r.generatedAt);
  add("Summary", "", "Utilisation (%)", K.utilization); add("Summary", "", "Booked room-hours", K.bookedHours); add("Summary", "", "Available room-hours", K.availableHours);
  add("Summary", "", "Rooms in service", K.rooms); add("Summary", "", "Pending approvals (all)", K.pending.total); add("Summary", "", "Pending approvals (in this period)", K.pending.inPeriod);
  add("Summary", "", "Bookings", B.total); add("Summary", "", "Forecast accuracy (%)", F.sufficient ? F.accuracy : null);
  add("Summary", "", "Peak hour", r.peakHour ? hourLabel(r.peakHour.hour) : null);
  for (const [k, label] of STATUSES) add("Bookings by status", label, "Bookings", B[k]);
  for (const x of ranked(r.topRooms)) {
    add("Most requested rooms", x.name, "Rank", x.rank); add("Most requested rooms", x.name, "Building", x.building || "removed");
    add("Most requested rooms", x.name, "Requests", x.requests); add("Most requested rooms", x.name, "Approved", x.approved); add("Most requested rooms", x.name, "Booked hours", x.hours);
  }
  for (const h of r.hours) { add("Busiest hours", hourLabel(h.hour), "Utilisation (%)", h.utilization); add("Busiest hours", hourLabel(h.hour), "Requests starting", h.requests); }
  for (const d of r.heatmap) for (const h of d.hours) add("Weekday x hour", `${d.day} ${hourLabel(h.hour)}`, "Utilisation (%)", h.utilization);
  if (F.sufficient) { add("Forecast vs actual", "All compared weeks", "Weeks compared", F.compared); add("Forecast vs actual", "All compared weeks", "Average error (%)", F.error);
    add("Forecast vs actual", "All compared weeks", "Average bias (%)", F.bias); add("Forecast vs actual", "All compared weeks", "Weeks inside the 80% range", F.withinRange); }
  for (const w of F.weeks) {
    if (w.status !== "compared") { add("Forecast vs actual", weekLabel(w), "Status", weekNote(w, F)); continue; }
    add("Forecast vs actual", weekLabel(w), "Calendar", w.kind); add("Forecast vs actual", weekLabel(w), "Forecast (h)", w.forecast); add("Forecast vs actual", weekLabel(w), "Actual (h)", w.actual);
    add("Forecast vs actual", weekLabel(w), "Difference (h)", w.error); add("Forecast vs actual", weekLabel(w), "In the 80% range", w.withinRange ? "Yes" : "No");
  }
  add("User feedback", "", "Ratings", FB.count); add("User feedback", "", "Average rating", FB.average);
  add("User feedback", "Bookings", "Ratings", FB.bookings.count); add("User feedback", "Bookings", "Average rating", FB.bookings.average);
  add("User feedback", "Recommendations", "Ratings", FB.recommendations.count); add("User feedback", "Recommendations", "Average rating", FB.recommendations.average);
  add("User feedback", "", "With a comment", FB.comments);
  for (const x of FB.distribution) add("User feedback", plural(x.stars, "star"), "Ratings", x.count);
  return out;
}
const analyticsCsv = r => csv([ANALYTICS_HEADER, ...analyticsRows(r)]);

const pctText = v => v == null ? "—" : `${v}%`;
const signed = v => `${v > 0 ? "+" : ""}${v}`;
const heatTable = (rep, r) => rep.table([{ label: "DAY", w: 8 }, ...r.heatmap[0].hours.map(h => ({ label: hourLabel(h.hour), w: 7, right: true }))],
  r.heatmap.map(d => [d.day, ...d.hours.map(h => pctText(h.utilization))]));

/* meta: { by, generatedAt, tz, org } */
function analyticsPdf(r, meta) {
  const K = r.kpis, B = K.bookings, F = r.forecast, FB = r.feedback;
  const rep = report({ title: "Facility utilisation report", by: meta.by, generatedAt: meta.generatedAt, tz: meta.tz, org: meta.org,
    period: `${periodLabel(r.from, r.to)} · ${plural(r.openDays, "opening day")}, weekdays ${hourLabel(r.openHours[0])}–${hourLabel(r.openHours[1])}` });
  rep.kpis([
    { label: "UTILISATION", value: `${K.utilization}%`, sub: `${K.bookedHours} of ${K.availableHours} room-hours` },
    { label: "PENDING APPROVALS", value: String(K.pending.total), sub: `${K.pending.inPeriod} in this period` },
    { label: "BOOKINGS", value: String(B.total), sub: STATUSES.filter(([k]) => B[k] > 0).map(([k, l]) => `${B[k]} ${l.toLowerCase()}`).join(" · ") || "none in this period" },
    { label: "FORECAST ACCURACY", value: F.sufficient ? pctText(F.accuracy) : "—", sub: F.sufficient ? `${plural(F.compared, "week")} · avg error ${F.error}%` : "not enough data yet" },
    { label: "PEAK HOUR", value: r.peakHour ? hourLabel(r.peakHour.hour) : "—", sub: r.peakHour ? `${r.peakHour.utilization}% of room-hours booked` : "no confirmed bookings" }
  ]);
  rep.heading("Most requested rooms", "Requests that start in the period, all except cancelled ones");
  rep.table([{ label: "RANK", w: 6, right: true }, { label: "ROOM", w: 26 }, { label: "BUILDING", w: 16 }, { label: "TYPE", w: 16 }, { label: "SEATS", w: 8, right: true }, { label: "REQUESTS", w: 9, right: true }, { label: "APPROVED", w: 9, right: true }, { label: "HOURS", w: 10, right: true }],
    ranked(r.topRooms).map(x => [x.rank, x.name, x.building || "removed", x.type || "", x.capacity == null ? "" : x.capacity, x.requests, x.approved, x.hours]), "No room was requested in this period.");
  rep.heading("Busiest hours", "Share of room-hours booked in each opening hour (confirmed bookings)");
  rep.table([{ label: "", w: 16 }, ...r.hours.map(h => ({ label: hourLabel(h.hour), w: 7, right: true }))],
    [["Utilisation", ...r.hours.map(h => ({ text: `${h.utilization}%`, bold: !!r.peakHour && h.hour === r.peakHour.hour }))], ["Requests starting", ...r.hours.map(h => h.requests)]]);
  rep.heading("Weekday × hour", "Booked ÷ available room-hours");
  heatTable(rep, r);
  rep.heading("Forecast vs actual", "Requested room-hours per week, forecast one week ahead");
  if (F.sufficient) rep.para(`Accuracy ${F.accuracy}% · average bias ${signed(F.bias)}% · ${F.withinRange} of ${F.compared} weeks inside the 80% range.`);
  rep.table([{ label: "WEEK", w: 22 }, { label: "CALENDAR", w: 14 }, { label: "FORECAST (H)", w: 12, right: true }, { label: "ACTUAL (H)", w: 12, right: true }, { label: "DIFFERENCE", w: 16, right: true }, { label: "IN 80% RANGE", w: 12 }],
    F.weeks.map(w => w.status === "compared"
      ? [periodLabel(w.start, w.end), w.kind, w.forecast, w.actual, `${signed(w.error)} h${w.errorPct == null ? "" : ` (${signed(w.errorPct)}%)`}`, w.withinRange ? "Yes" : "No"]
      : [periodLabel(w.start, w.end), { text: weekNote(w, F), colour: MUTED }, "", "", "", ""]), "No week of this period can be compared yet.");
  rep.heading("User feedback", "Ratings left in the period (1–5 stars)");
  rep.table([{ label: "RATINGS", w: 10, right: true }, { label: "AVERAGE", w: 10, right: true }, { label: "BOOKINGS (AVG)", w: 14, right: true }, { label: "RECOMMENDATIONS (AVG)", w: 18, right: true }, { label: "WITH A COMMENT", w: 14, right: true },
    ...FB.distribution.slice().reverse().map(x => ({ label: plural(x.stars, "STAR", "STARS"), w: 8, right: true }))],
    FB.count ? [[FB.count, FB.average, FB.bookings.count ? `${FB.bookings.average} (${FB.bookings.count})` : "—", FB.recommendations.count ? `${FB.recommendations.average} (${FB.recommendations.count})` : "—", FB.comments,
      ...FB.distribution.slice().reverse().map(x => x.count)]] : [], "No ratings in this period.");
  return rep.end();
}

/* ---------- occupancy analysis (US10) ---------- */
/* meta: { by, generatedAt, tz, org, building, type } */
function occupancyPdf(r, meta) {
  const O = r.overall, T = r.thresholds, FLAG = { under: "Under-used", over: "Over-used", maintenance: "Under maintenance" };
  const rep = report({ title: "Occupancy report", by: meta.by, generatedAt: meta.generatedAt, tz: meta.tz, org: meta.org,
    period: `${periodLabel(r.from, r.to)} · ${meta.building || "all buildings"} · ${meta.type || "all facility types"} · weekdays ${hourLabel(r.openHours[0])}–${hourLabel(r.openHours[1])}` });
  rep.kpis([
    { label: "UTILISATION", value: `${O.utilization}%`, sub: `${plural(O.rooms, "room")} in service · ${plural(r.openDays, "opening day")}` },
    { label: "BOOKED", value: `${O.bookedHours} h`, sub: `of ${O.availableHours} h available` },
    { label: "UNDER-USED ROOMS", value: String(O.under), sub: `below ${T.under}%` },
    { label: "OVER-USED ROOMS", value: String(O.over), sub: `${T.over}% or more` }
  ]);
  rep.heading("By building");
  rep.table([{ label: "BUILDING", w: 30 }, { label: "ROOMS", w: 10, right: true }, { label: "BOOKED HOURS", w: 14, right: true }, { label: "UTILISATION", w: 14, right: true }, { label: "SEAT FILL", w: 14, right: true }],
    r.buildings.map(b => [b.building, b.rooms, b.hours, pctText(b.utilization), pctText(b.seatFill)]), "No rooms match the filters.");
  rep.heading("Heat-map: day of week × hour", "Utilisation of confirmed bookings");
  heatTable(rep, r);
  rep.heading("By room", plural(r.rooms.length, "room"));
  rep.table([{ label: "ROOM", w: 22 }, { label: "BUILDING", w: 14 }, { label: "TYPE", w: 14 }, { label: "SEATS", w: 7, right: true }, { label: "BOOKINGS", w: 9, right: true }, { label: "BOOKED H", w: 9, right: true }, { label: "AVAILABLE H", w: 10, right: true },
    { label: "UTILISATION", w: 10, right: true }, { label: "SEAT FILL", w: 9, right: true }, { label: "FLAG", w: 14 }],
    r.rooms.map(x => [x.name, x.building, x.type, x.capacity, x.bookings, x.hours, x.availableHours, { text: pctText(x.utilization), bold: true }, pctText(x.seatFill), FLAG[x.flag] || ""]), "No rooms match the filters.");
  return rep.end();
}

module.exports = { scheduleCsv, schedulePdf, scheduleRows, SCHEDULE_HEADER, analyticsCsv, analyticsPdf, analyticsRows, ANALYTICS_HEADER, occupancyPdf, csv, stamp, periodLabel, APP };
