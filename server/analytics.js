/* US9 Demand Forecasting and US10 Occupancy Analysis: pure calculations on plain data (no database access),
   so they are easy to test. service.js loads the rows, checks the role and calls these.

   Time: the browser sends its UTC offset (tz, minutes as in Date.getTimezoneOffset), so "08:00" and "Monday" mean
   the user's local time even when the server runs in UTC (Vercel). A "day" is a whole local day, numbered from 1970-01-01. */
"use strict";

const OPEN_HOUR = 8, CLOSE_HOUR = 20;            // rooms are bookable 08:00-20:00 on weekdays
const HOURS_PER_DAY = CLOSE_HOUR - OPEN_HOUR;
const UNDER_USED = 0.2, OVER_USED = 0.8;         // US10: utilisation below 20 % / at least 80 % is flagged
const FORECAST_UNDER = 0.25, FORECAST_OVER = 0.85; // US9: forecast utilisation flags
const DAY = 86400e3, HOUR = 3600e3;
const DEFAULT_FACTORS = { Teaching: 1, Exams: 1.25, Break: 0.2 }; // used until the history contains such weeks
const SMOOTHING = 0.4, Z80 = 1.2816;              // level smoothing; 80 % prediction band

const local = (ms, tz) => ms - tz * 60000;        // shift a UTC instant to local wall-clock "as if UTC"
const dayOf = (ms, tz) => Math.floor(local(ms, tz) / DAY);
const dow = day => new Date(day * DAY).getUTCDay(); // 0 Sunday … 6 Saturday
const isWeekday = day => dow(day) >= 1 && dow(day) <= 5;
const dayStr = day => new Date(day * DAY).toISOString().slice(0, 10);
const dayFromStr = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY;
const round = (v, d) => Math.round(v * 10 ** (d || 0)) / 10 ** (d || 0);
const pct = v => round(v * 100, 1);
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;

/* Minutes of [s, e) (local ms) that fall in each opening hour of `day`: returns an array of 12 numbers. */
function minutesPerHour(s, e, day) {
  const out = new Array(HOURS_PER_DAY).fill(0);
  for (let i = 0; i < HOURS_PER_DAY; i++) {
    const a = day * DAY + (OPEN_HOUR + i) * HOUR, z = a + HOUR;
    out[i] = Math.max(0, Math.min(e, z) - Math.max(s, a)) / 60000;
  }
  return out;
}

/* ===== US10: occupancy =====
   rooms:       [{ id, name, type, building, floor, capacity, status }]
   bookings:    confirmed (Approved) bookings [{ id, facilityId, start, end (ms), attendees, purpose }]
   maintenance: maintenance periods [{ facilityId, start, end (ms, null = still going on) }]
   current:     Approved bookings running at nowMs (for the live view; defaults to `bookings`)
   fromDay..toDay: local days, inclusive.
   Utilisation = booked minutes / available minutes, where available = weekday opening hours minus maintenance periods.
   Booked minutes that fall inside a maintenance period do not count either. */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LIVE = { OCCUPIED: "Occupied", FREE: "Free", MAINTENANCE: "Under Maintenance" };

/* Sorted, non-overlapping copy of [start, end) intervals. */
function merge(list) {
  const out = [];
  for (const [a, z] of [...list].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], z); else out.push([a, z]);
  }
  return out;
}

function occupancy({ rooms, bookings, maintenance, current, fromDay, toDay, nowMs, tz }) {
  const days = [];
  for (let d = fromDay; d <= toDay; d++) if (isWeekday(d)) days.push(d);
  const perDow = [0, 0, 0, 0, 0, 0, 0];
  for (const d of days) perDow[dow(d)]++;
  /* Rooms currently Under Maintenance get their own row but are left out of the overall, building and heat-map figures. */
  const inService = r => r.status !== "Under Maintenance";
  const H = HOURS_PER_DAY, n = rooms.length, nIn = rooms.filter(inService).length;
  /* cells: day-of-week × opening hour, in minutes summed over all rooms */
  const avail = new Array(7 * H).fill(0), booked = new Array(7 * H).fill(0);
  for (let w = 0; w < 7; w++) for (let i = 0; i < H; i++) avail[w * H + i] = nIn * perDow[w] * 60;
  /* Calls add(dayOfWeek, hourIndex, minutes) for the part of [s, e) (local ms) inside weekday opening hours of the range. */
  const spread = (s, e, add) => {
    for (let d = Math.max(fromDay, Math.floor(s / DAY)); d <= Math.min(toDay, Math.floor((e - 1) / DAY)); d++) {
      if (!isWeekday(d)) continue;
      minutesPerHour(s, e, d).forEach((v, i) => { if (v) add(dow(d), i, v); });
    }
  };

  const byId = new Map(rooms.map(r => [r.id, { ...r, minutes: 0, seatMinutes: 0, bookings: 0, available: days.length * H * 60, down: [] }]));
  for (const m of maintenance || []) {
    const r = byId.get(m.facilityId);
    if (r) r.down.push([local(m.start, tz), m.end == null ? Infinity : local(m.end, tz)]);
  }
  for (const r of byId.values()) {
    /* A room set to Under Maintenance without a recorded period (data from before periods existed): its start is unknown,
       so the whole selected range counts as maintenance. */
    if (r.status === "Under Maintenance" && !r.down.some(([, z]) => z === Infinity)) r.down.push([-Infinity, Infinity]);
    r.down = merge(r.down);
    for (const [a, z] of r.down) spread(a, z, (w, i, v) => { if (inService(r)) avail[w * H + i] -= v; r.available -= v; });
  }

  for (const b of bookings) {
    const r = byId.get(b.facilityId); if (!r) continue;
    const s = local(b.start, tz), e = local(b.end, tz);
    let counted = 0;
    const add = sign => (w, i, v) => { if (inService(r)) booked[w * H + i] += sign * v; counted += sign * v; };
    spread(s, e, add(1));
    for (const [a, z] of r.down) if (a < e && z > s) spread(Math.max(s, a), Math.min(e, z), add(-1));
    if (counted <= 0) continue;
    r.minutes += counted; r.seatMinutes += counted * Math.min(1, b.attendees / r.capacity); r.bookings++;
  }

  const rate = (b, a) => a > 0 ? pct(b / a) : null;
  const sum = (arr, keep) => arr.reduce((t, v, k) => keep(Math.floor(k / H), k % H) ? t + v : t, 0);
  const list = [...byId.values()];
  const flagOf = (r, u) => r.status !== "Active" ? "maintenance" : u == null ? null : u < pct(UNDER_USED) ? "under" : u >= pct(OVER_USED) ? "over" : null;
  const roomsOut = list.map(r => {
    const u = rate(r.minutes, r.available);
    return { id: r.id, name: r.name, type: r.type, building: r.building, floor: r.floor, capacity: r.capacity, status: r.status,
      bookings: r.bookings, hours: round(r.minutes / 60, 2), availableHours: round(r.available / 60, 2), utilization: u,
      seatFill: r.minutes ? pct(r.seatMinutes / r.minutes) : null, flag: flagOf(r, u) };
  }).sort((a, b) => (b.utilization ?? -1) - (a.utilization ?? -1) || a.name.localeCompare(b.name));

  const buildings = {};
  for (const r of list.filter(inService)) {
    const g = buildings[r.building] || (buildings[r.building] = { building: r.building, rooms: 0, minutes: 0, available: 0, seatMinutes: 0 });
    g.rooms++; g.minutes += r.minutes; g.available += r.available; g.seatMinutes += r.seatMinutes;
  }
  const counted = list.filter(inService), total = counted.reduce((t, r) => t + r.minutes, 0), totalAvail = counted.reduce((t, r) => t + r.available, 0);
  const hours = Array.from({ length: H }, (_, i) => ({ hour: OPEN_HOUR + i, utilization: rate(sum(booked, (w, k) => k === i), sum(avail, (w, k) => k === i)) ?? 0 }));
  const heatmap = [1, 2, 3, 4, 5].map(w => ({ day: DAY_NAMES[w], days: perDow[w],
    hours: Array.from({ length: H }, (_, i) => ({ hour: OPEN_HOUR + i, bookedHours: round(booked[w * H + i] / 60, 2), availableHours: round(avail[w * H + i] / 60, 2),
      utilization: rate(booked[w * H + i], avail[w * H + i]) })) }));

  /* Live view: maintenance (room status or a maintenance period now) wins over a booking; otherwise Occupied or Free. */
  const L = local(nowMs, tz), running = (current || bookings).filter(b => b.start <= nowMs && b.end > nowMs);
  const live = list.map(r => {
    const b = running.find(x => x.facilityId === r.id);
    const state = r.status === "Under Maintenance" || r.down.some(([a, z]) => a <= L && L < z) ? LIVE.MAINTENANCE : b ? LIVE.OCCUPIED : LIVE.FREE;
    return { id: r.id, name: r.name, type: r.type, building: r.building, floor: r.floor, capacity: r.capacity, state,
      ...(state === LIVE.OCCUPIED ? { bookingId: b.id, until: new Date(b.end).toISOString(), attendees: b.attendees, purpose: b.purpose } : {}) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const inUse = live.filter(r => r.state === LIVE.OCCUPIED);
  const count = s => live.filter(r => r.state === s).length;

  return {
    from: dayStr(fromDay), to: dayStr(toDay), openDays: days.length, openHours: [OPEN_HOUR, CLOSE_HOUR], thresholds: { under: pct(UNDER_USED), over: pct(OVER_USED) },
    rooms: roomsOut,
    overall: { rooms: nIn, bookedHours: round(total / 60, 2), availableHours: round(totalAvail / 60, 2), utilization: rate(total, totalAvail) ?? 0,
      under: roomsOut.filter(r => r.flag === "under").length, over: roomsOut.filter(r => r.flag === "over").length },
    buildings: Object.values(buildings).map(g => ({ building: g.building, rooms: g.rooms, hours: round(g.minutes / 60, 1),
      utilization: rate(g.minutes, g.available) ?? 0, seatFill: g.minutes ? pct(g.seatMinutes / g.minutes) : null }))
      .sort((a, b) => b.utilization - a.utilization),
    hours,
    weekdays: [1, 2, 3, 4, 5].map(w => ({ day: DAY_NAMES[w], utilization: rate(sum(booked, d => d === w), sum(avail, d => d === w)) ?? 0 })),
    heatmap,
    peakHour: hours.reduce((a, b) => b.utilization > a.utilization ? b : a, hours[0]),
    now: { at: new Date(nowMs).toISOString(), live, inUse, rooms: n, utilization: n ? pct(inUse.length / n) : 0,
      occupied: inUse.length, free: count(LIVE.FREE), maintenance: count(LIVE.MAINTENANCE),
      open: isWeekday(dayOf(nowMs, tz)) && (L % DAY) >= OPEN_HOUR * HOUR && (L % DAY) < CLOSE_HOUR * HOUR }
  };
}

/* CSV export of an occupancy() result: per-room utilisation, then the day × hour heat-map. */
function occupancyCsv(o, filters) {
  const cell = v => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;                  // keep spreadsheets from running cell text as a formula
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const line = a => a.map(cell).join(",");
  const out = [
    line(["Occupancy report", `${o.from} to ${o.to}`]),
    line(["Building", (filters && filters.building) || "All"]), line(["Facility type", (filters && filters.type) || "All"]),
    line(["Opening hours", `${pad2(o.openHours[0])}:00-${pad2(o.openHours[1])}:00, Mon-Fri`]),
    line(["Overall utilisation (%)", o.overall.utilization]), "",
    line(["Room ID", "Room", "Building", "Type", "Floor", "Capacity", "Status", "Confirmed bookings", "Booked hours", "Available hours", "Utilisation (%)", "Seat fill (%)", "Flag"]),
    ...o.rooms.map(r => line([r.id, r.name, r.building, r.type, r.floor, r.capacity, r.status, r.bookings, r.hours, r.availableHours, r.utilization, r.seatFill,
      { under: "Under-used", over: "Over-used", maintenance: "Under maintenance" }[r.flag] || ""])), "",
    line(["Heat-map: utilisation (%) by day and hour"]),
    line(["Day", ...o.hours.map(h => `${pad2(h.hour)}:00`)]),
    ...o.heatmap.map(d => line([d.day, ...d.hours.map(h => h.utilization)]))
  ];
  return out.join("\r\n") + "\r\n";
}
const pad2 = n => String(n).padStart(2, "0");

/* ===== US9: demand forecast =====
   Weekly demand (requested room-hours, any status except Cancelled) per room type is
     1. normalised: divided by the calendar factor of its week (teaching / exams / break) and by enrollment (per 1000 students);
     2. smoothed (exponential smoothing of the level) with a least-squares trend;
     3. projected forward and re-scaled by the coming weeks' calendar factor and enrollment.
   Calendar factors are learned from the history (demand in exam/break weeks relative to teaching weeks) when it contains
   such weeks, otherwise defaults are used. Already-requested hours are a floor for the forecast.
   The same model is also fitted per room (on that room's own weekly hours) for the per-room forecast; a room offers
   5 × 12 = 60 hours a week and its forecast and range are capped there.
   rooms: Active rooms [{ id, name, type, building, floor, capacity }]; demand: [{ facilityId, type, start (ms), hours }]; calendar: [{ name, kind, start, end }] (YYYY-MM-DD);
   terms: [{ term, start, end, students }]. */
function forecast({ rooms, demand, calendar, terms, nowMs, tz, weeks, historyWeeks }) {
  const H = historyWeeks || 12;
  const today = dayOf(nowMs, tz), monday = today - (dow(today) + 6) % 7;
  const types = [...new Set(rooms.map(r => r.type))].sort();
  const roomsOf = t => rooms.filter(r => r.type === t).length;

  const kindOfDay = s => { const c = calendar.find(c => c.start <= s && s <= c.end); return c ? c.kind : "Teaching"; };
  const studentsOn = s => {
    const t = terms.find(t => t.start <= s && s <= t.end);
    if (t) return { term: t.term, students: t.students };
    const near = [...terms].sort((a, b) => Math.abs(dayFromStr(a.start) - dayFromStr(s)) - Math.abs(dayFromStr(b.start) - dayFromStr(s)))[0];
    return near ? { term: near.term + " (nearest)", students: near.students } : { term: "—", students: 1000 };
  };
  const week = i => { // i: weeks from the current week (negative = past)
    const mon = monday + 7 * i, ds = [0, 1, 2, 3, 4].map(k => dayStr(mon + k)), count = {};
    for (const s of ds) { const k = kindOfDay(s); count[k] = (count[k] || 0) + 1; }
    const kind = Object.keys(count).sort((a, b) => count[b] - count[a] || ["Exams", "Teaching", "Break"].indexOf(a) - ["Exams", "Teaching", "Break"].indexOf(b))[0];
    const periods = [...new Set(ds.map(s => (calendar.find(c => c.start <= s && s <= c.end) || {}).name).filter(Boolean))];
    return { index: i, start: dayStr(mon), end: dayStr(mon + 4), kind, periods, ...studentsOn(ds[2]), hours: Object.fromEntries(types.map(t => [t, 0])), room: {} };
  };
  const hist = [], fut = [];
  for (let i = -H; i <= -1; i++) hist.push(week(i));
  for (let i = 1; i <= weeks; i++) fut.push(week(i));
  for (const d of demand) {
    const i = Math.floor((dayOf(d.start, tz) - monday) / 7);
    const w = i < 0 ? hist[i + H] : i > 0 ? fut[i - 1] : null;
    if (w && d.type in w.hours) w.hours[d.type] += d.hours;
    if (w && d.facilityId != null) w.room[d.facilityId] = (w.room[d.facilityId] || 0) + d.hours;
  }
  const per1000 = w => w.students / 1000 || 1;
  const totalOf = w => types.reduce((a, t) => a + w.hours[t], 0);

  // calendar factors learned from history (relative to teaching weeks)
  const norm = hist.map(w => ({ kind: w.kind, v: totalOf(w) / per1000(w) }));
  const teach = mean(norm.filter(x => x.kind === "Teaching").map(x => x.v));
  const factors = {};
  for (const k of Object.keys(DEFAULT_FACTORS)) {
    const ks = norm.filter(x => x.kind === k);
    factors[k] = k === "Teaching" ? { value: 1, source: "reference", weeks: ks.length }
      : teach > 0 && ks.length ? { value: round(mean(ks.map(x => x.v)) / teach, 3), source: "learned", weeks: ks.length }
      : { value: DEFAULT_FACTORS[k], source: "default", weeks: 0 };
  }
  const f = k => factors[k].value || DEFAULT_FACTORS[k];

  /* level (exponential smoothing), trend (least squares, capped) and residual spread of a normalised weekly series */
  const fit = y => {
    let level = y[0] || 0;
    for (const v of y.slice(1)) level = SMOOTHING * v + (1 - SMOOTHING) * level;
    const n = y.length, xm = (n - 1) / 2, ym = mean(y);
    let sxy = 0, sxx = 0;
    y.forEach((v, i) => { sxy += (i - xm) * (v - ym); sxx += (i - xm) ** 2; });
    let slope = sxx ? sxy / sxx : 0;
    const cap = 0.05 * ym; slope = Math.max(-cap, Math.min(cap, slope)); // at most ±5 % of the mean per week
    const sd = Math.sqrt(mean(y.map((v, i) => (v - (ym + slope * (i - xm))) ** 2)));
    return { level, slope, sd };
  };
  const model = {};
  for (const t of types) model[t] = fit(hist.map(w => w.hours[t] / f(w.kind) / per1000(w)));
  /* forecast for week w: point, 80 % band, already requested hours as a floor, optionally capped at capacity */
  const project = (m, w, booked, cap) => {
    const scale = f(w.kind) * per1000(w), k = w.index + 1; // weeks after the last history week
    const base = Math.max(0, m.level + m.slope * k) * scale, band = Z80 * m.sd * scale, lim = v => cap == null ? v : Math.min(cap, v);
    const hours = lim(Math.max(base, booked));
    return { hours, low: lim(Math.max(booked, base - band)), high: lim(Math.max(hours, base + band)) };
  };

  const cell = (hours, lo, hi, booked, capacity) => {
    const u = capacity ? hours / capacity : 0;
    return { hours: round(hours, 1), low: round(lo, 1), high: round(hi, 1), booked: round(booked, 1), capacity, utilization: pct(u),
      lowUtilization: capacity ? pct(lo / capacity) : 0, highUtilization: capacity ? pct(hi / capacity) : 0,
      // flags compare the displayed (rounded) percentage, so a room shown at 25.0 % is never flagged "under 25 %"
      flag: pct(u) > pct(FORECAST_OVER) ? "over" : pct(u) < pct(FORECAST_UNDER) ? "under" : null };
  };
  const out = fut.map(w => {
    const byType = {};
    let H0 = 0, L0 = 0, U0 = 0, B0 = 0, C0 = 0;
    for (const t of types) {
      const booked = w.hours[t], capacity = roomsOf(t) * 5 * HOURS_PER_DAY, p = project(model[t], w, booked);
      byType[t] = cell(p.hours, p.low, p.high, booked, capacity);
      const hours = p.hours;
      H0 += hours; L0 += byType[t].low; U0 += byType[t].high; B0 += booked; C0 += capacity;
    }
    return { start: w.start, end: w.end, kind: w.kind, periods: w.periods, term: w.term, students: w.students, types: byType, total: cell(H0, L0, U0, B0, C0) };
  });
  const ROOM_WEEK = 5 * HOURS_PER_DAY;
  const roomsOut = rooms.filter(r => r.id != null).map(r => {
    const m = fit(hist.map(w => (w.room[r.id] || 0) / f(w.kind) / per1000(w)));
    return { id: r.id, name: r.name, type: r.type, building: r.building, floor: r.floor, capacity: r.capacity,
      history: round(mean(hist.map(w => w.room[r.id] || 0)), 1),
      weeks: fut.map(w => { const booked = w.room[r.id] || 0, p = project(m, w, booked, ROOM_WEEK); return { start: w.start, ...cell(p.hours, p.low, p.high, booked, ROOM_WEEK) }; }) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const capacityOf = t => roomsOf(t) * 5 * HOURS_PER_DAY, cap = types.reduce((a, t) => a + capacityOf(t), 0);
  return {
    generatedFor: dayStr(today), types: types.map(t => ({ type: t, rooms: roomsOf(t), weeklyCapacity: capacityOf(t) })),
    weeks: out,
    rooms: roomsOut,
    history: hist.map(w => ({ start: w.start, end: w.end, kind: w.kind, term: w.term, students: w.students,
      types: Object.fromEntries(types.map(t => [t, round(w.hours[t], 1)])), total: round(totalOf(w), 1), utilization: cap ? pct(totalOf(w) / cap) : 0 })),
    factors,
    peak: out.reduce((a, b) => !a || b.total.utilization > a.total.utilization ? b : a, null),
    method: { historyWeeks: H, smoothing: SMOOTHING, band: "80%", openHours: [OPEN_HOUR, CLOSE_HOUR], thresholds: { under: pct(FORECAST_UNDER), over: pct(FORECAST_OVER) } }
  };
}

/* ===== US15: forecast vs actual =====
   A back-test of the US9 model with the data the system already holds. For every week that overlaps
   [fromDay, toDay] and is over, forecast() is run as it would have been on the Monday of the week before
   (a one-week-ahead forecast): it only sees requests that started before that Monday or had already been created by
   then. The result is compared with the hours that were actually requested for the week.
   A week is only compared when at least minHistoryWeeks of the 12 history weeks before it contain demand; otherwise it
   is reported as "insufficient" and no number is made up. Weeks that are not over yet are "open".
   demand: [{ type, start (ms), hours, created (ms) }] of every request except cancelled ones. */
function forecastAccuracy({ rooms, demand, calendar, terms, fromDay, toDay, nowMs, tz, historyWeeks, minHistoryWeeks }) {
  const H = historyWeeks || 12, MIN = minHistoryWeeks || 4;
  const today = dayOf(nowMs, tz), mondayOf = d => d - (dow(d) + 6) % 7;
  const types = new Set(rooms.map(r => r.type)), slim = rooms.map(r => ({ type: r.type })); // no ids: per-room models are not needed here
  const actualByWeek = new Map();
  for (const d of demand) if (types.has(d.type)) { const m = mondayOf(dayOf(d.start, tz)); actualByWeek.set(m, (actualByWeek.get(m) || 0) + d.hours); }
  const weeks = [];
  for (let m = mondayOf(fromDay); m <= toDay; m += 7) { // every week that overlaps the period
    const base = { start: dayStr(m), end: dayStr(m + 4) };
    if (m + 7 > today) { weeks.push({ ...base, status: "open" }); continue; }
    const asOf = (m - 7) * DAY + tz * 60000; // local midnight of the Monday one week earlier
    const f = forecast({ rooms: slim, demand: demand.filter(d => d.start < asOf || d.created < asOf), calendar, terms, nowMs: asOf, tz, weeks: 1, historyWeeks: H });
    const known = f.history.filter(h => h.total > 0).length;
    if (known < MIN) { weeks.push({ ...base, status: "insufficient", historyWeeks: known }); continue; }
    const c = f.weeks[0].total, actual = round(actualByWeek.get(m) || 0, 1);
    weeks.push({ ...base, status: "compared", kind: f.weeks[0].kind, forecast: c.hours, low: c.low, high: c.high, actual, capacity: c.capacity,
      error: round(c.hours - actual, 1), errorPct: actual > 0 ? round((c.hours - actual) / actual * 100, 1) : null, withinRange: actual >= c.low && actual <= c.high, historyWeeks: known });
  }
  const done = weeks.filter(w => w.status === "compared"), sumActual = done.reduce((t, w) => t + w.actual, 0), sumAbs = done.reduce((t, w) => t + Math.abs(w.error), 0);
  /* accuracy = 100 % minus the weighted absolute percentage error (total absolute error ÷ total actual hours) */
  const wape = done.length && sumActual > 0 ? sumAbs / sumActual * 100 : null;
  return { weeks, compared: done.length, insufficient: weeks.filter(w => w.status === "insufficient").length, open: weeks.filter(w => w.status === "open").length,
    sufficient: done.length > 0, accuracy: wape == null ? null : round(Math.max(0, 100 - wape), 1), error: wape == null ? null : round(wape, 1),
    bias: done.length && sumActual > 0 ? round(done.reduce((t, w) => t + w.error, 0) / sumActual * 100, 1) : null,
    withinRange: done.filter(w => w.withinRange).length, method: { historyWeeks: H, minHistoryWeeks: MIN, horizon: "1 week ahead", band: "80%" } };
}

module.exports = { occupancy, occupancyCsv, LIVE, forecast, forecastAccuracy, dayOf, dayFromStr, dayStr, dow, isWeekday, DAY, HOUR, OPEN_HOUR, CLOSE_HOUR, HOURS_PER_DAY, UNDER_USED, OVER_USED, FORECAST_UNDER, FORECAST_OVER };
