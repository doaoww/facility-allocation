/* US12: a small calendar renderer (day / week / month) with no external library, so it matches the app's styling and
   works offline. Events are plain objects { id, start, end (ISO), title, status ('Pending' | 'Approved'), own (bool) }.
   The page code owns the state (view, anchor date), fetches the events for Cal.range() and calls Cal.render(). */
"use strict";
const Cal = (() => {
  const HOUR_FROM = 7, HOUR_TO = 21, PX_PER_HOUR = 44, MIN_H = 20, Cal_FROM = HOUR_FROM, Cal_TO = HOUR_TO;
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = n => String(n).padStart(2, "0");
  const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const startOfWeek = d => { const x = startOfDay(d); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; }; // Monday
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmtLong = d => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const fmtShort = d => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });

  /* [start, end) of the dates a view shows: used for fetching events, so a month grid loads its 6 weeks only */
  function range(view, date) {
    if (view === "day") { const s = startOfDay(date); return { start: s, end: addDays(s, 1) }; }
    if (view === "week") { const s = startOfWeek(date); return { start: s, end: addDays(s, 7) }; }
    const s = startOfWeek(new Date(date.getFullYear(), date.getMonth(), 1));
    return { start: s, end: addDays(s, 42) };
  }
  function title(view, date) {
    if (view === "day") return fmtLong(date);
    if (view === "week") { const { start, end } = range("week", date); return `${fmtShort(start)} – ${fmtShort(addDays(end, -1))} ${end.getFullYear()}`; }
    return date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  }
  function step(view, date, dir) {
    if (view === "month") return new Date(date.getFullYear(), date.getMonth() + dir, 1);
    return addDays(date, dir * (view === "week" ? 7 : 1));
  }

  /* Side-by-side lanes for events that overlap within one day. Returns [{ ev, s, e, lane, lanes }]. */
  function lanes(segs) {
    segs.sort((a, b) => a.s - b.s || b.e - a.e);
    const out = [];
    let cluster = [], clusterEnd = -Infinity;
    const flush = () => {
      const ends = [];
      for (const x of cluster) {
        let lane = ends.findIndex(e => e <= x.s);
        if (lane < 0) { lane = ends.length; ends.push(0); }
        ends[lane] = x.e; x.lane = lane;
      }
      for (const x of cluster) { x.lanes = ends.length; out.push(x); }
      cluster = [];
    };
    for (const x of segs) {
      if (cluster.length && x.s >= clusterEnd) flush();
      cluster.push(x); clusterEnd = Math.max(clusterEnd, x.e);
    }
    if (cluster.length) flush();
    return out;
  }
  const evClass = ev => `ev ${ev.status === "Approved" ? "approved" : "pending"} ${ev.own ? "own" : "other"}`;
  const evLabel = ev => `${ev.title || ""}, ${ev.status === "Approved" ? "confirmed" : "pending"}${ev.own ? ", yours" : ""}`;

  /* Time grid for the day and week views.
     fit = { from, to }: the grid takes the height of its container instead of a fixed 44px per hour; hour lines, labels
     and events are then placed in % of the shown hours, so they scale with the container and never need a scrollbar. */
  function grid(days, events, now, fit) {
    const HOUR_FROM = fit ? fit.from : Cal_FROM, HOUR_TO = fit ? fit.to : Cal_TO;
    const H = HOUR_TO - HOUR_FROM, height = H * PX_PER_HOUR, at = h => fit ? `${(h / H * 100).toFixed(3)}%` : `${h * PX_PER_HOUR}px`;
    const we = d => fit && [0, 6].includes(d.getDay()) ? " we" : "";
    const head = days.map(d => `<div class="cal-dh${sameDay(d, now) ? " today" : ""}${we(d)}"><span class="dow">${DAYS[(d.getDay() + 6) % 7]}</span><span class="dom">${d.getDate()}</span></div>`).join("");
    const gutter = Array.from({ length: H }, (_, i) => `<div class="cal-h" style="top:${at(i)}">${pad(HOUR_FROM + i)}:00</div>`).join("");
    const cols = days.map(d => {
      const d0 = startOfDay(d).getTime(), d1 = addDays(d, 1).getTime();
      const segs = [];
      for (const ev of events) {
        const s = Math.max(new Date(ev.start).getTime(), d0), e = Math.min(new Date(ev.end).getTime(), d1);
        if (e > s) segs.push({ ev, s, e });
      }
      const items = lanes(segs).map(x => {
        const top = Math.max(0, (x.s - d0) / 36e5 - HOUR_FROM), bottom = Math.min(H, (x.e - d0) / 36e5 - HOUR_FROM);
        if (bottom <= 0 || top >= H) return "";
        const w = 100 / x.lanes, size = fit ? `top:${at(top)};height:${at(bottom - top)}` : `top:${top * PX_PER_HOUR}px;height:${Math.max(MIN_H, (bottom - top) * PX_PER_HOUR)}px`;
        return `<button type="button" class="${evClass(x.ev)}" data-ev="${esc(x.ev.id)}" style="${size};left:${x.lane * w}%;width:${w}%" aria-label="${esc(evLabel(x.ev))}, ${hm(new Date(x.s))} to ${hm(new Date(x.e))}" title="${esc(x.ev.title)} · ${hm(new Date(x.s))}–${hm(new Date(x.e))}">
          <span class="t">${hm(new Date(x.s))}–${hm(new Date(x.e))}</span><span class="n">${esc(x.ev.title)}</span>${x.ev.facilityName && x.ev.showRoom ? `<span class="r">${esc(x.ev.facilityName)}</span>` : ""}</button>`;
      }).join("");
      const nowLine = sameDay(d, now) ? (() => { const m = (now.getTime() - d0) / 36e5 - HOUR_FROM; return m >= 0 && m <= H ? `<div class="cal-now" style="top:${at(m)}"></div>` : ""; })() : "";
      return `<div class="cal-col${sameDay(d, now) ? " today" : ""}${we(d)}" data-day="${key(d)}"${fit ? "" : ` style="height:${height}px"`}>${items}${nowLine}</div>`;
    }).join("");
    return `<div class="cal-grid${fit ? " fit" : ""}" style="--cols:${days.length};--hours:${H}"><div class="cal-head"><div class="cal-gutter"></div>${head}</div>
      <div class="cal-body"><div class="cal-gutter"${fit ? "" : ` style="height:${height}px"`}>${gutter}</div>${cols}</div></div>`;
  }

  /* Month grid: 6 weeks, up to 3 events per day as chips, the rest behind "+N more" (opens the day view). */
  function month(date, events, now, fit) {
    const MAX = fit ? 2 : 3; // in fit mode the six week rows share the container height, so a day shows two events
    const { start } = range("month", date), m = date.getMonth();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(start, i), d0 = d.getTime(), d1 = addDays(d, 1).getTime();
      const list = events.filter(ev => new Date(ev.start).getTime() < d1 && new Date(ev.end).getTime() > d0).sort((a, b) => new Date(a.start) - new Date(b.start));
      const shown = list.slice(0, MAX);
      cells.push(`<div class="cal-cell${d.getMonth() !== m ? " off" : ""}${sameDay(d, now) ? " today" : ""}" data-day="${key(d)}">
        <button type="button" class="dn" data-open="${key(d)}" aria-label="Open ${esc(fmtLong(d))}">${d.getDate()}</button>
        ${shown.map(ev => `<button type="button" class="${evClass(ev)} chip" data-ev="${esc(ev.id)}" aria-label="${esc(evLabel(ev))}, ${hm(new Date(ev.start))}" title="${esc(ev.title)} · ${hm(new Date(ev.start))}–${hm(new Date(ev.end))}"><span class="t">${hm(new Date(Math.max(new Date(ev.start).getTime(), d0)))}</span> <span class="n">${esc(ev.title)}</span></button>`).join("")}
        ${list.length > MAX ? `<button type="button" class="more" data-open="${key(d)}">+${list.length - MAX} more</button>` : ""}</div>`);
    }
    return `<div class="cal-month${fit ? " fit" : ""}"><div class="cal-mh">${DAYS.map(d => `<div>${d}</div>`).join("")}</div><div class="cal-cells">${cells.join("")}</div></div>`;
  }

  /* Draws the view into el. onEvent(ev) on click; onDay(date) when a day is opened from the month view. */
  function render(el, { view, date, events, onEvent, onDay, now, fit, days }) {
    now = now || new Date();
    if (view === "month") el.innerHTML = month(date, events, now, fit);
    else { const { start } = range(view, date); el.innerHTML = grid(days || (view === "day" ? [start] : Array.from({ length: 7 }, (_, i) => addDays(start, i))), events, now, fit); }
    const byId = new Map(events.map(e => [e.id, e]));
    el.querySelectorAll("[data-ev]").forEach(b => b.onclick = () => onEvent && onEvent(byId.get(b.dataset.ev)));
    el.querySelectorAll("[data-open]").forEach(b => b.onclick = () => { const [y, mo, d] = b.dataset.open.split("-").map(Number); onDay && onDay(new Date(y, mo - 1, d)); });
    if (view !== "month" && !fit) { // scroll the grid to the opening hours
      const body = el.querySelector(".cal-body");
      if (body && body.scrollTo) body.scrollTo(0, Math.max(0, (8 - HOUR_FROM) * PX_PER_HOUR - 8));
    }
  }
  return { range, title, step, render, HOUR_FROM, HOUR_TO };
})();
