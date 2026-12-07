/* US11 Resource Optimization Suggestions: a pure, deterministic heuristic on plain data (no database access).
   service.js loads the rooms, the bookings of the horizon, the US9 forecast and the US10 occupancy, and calls optimize().

   The engine only ever changes the ROOM of a booking, never its time, and only proposes; nothing is written here.
   Placement score of a booking in a room (same idea as the US6 recommendation scoring, 100 points):
     seat fit 55 (attendees ÷ seats) + equipment 15 (share of the current room's equipment the new room also has; a microphone
     only counts for groups of 40+) + building 15 (same building as now, else one the requester often books in) + demand 15 (rooms the US9 forecast /
     US10 occupancy show as quiet score higher, so busy rooms are freed and quiet rooms get used).
   Hard rules: seats ≥ attendees, room Active, no overlap with any Pending/Approved booking, laboratory bookings stay in
   laboratories (and nothing else is moved into one). A move is proposed only if the score improves by MIN_GAIN points and
   the seat fit does not get worse. Bookings whose room is invalid (deleted, under maintenance, inactive or now too small)
   are "conflicts" and get a placement in any valid room.
   Deterministic: a seeded PRNG (mulberry32) only perturbs the order in which bookings are processed across RESTARTS
   greedy passes; the plan with the best objective wins. Same input + same seed → same output. */
"use strict";
const A = require("./analytics");

const W = { fit: 55, equipment: 15, building: 15, demand: 15 };
const MIN_GAIN = 5;      // score points a move must improve by (avoids churn for tiny differences)
const MIC_FROM = 40;     // a microphone only matters for groups of this size and up
const RESTARTS = 12;
const GENERIC = new Set(["Classroom", "Conference Room", "Other"]); // interchangeable room types
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const pct = v => round(v * 100, 1);

function mulberry32(seed) {
  let x = seed | 0;
  return () => { x = x + 0x6D2B79F5 | 0; let t = Math.imul(x ^ x >>> 15, 1 | x); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const overlaps = (list, s, e, skip) => list.some(x => x.id !== skip && x.start < e && x.end > s);
const hoursOf = b => (b.end - b.start) / A.HOUR;

/* Is `room` an acceptable (hard-constraint) home for booking b, whose current room is `from` (may be null)? */
function allowed(b, room, from) {
  if (!room || room.status !== "Active" || room.capacity < b.attendees) return false;
  if (from && from.type === "Laboratory") return room.type === "Laboratory";
  return GENERIC.has(room.type);
}
const validNow = (b, from) => !!from && from.status === "Active" && from.capacity >= b.attendees;

/* rooms: every facility [{ id, name, type, building, floor, capacity, status, equipment[] }]
   bookings: Pending/Approved bookings touching the horizon [{ id, facilityId, facilityName, username, userName, start, end (ms), attendees, purpose, status }]
   fromMs/toMs: the horizon; bookings starting inside it (and after nowMs) are candidates, the rest are fixed obstacles
   prefs: { username: { building: n } } booking history per requester (US6 "preferred building")
   demand: { roomId: { weekStart(YYYY-MM-DD): { utilization, flag, source } } } from the US9 forecast, plus { roomId: { recent: utilization } } from US10
   fromDay/toDay: the horizon as local days (for the room-hour utilisation); tz: browser UTC offset (minutes) */
function optimize({ rooms, bookings, fromMs, toMs, nowMs, seed, prefs, demand, fromDay, toDay, tz }) {
  const byId = new Map(rooms.map(r => [r.id, r]));
  const targets = rooms.filter(r => r.status === "Active").sort((a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name));
  const candidates = bookings.filter(b => !b.fixed && b.start >= fromMs && b.start < toMs && b.start > nowMs).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const candidateIds = new Set(candidates.map(b => b.id));
  const mondayOf = ms => { const d = A.dayOf(ms, tz); return A.dayStr(d - (A.dow(d) + 6) % 7); };
  const demandOf = (roomId, startMs) => {
    const d = (demand || {})[roomId] || {};
    const f = d[mondayOf(startMs)];
    if (f) return { utilization: f.utilization, flag: f.flag, source: "forecast" };
    return { utilization: d.recent == null ? 0 : d.recent, flag: d.recentFlag || null, source: "occupancy" };
  };

  function score(b, room, from) {
    const fit = Math.min(1, b.attendees / room.capacity);
    const eqFrom = from ? (from.equipment || []).filter(e => !(e === "Microphone" && b.attendees < MIC_FROM)) : [];
    const eq = eqFrom.length ? eqFrom.filter(e => (room.equipment || []).includes(e)).length / eqFrom.length : 1;
    const hist = (prefs || {})[b.username] || {};
    const bld = from ? (room.building === from.building ? 1 : hist[room.building] ? 0.5 : 0) : (hist[room.building] ? 1 : 0.5);
    const dm = demandOf(room.id, b.start);
    const dem = 1 - Math.min(1, (dm.utilization || 0) / 100);
    return { score: W.fit * fit + W.equipment * eq + W.building * bld + W.demand * dem, fit, eq, bld, demand: dm };
  }

  /* one greedy pass in the given order; returns the plan and its objective */
  function pass(order) {
    const occ = {};
    for (const b of bookings) (occ[b.facilityId] = occ[b.facilityId] || []).push({ id: b.id, start: b.start, end: b.end });
    const suggestions = [];
    let objective = 0;
    for (const b of order) {
      const from = byId.get(b.facilityId) || null, ok = validNow(b, from);
      const cur = ok ? score(b, from, from) : { score: 0, fit: 0 };
      let best = null;
      for (const room of targets) {
        if (from && room.id === from.id) continue;
        if (!allowed(b, room, from)) continue;
        if (overlaps(occ[room.id] || [], b.start, b.end, b.id)) continue;
        const s = score(b, room, from);
        if (!best || s.score > best.s.score + 1e-9) best = { room, s };
      }
      if (!best) continue;
      if (ok && (best.s.score - cur.score < MIN_GAIN || best.s.fit + 1e-9 < cur.fit)) continue;
      // move it
      if (from) occ[from.id] = (occ[from.id] || []).filter(x => x.id !== b.id);
      (occ[best.room.id] = occ[best.room.id] || []).push({ id: b.id, start: b.start, end: b.end });
      const gain = (best.s.fit - cur.fit) * hoursOf(b);
      objective += gain + (ok ? 0 : 1000);
      suggestions.push({ b, from, to: best.room, cur, best: best.s, ok });
    }
    return { suggestions, objective };
  }

  /* restart 0: most to gain first; later restarts: seeded shuffles */
  const rand = mulberry32(seed || 1);
  const potential = new Map(candidates.map(b => {
    const from = byId.get(b.facilityId) || null, ok = validNow(b, from), cur = ok ? score(b, from, from).score : 0;
    let m = 0;
    for (const room of targets) if (allowed(b, room, from)) m = Math.max(m, score(b, room, from).score);
    return [b.id, (ok ? 0 : 1000) + m - cur];
  }));
  let bestPlan = null;
  for (let r = 0; r < RESTARTS; r++) {
    const order = [...candidates];
    if (r === 0) order.sort((a, b) => potential.get(b.id) - potential.get(a.id) || a.start - b.start || a.id.localeCompare(b.id));
    else for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const p = pass(order);
    if (!bestPlan || p.objective > bestPlan.objective + 1e-9) bestPlan = p;
  }

  /* metrics before / after over the candidates */
  const totalHours = candidates.reduce((t, b) => t + hoursOf(b), 0) || 1;
  const metrics = placed => {
    let seat = 0, booked = 0, conflicts = 0;
    for (const b of candidates) {
      const room = byId.get(placed[b.id] || b.facilityId) || null;
      if (!validNow(b, room)) { conflicts++; continue; }
      seat += Math.min(1, b.attendees / room.capacity) * hoursOf(b); booked += hoursOf(b);
    }
    let days = 0;
    for (let d = fromDay; d <= toDay; d++) if (A.isWeekday(d)) days++;
    const avail = targets.length * days * A.HOURS_PER_DAY;
    return { seatUtilization: pct(seat / totalHours), roomHourUtilization: avail ? pct(Math.min(1, booked / avail)) : 0, bookedHours: round(booked, 1), availableHours: avail, conflicts };
  };
  const moved = Object.fromEntries(bestPlan.suggestions.map(x => [x.b.id, x.to.id]));
  const before = metrics({}), after = metrics(moved);

  const suggestions = bestPlan.suggestions.map((x, i) => {
    const b = x.b, gainPp = round((x.best.fit - x.cur.fit) * hoursOf(b) / totalHours * 100, 2);
    const reasons = [];
    if (!x.ok) reasons.push(!x.from ? "The booking has no room (its room was deleted)" : x.from.status !== "Active" ? `${x.from.name} is ${x.from.status.toLowerCase()}` : `${x.from.name} seats ${x.from.capacity}, but ${b.attendees} people are expected`);
    reasons.push(`${x.to.capacity} seats for ${b.attendees} people: ${pct(x.best.fit)}% seat fit` + (x.ok ? ` (now ${pct(x.cur.fit)}%)` : ""));
    if (x.from && x.from.equipment && x.from.equipment.length) reasons.push(x.best.eq >= 1 ? `Has all of ${x.from.name}'s equipment` : x.best.eq > 0 ? `Has ${Math.round(x.best.eq * 100)}% of ${x.from.name}'s equipment` : `Lacks ${x.from.name}'s equipment`);
    reasons.push(x.best.bld >= 1 ? `In ${x.to.building}` + (x.from ? ", the same building" : ", a building the requester books in") : x.best.bld > 0 ? `In ${x.to.building}, a building the requester often books in` : `In ${x.to.building}, a different building`);
    const dmTo = x.best.demand, dmFrom = x.from ? demandOf(x.from.id, b.start) : null;
    if (dmFrom && dmFrom.flag === "over") reasons.push(`Frees ${round(hoursOf(b), 1)} h in ${x.from.name}, which the ${dmFrom.source} shows as over-used (${dmFrom.utilization}%)`);
    reasons.push(`${x.to.name} is ${dmTo.flag === "under" ? "under-used" : "at"} ${dmTo.utilization}% ${dmTo.source === "forecast" ? "predicted" : "recent"} utilisation`);
    return { id: `S${i + 1}`, kind: x.ok ? "move" : "place", bookingId: b.id, status: b.status, confirmed: b.status === "Approved",
      username: b.username, userName: b.userName, purpose: b.purpose, attendees: b.attendees, start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString(),
      from: x.from ? { id: x.from.id, name: x.from.name, building: x.from.building, capacity: x.from.capacity, status: x.from.status } : { id: null, name: b.facilityName, building: null, capacity: null, status: "Deleted" },
      to: { id: x.to.id, name: x.to.name, building: x.to.building, capacity: x.to.capacity },
      fitBefore: pct(x.cur.fit), fitAfter: pct(x.best.fit), scoreBefore: round(x.cur.score, 1), scoreAfter: round(x.best.score, 1), gain: gainPp, reasons,
      warning: b.status === "Approved" ? "Confirmed booking: it is NOT changed automatically. Accept it explicitly to move it." : null };
  }).sort((a, b) => (a.kind === "place" ? 0 : 1) - (b.kind === "place" ? 0 : 1) || b.gain - a.gain || a.start.localeCompare(b.start) || a.bookingId.localeCompare(b.bookingId));

  return { suggestions, before, after, candidates: candidates.length, checks: validate({ rooms, bookings, suggestions }), method: { weights: W, minGain: MIN_GAIN, restarts: RESTARTS, seed: seed || 1 } };
}

/* Independent check of a plan: after applying the suggestions, no two Pending/Approved bookings overlap in the same room
   and every moved booking fits its room. */
function validate({ rooms, bookings, suggestions }) {
  const byId = new Map(rooms.map(r => [r.id, r]));
  const target = Object.fromEntries(suggestions.map(s => [s.bookingId, s.to.id]));
  const perRoom = {};
  for (const b of bookings) {
    const room = target[b.id] || b.facilityId;
    if (room) (perRoom[room] = perRoom[room] || []).push(b);
  }
  const overlapsFound = [], overCapacity = [];
  for (const [roomId, list] of Object.entries(perRoom)) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) if (list[i].start < list[i - 1].end) overlapsFound.push({ room: roomId, a: list[i - 1].id, b: list[i].id });
  }
  for (const s of suggestions) {
    const b = bookings.find(x => x.id === s.bookingId), room = byId.get(s.to.id);
    if (!b || !room || room.status !== "Active" || room.capacity < b.attendees) overCapacity.push({ booking: s.bookingId, room: s.to.id });
  }
  return { ok: !overlapsFound.length && !overCapacity.length, overlaps: overlapsFound, overCapacity };
}

module.exports = { optimize, validate, MIN_GAIN, W };
