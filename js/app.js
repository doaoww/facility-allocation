/* Front end for User Stories 1–20. All data comes from the REST API (js/api.js → server/). */
"use strict";
const $ = id => document.getElementById(id);

/* Light / dark switch. index.html sets data-theme before first paint; an explicit choice is remembered,
   otherwise the theme follows the operating system. */
const THEME_KEY = "cfa-theme";
const sysDark = window.matchMedia("(prefers-color-scheme: dark)");
const isDark = () => document.documentElement.dataset.theme === "dark";
const themeLabel = () => `Switch to ${isDark() ? "light" : "dark"} mode`;
const themeBtn = () => `<button type="button" class="theme-btn" data-theme-toggle aria-label="${themeLabel()}" title="${themeLabel()}"><svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></button>`;
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelectorAll("[data-theme-toggle]").forEach(b => { b.setAttribute("aria-label", themeLabel()); b.title = themeLabel(); });
}
document.addEventListener("click", e => {
  if (!e.target.closest("[data-theme-toggle]")) return;
  const t = isDark() ? "light" : "dark";
  try { localStorage.setItem(THEME_KEY, t); } catch (x) {}
  setTheme(t);
});
sysDark.addEventListener("change", e => { let saved = null; try { saved = localStorage.getItem(THEME_KEY); } catch (x) {} if (!saved) setTheme(e.matches ? "dark" : "light"); });
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const opts = (list, v, first) => (first != null ? `<option value="">${esc(first)}</option>` : "") + list.map(x => {
  const [val, label] = Array.isArray(x) ? x : [x, x];
  return `<option value="${esc(val)}"${String(val) === String(v) ? " selected" : ""}>${esc(label)}</option>`;
}).join("");
/* Multi-select chips. Items are plain strings or catalogue items { id, name } (US14: the value is the equipment id). */
const chips = (prefix, all, sel) => { const on = (sel || []).map(String); return all.map((e, i) => {
  const [val, label] = e && typeof e === "object" ? [e.id, e.name] : [e, e];
  return `<label class="chip"><input type="checkbox" id="${prefix}${i}" value="${esc(val)}"${on.includes(String(val)) ? " checked" : ""}><span>${esc(label)}</span></label>`;
}).join("") || '<span class="muted small">The equipment catalogue is empty.</span>'; };
/* asList: a real list named "Equipment" for screen readers (US20); the plain form is for use inside buttons. */
const eqTags = (list, asList) => !list.length ? '<span class="muted small">No equipment listed</span>'
  : asList ? `<ul class="tags" aria-label="Equipment">${list.map(e => `<li class="tag">${esc(e)}</li>`).join("")}</ul>`
  : `<div class="tags">${list.map(e => `<span class="tag">${esc(e)}</span>`).join("")}</div>`;
const readChips = box => [...box.querySelectorAll("input:checked")].map(i => i.value);
const pad = n => String(n).padStart(2, "0");
const dateVal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeVal = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toIso = (date, t) => date && t ? new Date(`${date}T${t}`).toISOString() : "";
const fmtDay = d => new Date(d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const fmtTime = d => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const fmtRange = (s, e) => `${fmtDay(s)}, ${fmtTime(s)}–${fmtTime(e)}`;
const fmtTs = t => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtMinutes = m => m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} h ${m % 60} min`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;
function nextSlot() { const d = new Date(); d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1); return { date: dateVal(d), from: "10:00", to: "11:00" }; }

const STAFF = ["Admin", "Facility Manager"], APP_NAME = "Campus Facility Allocation";
const ROUTES = {
  dashboard: { label: "Dashboard" },
  search: { label: "Find a room" },
  recommend: { label: "Recommendations" },
  book: { label: "Book a room" },
  requests: { label: "My requests" },
  mycal: { label: "My calendar" },
  roomcal: { label: "Room calendar" },
  approvals: { label: "Approvals", roles: STAFF },
  facilities: { label: "Facility management", roles: STAFF },
  occupancy: { label: "Occupancy", roles: STAFF },
  forecast: { label: "Forecast", roles: STAFF },
  optimize: { label: "Optimization", roles: STAFF },
  analytics: { label: "Analytics", roles: STAFF },
  timetable: { label: "Timetable", roles: STAFF },
  admin: { label: "Users & roles", roles: ["Admin"] },
  notifications: { label: "Notifications", hidden: true } // opened from the bell, not a tab
};
let meta = null, me = null, route = "dashboard", loginMsg = null, flash = null, options = null;
let authMode = "login", loginPrefill = ""; // login page: "login" | "register", and the username to show after registering
let searchState = { q: "", type: "", building: "", floor: "", capMin: "", capMax: "", equipment: [], date: "", from: "", to: "" };
let recState = null, bookPrefill = null;
let searchOpen = false; // Find a room on small screens: is the filter panel expanded?

/* Small screens: the menu is a panel under the top bar, opened with the menu button. */
function setMenu(open) {
  const app = $("app"), btn = $("menuBtn"), nav = $("mainNav"); if (!btn || !nav) return;
  app.classList.toggle("nav-open", open); document.body.classList.toggle("nav-lock", open);
  btn.setAttribute("aria-expanded", String(open));
  if (open) nav.style.setProperty("--nav-top", Math.round(app.querySelector(".bar").getBoundingClientRect().bottom) + "px");
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && $("app").classList.contains("nav-open")) { setMenu(false); $("menuBtn").focus(); } });
/* US20: after a page change the keyboard focus moves to the new page (so Tab continues from its top, not from the menu)
   and the page name is announced to screen readers. */
function announce(text) { const a = $("announce"); if (!a) return; a.textContent = ""; setTimeout(() => { a.textContent = text; }, 50); }
function go(r) {
  setMenu(false); pagerAt.clear(); optFlush(); route = r; try { history.replaceState(null, "", location.pathname + "#" + r); } catch (e) {}
  window.scrollTo(0, 0);
  return render().then(() => { const p = $("page"); if (!p || !me) return; p.focus({ preventScroll: true }); announce(`${pageName(route)} page`); });
}
const pageName = k => k === "requests" && me && STAFF.includes(me.role) ? "Requests" : ROUTES[k].label;
/* the skip link (index.html): moves the focus to the main content without touching the URL fragment, which is the route */
document.addEventListener("click", e => { if (!e.target.closest(".skip")) return; e.preventDefault(); const p = $("page"); if (p) { p.focus({ preventScroll: true }); p.scrollIntoView({ block: "start" }); } });
function toLogin(msg) { setMenu(false); $("app").classList.remove("shell"); me = null; closeAssistant(); $("ai-widget").hidden = true; $("ai-body").innerHTML = ""; closeDlg(); loginMsg = msg || null; render(); }
/* Every API call from a page goes through here: session expiry → login page; other errors → onError (or rethrow). */
async function call(fn, onError) {
  try { return await fn(); }
  catch (e) {
    if (e.code === "EXPIRED") { toLogin({ kind: "note", text: "Session expired, please log in again" }); return undefined; }
    if (e.code === "UNAUTH") { toLogin(); return undefined; }
    if (onError) { onError(e); return undefined; }
    throw e;
  }
}
const showErr = (el, e) => { el.hidden = false; el.textContent = typeof e === "string" ? e : (e && e.message) || "Something went wrong."; };

async function render() {
  const app = $("app");
  let metaErr = null;
  if (!meta) meta = await Api.meta().catch(e => { metaErr = e; return null; });
  if (!meta) {
    const detail = metaErr && metaErr.code !== "NETWORK" ? metaErr.message : "Running locally? Start it with npm run dev and reload this page.";
    app.innerHTML = `<div class="empty"><h1>Cannot reach the server</h1><p class="muted">${esc(detail)}</p><div><button type="button" class="primary" id="retry">Try again</button></div></div>`;
    $("retry").onclick = () => render();
    return;
  }
  if (!Api.hasToken()) { $("ai-widget").hidden = true; document.title = `Log in · ${APP_NAME}`; renderLogin(app); return; }
  me = await call(() => Api.me());
  if (!me) return;
  $("ai-widget").hidden = false;
  if (!ROUTES[route]) route = "dashboard";
  const def = ROUTES[route], staff = STAFF.includes(me.role);
  document.title = `${pageName(route)} · ${APP_NAME}`;
  const nav = Object.keys(ROUTES).filter(k => !ROUTES[k].hidden && (!ROUTES[k].roles || ROUTES[k].roles.includes(me.role)));
  const label = k => k === "requests" && staff ? "Requests" : ROUTES[k].label;
  const oldNav = app.querySelector("nav.tabs"), navScroll = oldNav ? oldNav.scrollTop : 0;
  app.classList.add("shell");
  app.innerHTML = `<header class="bar"><div class="bar-l"><button type="button" class="menu-btn" id="menuBtn" aria-label="Menu" aria-controls="mainNav" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
      <div class="brand"><i><b></b><b></b><b></b><b></b></i><span>Campus Facility Allocation</span></div></div>
      <div class="me"><span class="who"><b>${esc(me.name)}</b> <span class="pill role">${esc(me.role)}</span></span>${bellBtn(me.unread)}${themeBtn()}<button id="logout" type="button">Logout</button></div></header>
    <nav class="tabs" id="mainNav" aria-label="Main">${nav.map(k => `<a href="#${k}" data-go="${k}"${k === route ? ' aria-current="page"' : ""}>${label(k)}</a>`).join("")}</nav>
    <main id="page" class="stack" tabindex="-1"></main>
    ${meta.demo ? `<details class="demo" id="demoTools"><summary>Demo tools</summary><div class="demo-btns">
      <button class="sm" id="dIdle" type="button">Simulate ${meta.sessionMinutes} min of inactivity</button>
      <button class="sm" id="dAdmin" type="button">Open the admin URL directly</button>
      <button class="sm" id="dRemind" type="button">Run the 24-hour reminder job now</button></div></details>` : ""}`;
  $("mainNav").scrollTop = navScroll;
  $("menuBtn").onclick = () => setMenu(!app.classList.contains("nav-open"));
  $("bell").onclick = toggleBell;
  $("logout").onclick = async () => { await Api.logout().catch(() => {}); toLogin({ kind: "ok", text: "You have logged out." }); };
  if (meta.demo) {
    $("dIdle").onclick = async () => { await call(() => Api.demo.idle()); flash = { kind: "note", text: "Idle time simulated. Click any tab to see the session expire." }; renderFlash(); };
    $("dAdmin").onclick = () => go("admin");
    $("dRemind").onclick = async () => {
      const r = await call(() => Api.demo.reminders(), e => { flash = { kind: "err", text: e.message }; renderFlash(); }); if (!r) return;
      flash = { kind: "note", text: `Reminder job ran: ${plural(r.due, "confirmed booking")} starting within 24 hours, ${plural(r.notified, "reminder")} sent${r.bookings.length ? " (" + r.bookings.join(", ") + ")" : ""}. Bookings already reminded are never reminded again.` };
      render();
    };
  }
  app.querySelectorAll("[data-go]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); go(a.dataset.go); }));
  const page = $("page");
  if (def.roles && !def.roles.includes(me.role)) {
    page.innerHTML = `<div class="empty"><h1>Access Denied</h1><p class="muted">The ${def.label.toLowerCase()} page is open to ${def.roles.join(" and ")} accounts only. You are signed in as ${esc(me.role)}.</p><div><button type="button" class="primary" id="back">Back to dashboard</button></div></div>`;
    $("back").onclick = () => go("dashboard"); return;
  }
  await ({ dashboard: pageDashboard, search: pageSearch, recommend: pageRecommend, book: pageBook, requests: pageRequests, approvals: pageApprovals, facilities: pageFacilities, occupancy: pageOccupancy, forecast: pageForecast, optimize: pageOptimize, mycal: pageMyCalendar, roomcal: pageRoomCalendar, admin: pageAdmin, notifications: pageNotifications, analytics: pageAnalytics, timetable: pageTimetable })[route](page);
  renderFlash();
}
function renderFlash() {
  const page = $("page"); if (!page || !flash) return;
  const old = page.querySelector(":scope > .flash"); if (old) old.remove();
  page.insertAdjacentHTML("afterbegin", `<div class="${flash.kind || "ok"} flash" role="status">${esc(flash.text)}</div>`); flash = null;
}

/* Long tables and the live room board are shown a page at a time, so no page turns into thousands of pixels of scrolling.
   Rows stay in the DOM (only hidden), so their buttons keep working. The page number is remembered per table until the tab changes. */
const PAGE_ROWS = 10, PAGE_TILES = 24, pagerAt = new Map();
function paginate() {
  const page = $("page"); if (!page) return;
  page.querySelectorAll(".scroll > table:not(.heat):not(.nopage) > tbody, ul.live").forEach((box, i) => {
    const isList = box.tagName === "UL", host = isList ? box : box.closest(".scroll"), size = isList ? PAGE_TILES : PAGE_ROWS;
    const rows = [...box.children], key = route + ":" + i;
    if (box._paged === rows.length && host.nextElementSibling && host.nextElementSibling.classList.contains("pager")) return;
    box._paged = rows.length;
    let bar = host.nextElementSibling; if (!bar || !bar.classList.contains("pager")) bar = null;
    if (rows.length <= size + 2) { rows.forEach(r => r.classList.remove("pg-off")); if (bar) bar.remove(); return; }
    if (!bar) { host.insertAdjacentHTML("afterend", `<div class="pager"><span class="muted small" aria-live="polite"></span><button type="button" class="sm" data-pg="-1">Previous</button><button type="button" class="sm" data-pg="1">Next</button></div>`); bar = host.nextElementSibling; }
    const pages = Math.ceil(rows.length / size);
    const show = n => {
      n = Math.min(pages - 1, Math.max(0, n)); pagerAt.set(key, n);
      rows.forEach((r, j) => r.classList.toggle("pg-off", j < n * size || j >= (n + 1) * size));
      bar.firstElementChild.textContent = `${n * size + 1}–${Math.min(rows.length, (n + 1) * size)} of ${rows.length}`;
      bar.querySelector('[data-pg="-1"]').disabled = n === 0; bar.querySelector('[data-pg="1"]').disabled = n === pages - 1;
    };
    bar.querySelectorAll("[data-pg]").forEach(b => b.onclick = () => { show(pagerAt.get(key) + Number(b.dataset.pg)); if (host.getBoundingClientRect().top < 0) host.scrollIntoView({ block: "start" }); });
    show(pagerAt.get(key) || 0);
  });
}
new MutationObserver(paginate).observe(document.getElementById("app"), { childList: true, subtree: true });

/* ===== US1: Login page ===== */
function renderLogin(app) {
  const demo = meta.demo, reg = !!meta.registration;
  app.innerHTML = `<header class="bar"><div class="brand"><i><b></b><b></b><b></b><b></b></i>Campus Facility Allocation</div><div class="me">${themeBtn()}</div></header>
    <main id="page" class="login-main" tabindex="-1"><section class="hero"><div><span class="eyebrow">University facilities</span><h1 class="display">The right room, booked in a minute.</h1>
      <p class="lead">Search classrooms, labs and meeting rooms, get recommendations that fit your group, and send a booking request.</p></div>
      <div class="clay" aria-hidden="true"><i class="sun"></i><i class="hill h1"></i><i class="hill h2"></i><i class="bld"><b></b><b></b><b></b><b></b></i><i class="tower"></i><i class="door"></i><i class="tree"></i></div></section>
    <div class="login">
    ${authMode === "register" && reg ? `<form class="panel" id="regForm" novalidate>
      <div class="brand"><i><b></b><b></b><b></b><b></b></i>Campus Facility Allocation</div>
      <div><h2 class="h1">Create an account</h2><p class="muted small">We send a confirmation link to your e-mail address. New accounts start with the Student role.</p></div>
      <div class="field"><label for="regName">Full name</label><input type="text" id="regName" autocomplete="name" maxlength="80"></div>
      <div class="field"><label for="regEmail">E-mail</label><input type="email" id="regEmail" autocapitalize="none" spellcheck="false" autocomplete="email" maxlength="254"></div>
      <div class="field"><label for="regPass">Password</label><input type="password" id="regPass" autocomplete="new-password" maxlength="72"><span class="muted small">At least 8 characters.</span></div>
      <div class="field"><label for="regPass2">Repeat password</label><input type="password" id="regPass2" autocomplete="new-password" maxlength="72"></div>
      <div class="err" id="regErr" hidden role="alert"></div>
      <button class="primary" type="submit" id="regBtn" disabled>Create account</button>
      <p class="muted small">Already have an account? <button type="button" class="link small" id="toLogin">Log in</button></p>
    </form>` : `<form class="panel" id="loginForm" novalidate autocomplete="off">
      <div class="brand"><i><b></b><b></b><b></b><b></b></i>Campus Facility Allocation</div>
      <div><h2 class="h1">Log in</h2><p class="muted small">${reg ? "Use your university account, or the e-mail address you registered with." : "Use your university account."}</p></div>
      ${loginMsg ? `<div class="${loginMsg.kind}" role="status">${esc(loginMsg.text)}${loginMsg.resend ? ` <button type="button" class="link small" id="resend" data-email="${esc(loginMsg.resend)}">Send the e-mail again</button>` : ""}</div>` : ""}
      <div class="field"><label for="username">${reg ? "Username or e-mail" : "Username"}</label><input type="text" id="username" autocapitalize="none" spellcheck="false" autocomplete="username" value="${esc(loginPrefill)}"></div>
      <div class="field"><label for="password">Password</label><input type="password" id="password" autocomplete="current-password"></div>
      <div class="err" id="loginErr" hidden role="alert"></div>
      <button class="primary" type="submit" id="loginBtn" disabled>Login</button>
      ${reg ? `<p class="muted small">New here? <button type="button" class="link small" id="toRegister">Create an account</button></p>` : ""}
      <p class="muted small">University accounts are verified by the university SSO${reg ? ", registered accounts by Supabase Auth" : ""}. This system never stores your password.</p>
    </form>`}
    ${demo ? `<div class="stack">
      <div class="panel cream"><h2>Demo accounts</h2><p class="muted small">All use the password <span class="mono">${esc(demo.password)}</span>. Click one to fill the form.</p>
        <div class="accts">${demo.accounts.map(a => `<button type="button" data-u="${esc(a.username)}"><span class="mono">${esc(a.username)}</span><span class="muted">${esc(a.name)} · ${esc(a.role)}</span></button>`).join("")}</div></div>
      <div class="panel cream"><h2>Demo tools</h2>
        <label class="check"><input type="checkbox" id="ssoDown"${demo.ssoDown ? " checked" : ""}> Simulate SSO server outage</label>
        <p class="muted small">${meta.maxFails} wrong passwords in a row lock a username for ${meta.lockSeconds} seconds. Sessions end after ${meta.sessionMinutes} minutes without activity.</p>
        <div><button type="button" class="sm" id="reset">Reset demo data</button></div></div>
    </div>` : ""}</div></main>`;
  loginMsg = null; loginPrefill = "";
  const setMode = m => { authMode = m; render(); };
  if (demo) {
    app.querySelectorAll("[data-u]").forEach(b => b.onclick = () => {
      if (authMode === "register") { authMode = "login"; loginPrefill = b.dataset.u; render().then(() => { $("password").value = demo.password; $("loginBtn").disabled = false; $("loginBtn").focus(); }); return; }
      $("username").value = b.dataset.u; $("password").value = demo.password; $("loginBtn").disabled = false; $("loginBtn").focus();
    });
  }
  if (authMode === "register" && reg) { bindRegister(setMode); bindDemoTools(demo); return; }
  authMode = "login";
  const u = $("username"), p = $("password"), btn = $("loginBtn"), sync = () => { btn.disabled = !(u.value.trim() && p.value); };
  u.oninput = sync; p.oninput = sync; (u.value ? p : u).focus();
  if (reg) $("toRegister").onclick = () => setMode("register");
  const resend = $("resend");
  if (resend) resend.onclick = async () => {
    const email = resend.dataset.email; resend.disabled = true;
    try { await Api.resendConfirmation(email); loginMsg = { kind: "ok", text: `We sent the confirmation link to ${email} again. Check your inbox and the spam folder.` }; }
    catch (x) { loginMsg = { kind: "err", text: x.message, resend: email }; }
    loginPrefill = u.value; render();
  };
  bindDemoTools(demo);
  $("loginForm").onsubmit = async e => {
    e.preventDefault(); btn.disabled = true;
    try { route = (await Api.login(u.value, p.value)).redirect; if (sharedRoute) { route = sharedRoute; sharedRoute = null; } meta = null; options = null; render(); }
    catch (x) {
      if (x.code === "UNCONFIRMED") { loginMsg = { kind: "note", text: x.message, resend: x.extra.email }; loginPrefill = u.value; render(); return; }
      showErr($("loginErr"), x); p.value = ""; sync(); p.focus();
    }
  };
}
function bindRegister(setMode) {
  const n = $("regName"), em = $("regEmail"), p1 = $("regPass"), p2 = $("regPass2"), btn = $("regBtn"), err = $("regErr");
  const sync = () => { btn.disabled = !(n.value.trim() && em.value.trim() && p1.value && p2.value); };
  [n, em, p1, p2].forEach(i => i.oninput = sync); n.focus();
  $("toLogin").onclick = () => setMode("login");
  $("regForm").onsubmit = async e => {
    e.preventDefault(); err.hidden = true;
    if (p1.value !== p2.value) { showErr(err, "The two passwords are not the same."); p2.focus(); return; }
    btn.disabled = true;
    try {
      const r = await Api.register({ name: n.value, email: em.value, password: p1.value });
      loginMsg = r.needsConfirmation
        ? { kind: "ok", text: `Almost done. We sent a confirmation link to ${r.email}. Open it, then log in here.`, resend: r.email }
        : { kind: "ok", text: "Your account is ready. Log in with your e-mail address and password." };
      loginPrefill = r.email; setMode("login");
    } catch (x) { showErr(err, x); sync(); }
  };
}
function bindDemoTools(demo) {
  if (demo) {
    $("ssoDown").onchange = async e => { await Api.demo.sso(e.target.checked); meta.demo.ssoDown = e.target.checked; };
    $("reset").onclick = async () => { await Api.demo.reset(); meta = null; loginMsg = { kind: "ok", text: "Demo data was reset." }; render(); };
  }
}

/* ===== Dashboard ===== */
async function pageDashboard(el) {
  const d = await call(() => Api.dashboard()); if (!d) return;
  const staff = STAFF.includes(me.role), L = me.limits;
  const links = [["search", "Find a room", "Search and filter the catalogue."], ["recommend", "Get recommendations", "Tell us what you need; we rank the best free rooms."], ["book", "Book a room", "Send a booking request for a date and time."],
    ["mycal", "My calendar", "Your pending and confirmed bookings by day, week or month."], ["roomcal", "Room calendar", "A room's confirmed schedule, with your own bookings highlighted."]];
  if (staff) links.push(["approvals", "Review requests", "Approve or reject pending booking requests."], ["facilities", "Manage facilities", "Create, edit and delete rooms in the catalogue."],
    ["occupancy", "Occupancy analysis", "Utilisation per room and building, heat-map and live room status."],
    ["forecast", "Demand forecast", "Predicted utilisation per room for the coming weeks, with an 80% range."],
    ["optimize", "Optimization", "Suggested re-allocations that raise utilisation and resolve conflicts."],
    ["analytics", "Analytics dashboard", "Utilisation, pending approvals, top rooms, peak hours, forecast accuracy and user feedback for any period."],
    ["timetable", "University timetable", "Import the class timetable, read the import log and the conflict report."]);
  if (me.role === "Admin") links.push(["admin", "Users & roles", "Assign roles and read the audit and sign-in logs."]);
  const stats = [["Active facilities", d.activeFacilities], ["Under maintenance", d.underMaintenance], ["Buildings", d.buildings],
    staff ? ["Pending requests", d.pendingRequests] : ["Your active bookings", `${L.active}/${L.maxActive}`]];
  el.innerHTML = `<div><span class="eyebrow">Dashboard</span><h1>Welcome, ${esc(me.name)}</h1>
      <p class="muted">${esc(me.role)} account. Up to ${plural(L.maxActive, "active booking")} at a time, ${fmtMinutes(L.maxMinutes)} per booking.</p></div>
    <div class="grid4">${stats.map((s, i) => `<div class="card stat ${["pink", "ochre", "lavender", "peach"][i]}"><b>${s[1]}</b><span class="muted small">${s[0]}</span></div>`).join("")}</div>
    <div class="panel cream"><div class="between"><h2>Your upcoming bookings</h2><a href="#requests" data-go2="requests" class="small">All requests</a></div>
      ${d.upcoming.length ? `<ul class="list">${d.upcoming.map(b => `<li><div class="l1"><b>${esc(b.facilityName)}</b>${statusPill(b.status)}</div><div class="small">${esc(fmtRange(b.start, b.end))} · ${esc(b.purpose)}</div><div class="muted small mono">${esc(b.id)}</div></li>`).join("")}</ul>`
        : `<p class="muted">Nothing booked yet. <a href="#book" data-go2="book">Book a room</a>.</p>`}</div>
    ${d.timetableConflicts ? `<div class="note"><b>${plural(d.timetableConflicts, "timetable conflict")}</b> to review: an ad-hoc booking was cancelled because the official timetable has a class in the room. <a href="#timetable" data-go2="timetable">Open the conflict report</a></div>` : ""}
    ${d.toRate.length ? `<div class="panel"><div><h2>How was the room?</h2><p class="muted small">Rate your completed bookings (1–5 stars, comment optional). Only facility managers and admins see individual ratings.</p></div>
      <ul class="list">${d.toRate.map(b => `<li><div class="l1"><span><b>${esc(b.facilityName)}</b> · ${esc(fmtRange(b.start, b.end))} · ${esc(b.purpose)}</span><button type="button" class="sm primary" data-rate="${esc(b.id)}">Rate this booking</button></div></li>`).join("")}</ul></div>` : ""}
    <div class="grid3">${links.map((l, i) => `<a class="qlink ${["teal", "lavender", "peach", "ochre", "pink"][i % 5]}" href="#${l[0]}" data-go2="${l[0]}"><b>${l[1]}</b><span class="muted small">${l[2]}</span></a>`).join("")}</div>`;
  el.querySelectorAll("[data-go2]").forEach(a => a.onclick = e => { e.preventDefault(); go(a.dataset.go2); });
  el.querySelectorAll("[data-rate]").forEach(btn => btn.onclick = () => rateDlg(d.toRate.find(b => b.id === btn.dataset.rate)));
}
/* ===== US13: notifications (bell with unread count, dropdown, full page with preferences) ===== */
const bellBtn = n => `<span class="bell-wrap"><button type="button" class="bell-btn" id="bell" aria-haspopup="true" aria-expanded="false" aria-label="Notifications${n ? `, ${n} unread` : ""}" title="Notifications"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>${n ? `<span class="badge">${n > 99 ? "99+" : n}</span>` : ""}</button><div class="notif-pop panel" id="notifPop" hidden></div></span>`;
/* One notification: what happened, then the booking it is about (ID, room, date/time, purpose, status). Times are shown in the browser's time zone. */
function notifItem(n) {
  const d = n.data || {};
  return `<li class="notif${n.read ? "" : " unread"}">
    <div class="l1"><b>${n.read ? "" : '<i class="dot" aria-hidden="true"></i><span class="sr-only">Unread: </span>'}${esc(n.title)}</b><span class="muted small">${esc(fmtTs(n.createdAt))}</span></div>
    <div class="small">${esc(String(n.message).split("\n")[0])}</div>
    <div class="small"><b>${esc(d.room)}</b> · ${d.start ? esc(fmtRange(d.start, d.end)) : ""}</div>
    <div class="small muted">${esc(d.purpose)} · <span class="mono">${esc(d.bookingId)}</span></div>
    ${d.note ? `<div class="small">${d.status === "Rejected" ? "Reason" : "Note"}: ${esc(d.note)}</div>` : ""}
    <div class="l1"><span>${statusPill(d.status)}${n.email === "sent" ? ' <span class="muted small">also e-mailed</span>' : n.email === "logged" ? ' <span class="muted small">e-mail logged only (no mail server configured)</span>' : n.email === "failed" ? ' <span class="muted small">e-mail could not be sent</span>' : ""}</span>${n.read ? "" : `<button type="button" class="link small" data-read="${n.id}">Mark as read</button>`}</div></li>`;
}
function setUnread(n) {
  if (me) me.unread = n;
  const b = $("bell"); if (!b) return;
  const old = b.querySelector(".badge"); if (old) old.remove();
  if (n) b.insertAdjacentHTML("beforeend", `<span class="badge">${n > 99 ? "99+" : n}</span>`);
  b.setAttribute("aria-label", `Notifications${n ? `, ${n} unread` : ""}`);
}
function closeBell() { const p = $("notifPop"); if (p && !p.hidden) { p.hidden = true; $("bell").setAttribute("aria-expanded", "false"); } }
async function toggleBell() {
  const pop = $("notifPop");
  if (!pop.hidden) { closeBell(); return; }
  const r = await call(() => Api.notifications({ limit: 8 }), () => {}); if (!r || !$("notifPop")) return;
  drawBell(r); $("notifPop").hidden = false; $("bell").setAttribute("aria-expanded", "true");
}
function drawBell(r) {
  const pop = $("notifPop");
  setUnread(r.unread);
  pop.innerHTML = `<div class="between"><h3>Notifications</h3>${r.unread ? '<button type="button" class="link small" id="n-all">Mark all as read</button>' : '<span class="muted small">All read</span>'}</div>
    ${r.items.length ? `<ul class="list">${r.items.map(notifItem).join("")}</ul>` : '<p class="muted small">No notifications yet. Booking updates and reminders will appear here.</p>'}
    <div><button type="button" class="sm" id="n-more">All notifications and preferences</button></div>`;
  const again = async () => { const x = await call(() => Api.notifications({ limit: 8 }), () => {}); if (x && $("notifPop")) drawBell(x); };
  pop.querySelectorAll("[data-read]").forEach(b => b.onclick = async () => { if (await call(() => Api.readNotification(b.dataset.read), () => {})) again(); });
  if ($("n-all")) $("n-all").onclick = async () => { if (await call(() => Api.readAllNotifications(), () => {})) again(); };
  $("n-more").onclick = () => { closeBell(); go("notifications"); };
}
document.addEventListener("click", e => { if (!e.target.closest(".bell-wrap")) closeBell(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeBell(); });
async function pageNotifications(el) {
  const r = await call(() => Api.notifications({ limit: 100 })); if (!r) return;
  const p = await call(() => Api.notificationPrefs()); if (!p) return;
  setUnread(r.unread);
  el.innerHTML = `<div class="between"><div><span class="eyebrow">User story 13</span><h1>Notifications</h1>
      <p class="muted">Updates about your bookings: submitted, approved, rejected, modified, cancelled, and a reminder 24 hours before a confirmed booking.</p></div>
      ${r.unread ? `<button type="button" class="primary" id="np-all">Mark all as read (${r.unread})</button>` : ""}</div>
    <div class="panel cream" id="np-prefs"><h2>Preferences</h2>
      <p class="muted small">Choose how you are told. The two channels are independent.</p>
      <label class="check"><input type="checkbox" data-pref="email"${p.email ? " checked" : ""}> E-mail to ${esc(p.address)}</label>
      <label class="check"><input type="checkbox" data-pref="inApp"${p.inApp ? " checked" : ""}> In-app notifications (the bell at the top of the page)</label>
      <label class="check"><input type="checkbox" data-pref="reminders"${p.reminders ? " checked" : ""}> Reminder 24 hours before a confirmed booking</label>
      <div class="ok small" id="np-saved" role="status" hidden></div><div class="err" id="np-err" hidden role="alert"></div></div>
    <div class="panel"><div class="between"><h2>${r.unread ? plural(r.unread, "unread notification") : "Your notifications"}</h2><span class="muted small">${r.items.length} shown, newest first</span></div>
      ${r.items.length ? `<ul class="list">${r.items.map(notifItem).join("")}</ul>` : '<p class="muted">No notifications yet. Booking updates and reminders will appear here.</p>'}</div>`;
  el.querySelectorAll("[data-pref]").forEach(c => c.onchange = async () => {
    $("np-err").hidden = true; $("np-saved").hidden = true;
    const saved = await call(() => Api.setNotificationPrefs({ [c.dataset.pref]: c.checked }), x => { showErr($("np-err"), x); c.checked = !c.checked; });
    if (!saved) return;
    $("np-saved").hidden = false;
    $("np-saved").textContent = `Saved. E-mail ${saved.email ? "on" : "off"} · in-app ${saved.inApp ? "on" : "off"} · reminders ${saved.reminders ? "on" : "off"}.${!saved.email && !saved.inApp ? " With both channels off you will not be notified at all." : ""}`;
  });
  el.querySelectorAll("[data-read]").forEach(b => b.onclick = async () => { if (await call(() => Api.readNotification(b.dataset.read), () => {})) render(); });
  if ($("np-all")) $("np-all").onclick = async () => { if (await call(() => Api.readAllNotifications(), () => {})) { flash = { text: "All notifications marked as read." }; render(); } };
}
const statusPill = s => `<span class="pill ${({ Pending: "pending", Approved: "approved", Rejected: "fail", Cancelled: "" })[s] || ""}">${esc(s)}</span>`;
/* Filter options are read from the server every time a page opens, so equipment added a moment ago is already there (US14). */
async function getOptions() { options = await call(() => Api.searchOptions()); return options; }

/* ===== US4: Search & browse ===== */
function availability(f, windowed) {
  if (f.status === "Under Maintenance") return `<span class="avail maint">Under maintenance</span>`;
  if (windowed) return `<span class="avail free">Free for your selected time</span>`;
  if (f.busyUntil) return `<span class="avail busy">In use until ${esc(fmtTime(f.busyUntil))}</span>`;
  return `<span class="avail free">Available now</span>`;
}
/* Rooms grouped by block (building), in block order: the first step of choosing a room. */
function groupByBlock(rooms) {
  const m = new Map();
  for (const f of rooms) { if (!m.has(f.building)) m.set(f.building, []); m.get(f.building).push(f); }
  return [...m.keys()].sort((a, b) => a.localeCompare(b)).map(name => {
    const list = m.get(name), floors = [...new Set(list.map(f => f.floor))].sort((a, b) => a - b), types = {};
    for (const f of list) types[f.type] = (types[f.type] || 0) + 1;
    return { name, rooms: list, maxSeats: Math.max(...list.map(f => f.capacity)),
      floors: floors.length === 1 ? `Floor ${floors[0]}` : `Floors ${floors[0]}–${floors[floors.length - 1]}`,
      free: list.filter(f => f.status !== "Under Maintenance" && !f.busyUntil).length,
      types: Object.entries(types).map(([t, n]) => `${n} × ${t}`) };
  });
}
function closeAssistant(focus) {
  $("ai-popup").hidden = true;
  $("ai-toggle").setAttribute("aria-expanded", "false");
  if (focus) $("ai-toggle").focus();
}
$("ai-close").onclick = () => closeAssistant(true);
$("ai-toggle").onclick = async () => {
  if (!$("ai-popup").hidden) { closeAssistant(true); return; }
  $("ai-popup").hidden = false;
  $("ai-toggle").setAttribute("aria-expanded", "true");
  if (!$("ai-form")) await pageAssistant($("ai-body"));
  if (!$("ai-popup").hidden && $("ai-query")) $("ai-query").focus();
};
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("ai-popup").hidden) { closeAssistant(true); e.stopPropagation(); } });

async function pageAssistant(el) {
  const o = await getOptions(); if (!o) return;
  el.innerHTML = `<div class="ai-welcome"><span class="ai-welcome-icon" aria-hidden="true">⌂</span><div><strong>Hi! How can I help?</strong><p>Ask a question or tell me when, how many people and what equipment you need.</p></div></div>
    <form class="ai-form" id="ai-form"><div class="field"><label for="ai-query" class="sr-only">Ask a question or describe the room you need</label><textarea id="ai-query" rows="3" maxlength="2000" required placeholder="Ask me something, or describe the room you need"></textarea></div>
    <p class="ai-privacy">Times use your device’s time zone. Your request is sent to the AI provider.</p><div class="err" id="ai-error" hidden role="alert"></div><button class="primary ai-send" id="ai-submit" type="submit">Send <span aria-hidden="true">↗</span></button></form><div id="ai-result" class="stack ai-results" aria-live="polite"></div>`;
  $("ai-form").onsubmit = async e => {
    e.preventDefault();
    const query = $("ai-query").value.trim(), err = $("ai-error"), box = $("ai-result"), button = $("ai-submit");
    if (!query) return;
    err.hidden = true; box.innerHTML = ""; button.disabled = true;
    try {
      const parsed = await call(() => Api.assistant(query), x => showErr(err, x));
      if (!parsed) return;
      if (parsed.intent === "general") { box.innerHTML = `<div class="panel"><p>${esc(parsed.answer)}</p></div>`; return; }
      if (parsed.clarification) { box.innerHTML = `<div class="panel"><h2>More details needed</h2><p>${esc(parsed.clarification)}</p><p class="muted small">Add the missing details to your request above and search again.</p></div>`; return; }
      const start = toIso(parsed.date, parsed.from), end = toIso(parsed.date, parsed.to);
      if (!start || !end || new Date(start) <= new Date()) { showErr(err, "Please request a future date and time."); return; }
      const r = await call(() => Api.search({ capMin: parsed.capacity, equipment: parsed.equipment, building: parsed.building, start, end }), x => showErr(err, x));
      if (!r) return;
      box.innerHTML = `<div class="panel"><h2>Check your request</h2><p>${esc(parsed.date)} · ${esc(parsed.from)}–${esc(parsed.to)} · ${parsed.capacity} people${parsed.building ? ` · ${esc(parsed.building)}` : ""}</p><p class="muted small">${parsed.equipment.length ? `Equipment: ${esc(parsed.equipment.map(id => (o.equipment.find(x => String(x.id) === String(id)) || {}).name || id).join(", "))}` : "No equipment requested"}${parsed.purpose ? ` · ${esc(parsed.purpose)}` : ""}</p></div>` + (r.results.length ? `<h2>${plural(r.results.length, "room")} available</h2><div class="find-grid">${r.results.map(f => `<div class="panel stack"><div><b>${esc(f.name)}</b><p class="muted small">${esc(f.building)} · ${f.capacity} seats</p></div>${eqTags(f.equipment)}<div><button type="button" data-ai-book="${esc(f.id)}">Choose room</button></div></div>`).join("")}</div>` : `<div class="panel"><h2>No rooms match</h2><p>Try another time or change your requirements.</p><button type="button" id="ai-filters">Open search filters</button></div>`);
      box.querySelectorAll("[data-ai-book]").forEach(b => b.onclick = () => { bookPrefill = { facilityId: b.dataset.aiBook, date: parsed.date, from: parsed.from, to: parsed.to, attendees: parsed.capacity, purpose: parsed.purpose }; closeAssistant(); go("book"); });
      if ($("ai-filters")) $("ai-filters").onclick = () => { searchState = { q: "", type: "", building: parsed.building, floor: "", capMin: parsed.capacity, capMax: "", equipment: parsed.equipment, date: parsed.date, from: parsed.from, to: parsed.to }; closeAssistant(); go("search"); };
    } catch (x) { showErr(err, "Could not process the request. Please check the date and try again."); }
    finally { if (button.isConnected) button.disabled = false; }
  };
}

async function pageSearch(el) {
  const o = await getOptions(); if (!o) return;
  const s = searchState;
  /* The demo tools section lives at the bottom of the filter column on this page; take it out before the page is redrawn. */
  const demoBox = $("demoTools"); if (demoBox && el.contains(demoBox)) el.after(demoBox);
  /* Layout: DOM order is title → filters → results; CSS grid puts the filters in a sticky column on the left (about 40 %).
     On small screens the filters are a collapsible panel above the results (see .find in styles.css). */
  el.innerHTML = `<div class="find">
    <div class="find-head"><h1>Find a room</h1></div>
    <aside class="find-side${searchOpen ? " open" : ""}" id="s-side" aria-label="Filters">
      <button type="button" class="filt-toggle" id="s-toggle" aria-expanded="${searchOpen}" aria-controls="sForm">Filters <span class="pill" id="s-count" hidden></span></button>
      <form class="panel" id="sForm" novalidate role="search" aria-label="Facility search">
        <h2 class="filt-title">Filters</h2>
        <div class="field"><label for="s-q">Search</label><input type="search" id="s-q" value="${esc(s.q)}" placeholder="Name, building or equipment"></div>
        <div class="row2">
          <div class="field"><label for="s-type">Type</label><select id="s-type">${opts(meta.types, s.type, "Any type")}</select></div>
          <div class="field"><label for="s-building">Building</label><select id="s-building">${opts(o.buildings, s.building, "Any building")}</select></div>
        </div>
        <div class="row2 filt-fs">
          <div class="field"><label for="s-floor">Floor</label><select id="s-floor">${opts(o.floors.map(String), s.floor, "Any floor")}</select></div>
          <div class="field"><span class="lbl" id="s-cap-l">Seats</span><div class="row2"><input type="number" id="s-min" min="1" value="${esc(s.capMin)}" placeholder="Min" aria-label="Minimum seats"><input type="number" id="s-max" min="1" value="${esc(s.capMax)}" placeholder="Max" aria-label="Maximum seats"></div></div>
        </div>
        <fieldset class="field"><legend class="lbl">Free during (optional)</legend><div class="filt-when">
          <input type="date" id="s-date" value="${esc(s.date)}" aria-label="Date"><input type="time" id="s-from" step="900" value="${esc(s.from)}" aria-label="From"><input type="time" id="s-to" step="900" value="${esc(s.to)}" aria-label="To"></div></fieldset>
        <fieldset class="field"><legend class="lbl">Equipment</legend><div class="chips" id="s-eq">${chips("s-eq", o.equipment, s.equipment)}</div></fieldset>
        <div class="err" id="s-err" hidden role="alert"></div>
        <div class="actions"><button class="primary" type="submit">Search</button><button type="button" id="s-clear">Clear filters</button></div>
      </form>
    </aside>
    <div class="find-main"><div class="between" id="s-sum" aria-live="polite"></div><div class="find-grid" id="s-res"></div></div></div>`;
  if (demoBox) $("s-side").append(demoBox);
  $("s-toggle").onclick = () => { searchOpen = !searchOpen; $("s-side").classList.toggle("open", searchOpen); $("s-toggle").setAttribute("aria-expanded", String(searchOpen)); };
  const read = () => Object.assign(searchState, { q: $("s-q").value, type: $("s-type").value, building: $("s-building").value, floor: $("s-floor").value,
    capMin: $("s-min").value, capMax: $("s-max").value, equipment: readChips($("s-eq")), date: $("s-date").value, from: $("s-from").value, to: $("s-to").value });
  let seq = 0;
  const show = async () => {
    const st = read(), my = ++seq; $("s-err").hidden = true;
    const windowed = !!(st.date && st.from && st.to);
    const active = [st.q.trim(), st.type, st.building, st.floor, st.capMin || st.capMax, windowed].filter(Boolean).length + st.equipment.length;
    $("s-count").hidden = !active; $("s-count").textContent = active; $("s-toggle").setAttribute("aria-label", active ? `Filters, ${active} active` : "Filters");
    const r = await call(() => Api.search({ q: st.q, type: st.type, building: st.building, floor: st.floor, capMin: st.capMin, capMax: st.capMax, equipment: st.equipment,
      start: windowed ? toIso(st.date, st.from) : "", end: windowed ? toIso(st.date, st.to) : "" }), e => showErr($("s-err"), e));
    if (!r || my !== seq) return;
    /* Blocks first: with no block chosen the matching rooms are grouped into one card per block; choosing a block lists its rooms. */
    const byBlock = !st.building && r.results.length > 0, blocks = byBlock ? groupByBlock(r.results) : [];
    $("s-sum").innerHTML = `<div><h2>${byBlock ? `${plural(blocks.length, "block")} · ` : st.building ? `${esc(st.building)} · ` : ""}${plural(r.results.length, "facility", "facilities")}</h2>${byBlock ? `<p class="muted small">Choose a block to see its rooms.</p>` : st.building ? `<button type="button" class="link small" id="s-blocks">← All blocks</button>` : ""}</div><span class="muted small">${windowed ? `Free on ${esc(fmtRange(toIso(st.date, st.from), toIso(st.date, st.to)))} · ` : ""}${r.ms} ms</span>`;
    if ($("s-blocks")) $("s-blocks").onclick = () => { $("s-building").value = ""; show(); };
    $("s-res").innerHTML = byBlock ? blocks.map(b => `<button type="button" class="fcard" data-block="${esc(b.name)}" aria-label="${esc(b.name)}, ${plural(b.rooms.length, "room")}, show rooms">
        <div class="top"><div><div class="code">${esc(b.name)}</div><div class="muted small">${esc(b.floors)} · up to ${b.maxSeats} seats</div></div><span class="seats"><b>${b.rooms.length}</b> ${b.rooms.length === 1 ? "room" : "rooms"}</span></div>
        <span class="avail ${b.free ? "free" : "busy"}">${b.free} ${windowed ? "free for your selected time" : "available now"}</span>
        <div class="tags">${b.types.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div></button>`).join("")
      : r.results.length ? r.results.map(f => `<button type="button" class="fcard" data-f="${esc(f.id)}" aria-label="${esc(f.name)}, open details">
        <div class="top"><div><div class="code">${esc(f.name)}</div><div class="muted small">${esc(f.type)} · ${esc(f.building)} · floor ${f.floor}</div></div><span class="seats"><b>${f.capacity}</b> seats</span></div>
        ${availability(f, windowed)}
        ${eqTags(f.equipment)}</button>`).join("")
      : `<div class="empty" style="grid-column:1/-1"><h3>${esc(r.message)}</h3>${r.suggestions.length ? `<p class="muted small">Try one of these:</p><div class="chips">${r.suggestions.map((x, i) => `<button type="button" class="sm" data-sug="${i}">${esc(x.label)} (${plural(x.count, "room")})</button>`).join("")}</div>` : ""}</div>`;
    el.querySelectorAll("[data-block]").forEach(b => b.onclick = () => { $("s-building").value = b.dataset.block; show(); });
    el.querySelectorAll("[data-f]").forEach(b => b.onclick = () => facilityDlg(b.dataset.f, windowed ? { date: st.date, from: st.from, to: st.to } : null));
    el.querySelectorAll("[data-sug]").forEach(b => b.onclick = () => {
      const p = r.suggestions[b.dataset.sug].patch;
      if ("equipment" in p) searchState.equipment = p.equipment.map(String);
      for (const k of ["q", "type", "building"]) if (k in p) searchState[k] = p[k] || "";
      if ("floor" in p) searchState.floor = "";
      if ("capMin" in p) searchState.capMin = ""; if ("capMax" in p) searchState.capMax = "";
      if ("start" in p) Object.assign(searchState, { date: "", from: "", to: "" });
      pageSearch(el);
    });
  };
  let timer;
  $("sForm").oninput = e => { if (e.target.type === "date" || e.target.type === "time") return; clearTimeout(timer); timer = setTimeout(show, 250); };
  $("sForm").onchange = () => { clearTimeout(timer); show(); };
  $("sForm").onsubmit = e => { e.preventDefault(); clearTimeout(timer); show(); };
  $("s-clear").onclick = () => { searchState = { q: "", type: "", building: "", floor: "", capMin: "", capMax: "", equipment: [], date: "", from: "", to: "" }; pageSearch(el); };
  await show();
}
async function facilityDlg(id, slot) {
  const f = await call(() => Api.facility(id), e => { flash = { kind: "err", text: e.message }; renderFlash(); }); if (!f) return;
  openDlg(`<div><span class="eyebrow">${esc(f.id)} · ${esc(f.type)}</span><h2>${esc(f.name)}</h2></div>
    <dl class="facts"><div><dt>Building</dt><dd>${esc(f.building)}, floor ${f.floor}</dd></div><div><dt>Capacity</dt><dd>${f.capacity} seats</dd></div>
      <div><dt>Status</dt><dd>${esc(f.status)}</dd></div></dl>
    <div><h3>Equipment (${f.equipment.length})</h3><div style="margin-top:8px" id="d-eq">${eqTags(f.equipment)}</div></div>
    <div><h3>Next 14 days</h3>${f.schedule.length ? `<ul class="list small" style="margin-top:8px">${f.schedule.map(b => `<li><div class="l1"><span>${esc(fmtRange(b.start, b.end))}</span>${statusPill(b.status === "Approved" ? "Approved" : "Pending")}</div>${b.purpose ? `<div class="muted">${esc(b.purpose)}</div>` : ""}</li>`).join("")}</ul>` : `<p class="muted small">No bookings. The room is free.</p>`}</div>
    <div class="actions"><button type="button" id="d-close">Close</button><button type="button" id="d-cal">View calendar</button>${f.status === "Active" ? `<button type="button" class="primary" id="d-book">Request this room</button>` : ""}</div>`);
  $("d-close").onclick = closeDlg;
  $("d-cal").onclick = () => { closeDlg(); roomCalState.facilityId = f.id; go("roomcal"); };
  if ($("d-book")) $("d-book").onclick = () => { closeDlg(); bookPrefill = { facilityId: f.id, ...(slot || {}) }; go("book"); };
}

/* ===== US6: Recommendations ===== */
async function pageRecommend(el) {
  const o = await getOptions(); if (!o) return;
  const s = recState || (recState = { capacity: "", equipment: [], building: "", purpose: "", ...nextSlot() });
  el.innerHTML = `<div><span class="eyebrow">User story 6</span><h1>Room recommendations</h1><p class="muted">Tell us what you need. We rank the rooms that are free for the whole time by seat fit, equipment, building and your booking history.</p></div>
    <form class="panel" id="rForm" novalidate>
      <div class="grid4">
        <div class="field"><label for="r-cap">People</label><input type="number" id="r-cap" min="1" value="${esc(s.capacity)}" placeholder="e.g. 35"></div>
        <div class="field"><label for="r-date">Date</label><input type="date" id="r-date" value="${esc(s.date)}"></div>
        <div class="field"><label for="r-from">From</label><input type="time" id="r-from" step="900" value="${esc(s.from)}"></div>
        <div class="field"><label for="r-to">To</label><input type="time" id="r-to" step="900" value="${esc(s.to)}"></div>
      </div>
      <div class="row2"><div class="field"><label for="r-building">Preferred building</label><select id="r-building">${opts(o.buildings, s.building, "No preference")}</select></div>
        <div class="field"><label for="r-purpose">Purpose</label><input type="text" id="r-purpose" value="${esc(s.purpose)}" placeholder="e.g. Seminar"></div></div>
      <fieldset class="field"><legend class="lbl">Needed equipment</legend><div class="chips" id="r-eq">${chips("r-eq", o.equipment, s.equipment)}</div></fieldset>
      <div class="err" id="r-err" hidden role="alert"></div>
      <div class="actions" style="justify-content:flex-start"><button class="primary" type="submit">Recommend rooms</button></div>
    </form><p class="sr-only" role="status" id="r-status"></p><div id="r-res" class="stack"></div>`;
  const read = () => Object.assign(recState, { capacity: $("r-cap").value, date: $("r-date").value, from: $("r-from").value, to: $("r-to").value, building: $("r-building").value, purpose: $("r-purpose").value, equipment: readChips($("r-eq")) });
  const run = async () => {
    const st = read(); $("r-err").hidden = true;
    const r = await call(() => Api.recommend({ capacity: st.capacity, equipment: st.equipment, building: st.building, purpose: st.purpose, start: toIso(st.date, st.from), end: toIso(st.date, st.to) }), e => showErr($("r-err"), e));
    if (!r) return;
    const box = $("r-res");
    /* US20: a screen reader hears a one-line summary; the list itself is read in order when the user moves into it */
    $("r-status").textContent = r.results.length ? `${plural(r.results.length, "room")} recommended, best match first. The best match is ${r.results[0].name}, ${r.results[0].score} percent.` : r.message;
    if (!r.results.length) {
      box.innerHTML = `<div class="empty"><h3>${esc(r.message)}</h3>${r.suggestions.length ? `<p class="muted small">You could:</p><div class="chips">${r.suggestions.map((x, i) => `<button type="button" class="sm" data-sug="${i}">${esc(x.label)} (${plural(x.count, "room")})</button>`).join("")}</div>` : "<p class=\"muted small\">Try another day, a smaller group or fewer equipment needs.</p>"}</div>`;
      box.querySelectorAll("[data-sug]").forEach(b => b.onclick = () => {
        const p = r.suggestions[b.dataset.sug].patch;
        if (p.equipment) recState.equipment = p.equipment.map(String);
        if (p.capMin) recState.capacity = String(p.capMin);
        if (p.start) { const a = new Date(p.start), z = new Date(p.end); Object.assign(recState, { date: dateVal(a), from: timeVal(a), to: timeVal(z) }); }
        pageRecommend(el).then(() => $("rForm").requestSubmit());
      });
      return;
    }
    box.innerHTML = `<div class="between"><h2>${plural(r.results.length, "room")} free ${esc(fmtRange(toIso(st.date, st.from), toIso(st.date, st.to)))}</h2><span class="muted small">${r.ms} ms</span></div>
      <ol class="recs" aria-label="Recommended rooms, best match first">${r.results.map((f, i) => `<li class="panel rec">
        <div class="between"><div><h3 class="rec-name"><span class="rank"><span class="sr-only">Rank </span>#${i + 1}</span> <span class="code">${esc(f.name)}</span></h3><div class="muted small">${esc(f.type)} · ${esc(f.building)} · floor ${f.floor} · ${f.capacity} seats</div></div>
          <div class="score"><b><span class="sr-only">Match score </span>${f.score}%</b><span class="meter" aria-hidden="true"><span style="width:${f.score}%"></span></span></div></div>
        <ul class="reasons small" aria-label="Why this room">${f.reasons.map(x => `<li>${esc(x)}</li>`).join("")}</ul>
        ${eqTags(f.equipment, true)}
        <div><button type="button" class="${i === 0 ? "primary" : ""}" data-book="${esc(f.id)}" aria-label="Book this room: ${esc(f.name)}">Book this room</button></div></li>`).join("")}</ol>
      ${r.recommendationId ? `<form class="panel cream rate-box" id="gForm" novalidate><div><h3>Were these recommendations useful?</h3><p class="muted small">Rate this list once (1–5 stars, comment optional). It helps us improve the recommendations; only facility managers and admins see individual ratings.</p></div>
        ${rateFields("g")}<div class="actions" style="justify-content:flex-start"><button class="sm primary" type="submit">Submit rating</button></div></form>` : ""}`;
    if (r.recommendationId) bindRate("g", { recommendationId: r.recommendationId }, (fb, existed) => {
      $("gForm").outerHTML = `<div class="panel cream rate-box" role="status"><h3>Your rating of these recommendations</h3>${ratedHtml(fb, existed)}</div>`;
    });
    box.querySelectorAll("[data-book]").forEach(b => b.onclick = () => {
      bookPrefill = { facilityId: b.dataset.book, date: st.date, from: st.from, to: st.to, purpose: st.purpose, attendees: st.capacity }; go("book");
    });
  };
  $("rForm").onsubmit = e => { e.preventDefault(); run(); };
}

/* ===== US5: Booking request ===== */
async function pageBook(el) {
  const o = await getOptions(); if (!o) return;
  const all = await call(() => Api.search({})); if (!all) return;
  const rooms = all.results.filter(f => f.status === "Active");
  const p = { facilityId: "", purpose: "", attendees: "", ...nextSlot(), ...(bookPrefill || {}) }; bookPrefill = null;
  const L = me.limits;
  /* Blocks first: the room list is filled once a block is chosen. A pre-filled room selects its block. */
  const blocks = [...new Set(rooms.map(f => f.building))].sort((a, b) => a.localeCompare(b));
  const block0 = (rooms.find(f => f.id === p.facilityId) || {}).building || "";
  el.innerHTML = `<div><span class="eyebrow">User story 5</span><h1>Book a room</h1>
      <p class="muted">As ${/^[AEIOU]/.test(me.role) ? "an" : "a"} ${esc(me.role)} you can hold ${plural(L.maxActive, "active booking")} (you have ${L.active}) and book up to ${fmtMinutes(L.maxMinutes)} at a time. Requests stay <b>Pending</b> until a facility manager or admin approves or rejects them.</p></div>
    <form class="panel" id="bForm" novalidate>
      <div class="row2"><div class="field"><label for="b-block">Block</label><select id="b-block">${opts(blocks, block0, "Any block")}</select></div>
        <div class="field"><label for="b-fac">Room</label><select id="b-fac"></select></div></div>
      <div class="field" id="b-roomeq" aria-live="polite"></div>
      <div class="grid3">
        <div class="field"><label for="b-date">Date</label><input type="date" id="b-date" value="${esc(p.date)}" required></div>
        <div class="field"><label for="b-from">Start time</label><input type="time" id="b-from" step="900" value="${esc(p.from)}" required></div>
        <div class="field"><label for="b-to">End time</label><input type="time" id="b-to" step="900" value="${esc(p.to)}" required></div>
      </div>
      <div class="row2"><div class="field"><label for="b-att">Expected attendees</label><input type="number" id="b-att" min="1" value="${esc(p.attendees)}" required></div>
        <div class="field"><label for="b-purpose">Purpose</label><input type="text" id="b-purpose" maxlength="200" value="${esc(p.purpose)}" placeholder="e.g. Database lab session" required></div></div>
      <fieldset class="field" id="b-eqbox"${p.facilityId ? " hidden" : ""}><legend class="lbl">Needed equipment (used to choose the room)</legend><div class="chips" id="b-eq">${chips("b-eq", o.equipment, [])}</div></fieldset>
      <div class="err" id="b-err" hidden role="alert"></div>
      <div class="actions" style="justify-content:flex-start"><button class="primary" type="submit" id="b-submit">Submit request</button></div>
    </form><div id="b-done"></div>`;
  /* US14: show exactly the equipment registered for the chosen room; with no room chosen, the needs are picked below. */
  const roomEq = () => {
    const f = rooms.find(x => x.id === $("b-fac").value);
    $("b-eqbox").hidden = !!f;
    $("b-roomeq").hidden = !f;
    $("b-roomeq").innerHTML = f ? `<span class="lbl">Equipment in ${esc(f.name)} (${f.equipment.length})</span>${eqTags(f.equipment)}` : "";
  };
  const fillRooms = selected => {
    const block = $("b-block").value, list = rooms.filter(f => f.building === block);
    $("b-fac").innerHTML = opts(list.map(f => [f.id, `${f.name} · ${f.capacity} seats`]), selected, block ? `Recommend the best free room, ${block} preferred` : "Recommend the best free room for me");
    roomEq();
  };
  $("b-block").onchange = () => fillRooms("");
  $("b-fac").onchange = roomEq; fillRooms(p.facilityId);
  $("bForm").onsubmit = async e => {
    e.preventDefault();
    const err = $("b-err"); err.hidden = true;
    const date = $("b-date").value, from = $("b-from").value, to = $("b-to").value;
    if (date && from && to && to <= from) { showErr(err, "End time must be after the start time."); $("b-to").focus(); return; }
    $("b-submit").disabled = true;
    const b = await call(() => Api.book({ facilityId: $("b-fac").value, building: $("b-block").value, start: toIso(date, from), end: toIso(date, to), attendees: $("b-att").value, purpose: $("b-purpose").value, equipment: readChips($("b-eq")) }),
      x => { showErr(err, x.message); if (x.extra.conflicts) err.innerHTML += `<ul class="small" style="margin:6px 0 0;padding-left:18px">${x.extra.conflicts.map(c => `<li>${esc(fmtRange(c.start, c.end))} · ${esc(c.status)}</li>`).join("")}</ul>`; });
    $("b-submit").disabled = false;
    if (!b) return;
    me = await call(() => Api.me()) || me;
    $("bForm").reset(); $("bForm").hidden = true;
    $("b-done").innerHTML = `<div class="panel done" role="status" tabindex="-1" id="b-ok"><span class="eyebrow">Request submitted</span>
      <h2>Your request ID is <span class="mono">${esc(b.id)}</span></h2>
      <p>${esc(b.facilityName)}${b.recommended ? " (chosen for you as the best match)" : ""} · ${esc(fmtRange(b.start, b.end))} · ${plural(b.attendees, "attendee")}</p>
      ${(f => f ? `<div><span class="lbl">Equipment in this room</span>${eqTags(f.equipment)}</div>` : "")(rooms.find(x => x.id === b.facilityId))}
      <p>Status: ${statusPill(b.status)} A facility manager will review it.</p>
      <div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="b-again">Make another request</button><button type="button" id="b-list">View my requests</button></div></div>`;
    $("b-ok").focus();
    $("b-again").onclick = () => pageBook(el);
    $("b-list").onclick = () => go("requests");
  };
}
/* ===== US5 / US17 / US18: the requests list, with Modify, Cancel and Rate ===== */
const isStaff = () => STAFF.includes(me.role);
/* US17: what the signed-in user may do with a booking (b is a booking from the list or a calendar event). The server
   checks all of it again: ownership, the timetable protection (US16) and the time limit for confirmed bookings. */
const isOpen = b => ["Pending", "Approved", "Changes Requested"].includes(b.status) && new Date(b.start) > new Date();
const mine = b => b.own != null ? b.own : b.username === me.username;
const tooLate = b => !isStaff() && mine(b) && isOpen(b) && b.status === "Approved" && new Date(b.start) - Date.now() < me.limits.cancelMinHours * 3600e3;
const canCancel = b => isOpen(b) && !tooLate(b) && (b.protected ? isStaff() : mine(b) || isStaff());
const canModify = b => isOpen(b) && !tooLate(b) && !b.protected && (mine(b) || isStaff());
/* US18: a completed (past, confirmed) booking can be rated once by the person who made it */
const canRate = b => mine(b) && b.status === "Approved" && new Date(b.end) <= new Date() && !b.feedback;
const stars = n => `<span class="stars" role="img" aria-label="${n} of 5 stars">${"★".repeat(n)}<span class="off" aria-hidden="true">${"★".repeat(5 - n)}</span></span>`;
const ttPill = b => b.protected ? ' <span class="pill tt" title="Imported from the university timetable: users cannot cancel or change it">Timetable</span>' : "";

async function pageRequests(el, everyone) {
  const staff = isStaff();
  const list = await call(() => Api.bookings(staff && everyone)); if (!list) return;
  const actions = b => {
    const a = [];
    if (tooLate(b)) a.push(`<span class="muted small">Starts within ${me.limits.cancelMinHours} h: ask a facility manager to change or cancel it</span>`);
    if (canModify(b)) a.push(`<button class="link" type="button" data-modify="${esc(b.id)}">${b.status === "Changes Requested" ? "Edit and resubmit" : "Modify"}</button>`);
    if (canCancel(b)) a.push(`<button class="link danger-link" type="button" data-cancel="${esc(b.id)}">Cancel</button>`);
    if (b.feedback) a.push(`<span title="${esc(b.feedback.comment || "No comment")}">${stars(b.feedback.rating)}<span class="sr-only"> ${mine(b) ? "Your rating" : "Rating by the requester"}</span></span>`);
    else if (canRate(b)) a.push(`<button class="link" type="button" data-rate="${esc(b.id)}">Rate</button>`);
    return a.join("");
  };
  el.innerHTML = `<div class="between"><div><span class="eyebrow">User stories 5 · 17 · 18</span><h1>${staff && everyone ? "All requests" : "My requests"}</h1>
      <p class="muted">${staff ? "Change or cancel any booking; a reason is needed to cancel someone else's." : `Change or cancel a request until it starts${me.limits.cancelMinHours ? `; a confirmed booking until ${me.limits.cancelMinHours} hours before` : ""}. Changing the room or time of a confirmed booking sends it back for approval.`} Rate a booking once it has taken place.</p></div>
      ${staff ? `<div class="seg" role="group" aria-label="Show"><button type="button" id="q-mine" aria-pressed="${!everyone}">Mine</button><button type="button" id="q-all" aria-pressed="${!!everyone}">Everyone</button></div>` : ""}</div>
    ${list.length ? `<div class="scroll"><table><thead><tr><th>Request ID</th><th>Room</th><th>When</th>${staff && everyone ? "<th>Requested by</th>" : ""}<th style="text-align:right">People</th><th>Purpose</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${list.map(b => `<tr><td class="mono">${esc(b.id)}</td><td style="font-weight:600">${esc(b.facilityName)}</td><td>${esc(fmtRange(b.start, b.end))}</td>${staff && everyone ? `<td>${esc(b.userName)}</td>` : ""}<td class="num">${b.attendees}</td><td>${esc(b.purpose)}</td><td>${statusPill(b.status)}${ttPill(b)}${decisionInfo(b)}</td>
        <td><div class="row-actions">${actions(b)}</div></td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty"><h3>No requests yet</h3><div><button type="button" class="primary" id="q-book">Book a room</button></div></div>`}`;
  if ($("q-mine")) { $("q-mine").onclick = () => pageRequests(el, false); $("q-all").onclick = () => pageRequests(el, true); }
  if ($("q-book")) $("q-book").onclick = () => go("book");
  const find = id => list.find(x => x.id === id);
  el.querySelectorAll("[data-cancel]").forEach(btn => btn.onclick = () => cancelDlg(find(btn.dataset.cancel)));
  el.querySelectorAll("[data-modify]").forEach(btn => btn.onclick = () => modifyDlg(find(btn.dataset.modify)));
  el.querySelectorAll("[data-rate]").forEach(btn => btn.onclick = () => rateDlg(find(btn.dataset.rate)));
}

/* US17: cancel a booking. The requester confirms; staff cancelling someone else's booking (or a timetable class) give a reason. */
function cancelDlg(b) {
  const other = !mine(b), what = b.protected ? "timetable class" : b.status === "Approved" ? "booking" : "request";
  openDlg(`<form id="xForm" novalidate><div><span class="eyebrow mono">${esc(b.id)}</span><h2>Cancel this ${what}?</h2></div>
    <p class="muted">${esc(b.facilityName)} · ${esc(fmtRange(b.start, b.end))} · ${esc(b.purpose)}${other && b.userName && !b.protected ? ` · requested by ${esc(b.userName)}` : ""}</p>
    ${other ? `<div class="field"><label for="x-why">Reason (${b.protected ? "written to the audit log" : "shown to the requester"})</label><input type="text" id="x-why" maxlength="200" placeholder="e.g. The room is needed for an exam"></div>` : ""}
    <p class="muted small">${b.protected ? "The room becomes free at once. The class stays cancelled here until the registrar changes it in the timetable."
      : other ? "The room becomes free at once and the requester is notified."
      : `The room becomes free for others at once. You will get a cancellation notification${b.status === "Approved" ? ", and the facility managers are told" : ""}.`}</p>
    <div class="err" id="x-err" hidden role="alert"></div>
    <div class="actions"><button type="button" id="x-keep">Keep it</button><button class="danger" type="submit">Cancel ${what}</button></div></form>`);
  if (other) $("x-why").focus();
  $("x-keep").onclick = closeDlg;
  $("xForm").onsubmit = async e => {
    e.preventDefault();
    const reason = other ? $("x-why").value.trim() : "";
    if (other && !reason) { showErr($("x-err"), "Enter a reason for the cancellation."); $("x-why").focus(); return; }
    const r = await call(() => Api.cancelBooking(b.id, reason), x => showErr($("x-err"), x));
    if (r) { closeDlg(); flash = { text: `${r.id} was cancelled. ${r.facilityName} is free again for that time.` }; render(); }
  };
}

/* US17: change the room, time, attendees or purpose. Also used to edit and resubmit a request that staff sent back (US8). */
async function modifyDlg(b) {
  const all = await call(() => Api.search({}), e => { flash = { kind: "err", text: e.message }; renderFlash(); }); if (!all) return;
  const rooms = all.results.filter(f => f.status === "Active" || f.id === b.facilityId);
  const s = new Date(b.start), e0 = new Date(b.end), resubmit = b.status === "Changes Requested", confirmed = b.status === "Approved", other = !mine(b);
  openDlg(`<form id="mForm" novalidate><div><span class="eyebrow mono">${esc(b.id)} · ${esc(confirmed ? "Confirmed" : b.status)}</span><h2>${resubmit ? "Edit and resubmit" : `Modify this ${confirmed ? "booking" : "request"}`}</h2></div>
    ${resubmit && b.note ? `<div class="note">Changes requested: ${esc(b.note)}</div>` : ""}
    <div class="field"><label for="m-fac">Room</label><select id="m-fac">${opts(rooms.map(f => [f.id, `${f.name} · ${f.building} · ${f.capacity} seats`]), b.facilityId)}</select></div>
    <div class="field"><label for="m-date">Date</label><input type="date" id="m-date" value="${dateVal(s)}" required></div>
    <div class="row2"><div class="field"><label for="m-from">Start time</label><input type="time" id="m-from" step="900" value="${timeVal(s)}" required></div>
      <div class="field"><label for="m-to">End time</label><input type="time" id="m-to" step="900" value="${timeVal(e0)}" required></div></div>
    <div class="row2"><div class="field"><label for="m-att">Expected attendees</label><input type="number" id="m-att" min="1" value="${esc(b.attendees)}" required></div>
      <div class="field"><label for="m-purpose">Purpose</label><input type="text" id="m-purpose" maxlength="200" value="${esc(b.purpose)}" required></div></div>
    <p class="muted small" id="m-hint" aria-live="polite"></p>
    <div class="err" id="m-err" hidden role="alert"></div>
    <div class="actions"><button type="button" id="m-keep">Close</button><button class="primary" type="submit" id="m-save">${resubmit ? "Submit again" : "Save changes"}</button></div></form>`);
  const read = () => ({ facilityId: $("m-fac").value, start: toIso($("m-date").value, $("m-from").value), end: toIso($("m-date").value, $("m-to").value), attendees: $("m-att").value, purpose: $("m-purpose").value });
  /* tells the user before saving whether the change needs approval again (the server decides; this mirrors its rule) */
  const hint = () => {
    const v = read(), moved = v.facilityId !== b.facilityId || v.start !== b.start || v.end !== b.end, more = Number(v.attendees) > b.attendees;
    $("m-hint").textContent = other ? "The requester is notified of the change. A confirmed booking stays confirmed."
      : !confirmed ? "The request stays pending until a facility manager or admin decides it."
      : moved || more ? "A new room, a new time or a larger group sends your confirmed booking back for approval. The room is held for you meanwhile."
      : "Changing only the purpose or lowering the number of attendees keeps the booking confirmed.";
  };
  $("mForm").oninput = hint; hint();
  $("m-keep").onclick = closeDlg;
  $("mForm").onsubmit = async e => {
    e.preventDefault();
    const err = $("m-err"); err.hidden = true;
    if ($("m-from").value && $("m-to").value && $("m-to").value <= $("m-from").value) { showErr(err, "End time must be after the start time."); $("m-to").focus(); return; }
    $("m-save").disabled = true;
    const r = await call(() => Api.modifyBooking(b.id, read()),
      x => { showErr(err, x.message); if (x.extra.conflicts) err.innerHTML += `<ul class="small" style="margin:6px 0 0;padding-left:18px">${x.extra.conflicts.map(c => `<li>${esc(fmtRange(c.start, c.end))} · ${esc(c.status)}</li>`).join("")}</ul>`; });
    if ($("m-save")) $("m-save").disabled = false;
    if (!r) return;
    closeDlg();
    flash = { text: `${r.id} was changed. ` + (r.reapproval ? "It is waiting for approval again; the room is held meanwhile." : r.status === "Approved" ? "It stays confirmed." : "It is waiting for approval.") };
    render();
  };
}

/* US18: the rating widget (1–5 stars + optional comment). rateFields() is the markup inside a form with id `${p}Form`;
   bindRate() wires it and calls done(feedback, existed) when a rating is stored or one already exists. */
const rateFields = p => `<div class="field"><span class="lbl" id="${p}-l">Your rating</span><div class="star-pick" id="${p}-stars" role="group" aria-labelledby="${p}-l"></div></div>
  <div class="field"><label for="${p}-comment">Comment (optional)</label><textarea id="${p}-comment" maxlength="500" placeholder="What worked well? What did not?"></textarea></div>
  <div class="err" id="${p}-err" hidden role="alert"></div>`;
function bindRate(p, target, done) {
  let value = 0;
  const box = $(p + "-stars");
  box.innerHTML = [1, 2, 3, 4, 5].map(k => `<button type="button" class="star" data-star="${k}" aria-pressed="false" aria-label="${k} star${k > 1 ? "s" : ""}">★</button>`).join("");
  box.querySelectorAll("[data-star]").forEach(btn => btn.onclick = () => {
    value = Number(btn.dataset.star);
    box.querySelectorAll("[data-star]").forEach(x => { x.classList.toggle("on", Number(x.dataset.star) <= value); x.setAttribute("aria-pressed", String(Number(x.dataset.star) === value)); });
    $(p + "-err").hidden = true;
  });
  $(p + "Form").onsubmit = async e => {
    e.preventDefault();
    if (!value) { showErr($(p + "-err"), "Choose 1 to 5 stars."); return; }
    const fb = await call(() => Api.submitFeedback({ ...target, rating: value, comment: $(p + "-comment").value }),
      x => { if (x.code === "ALREADY_RATED" && x.extra.feedback) done(x.extra.feedback, true); else showErr($(p + "-err"), x); });
    if (fb) done(fb, false);
  };
}
const ratedHtml = (fb, existed) => `<div>${stars(fb.rating)} <span class="muted small">${existed ? "You had already rated this; your earlier rating is shown." : "Thank you. Your rating was saved."}</span></div>${fb.comment ? `<p class="small">“${esc(fb.comment)}”</p>` : ""}`;
function rateDlg(b) {
  openDlg(`<form id="fForm" novalidate><div><span class="eyebrow mono">${esc(b.id)}</span><h2>Rate this booking</h2></div>
    <p class="muted">${esc(b.facilityName)} · ${esc(fmtRange(b.start, b.end))} · ${esc(b.purpose)}</p>
    ${rateFields("f")}
    <p class="muted small">You can rate a booking once. Only facility managers and admins see individual ratings.</p>
    <div class="actions"><button type="button" id="f-later">Not now</button><button class="primary" type="submit">Submit rating</button></div></form>`);
  $("f-later").onclick = closeDlg;
  bindRate("f", { bookingId: b.id }, (fb, existed) => {
    closeDlg();
    flash = { kind: existed ? "note" : "ok", text: existed ? `You had already rated ${b.id} (${fb.rating} of 5 stars). No second rating was created.` : `Thank you. Your ${fb.rating}-star rating of ${b.facilityName} was saved.` };
    render();
  });
}

const decisionInfo = b => {
  const verb = { Rejected: "Rejected", Cancelled: "Cancelled", "Changes Requested": "Sent back" }[b.status] || "Approved";
  return (b.decidedBy ? `<div class="muted small">${verb} by ${esc(b.decidedBy)}${b.decidedAt ? ", " + esc(fmtTs(b.decidedAt)) : ""}</div>` : "")
    + (b.note ? `<div class="small">${["Rejected", "Cancelled"].includes(b.status) ? "Reason: " : "Note: "}${esc(b.note)}</div>` : "");
};

/* ===== US16: University timetable (Admin / Facility Manager) ===== */
const importPill = s => `<span class="pill ${s === "Completed" ? "approved" : s === "Failed" ? "fail" : "pending"}">${esc(s)}</span>`;
const errorList = errs => `<ul class="small" style="margin:6px 0 0;padding-left:18px">${errs.slice(0, 20).map(x => `<li>${x.entry ? `<b>${esc(x.entry)}</b>: ` : ""}${esc(x.message)}</li>`).join("")}${errs.length > 20 ? `<li>… and ${errs.length - 20} more</li>` : ""}</ul>`;
/* A sample registrar file for the upload: made-up courses on weekdays of the next 14 days, in the feed format (CSV). */
const SAMPLE_COURSES = [
  // course, title, instructor, room, weekdays (1 = Monday), start hour, end hour, students, kind
  ["CSS 105", "Fundamentals of Programming (lecture)", "Dr. Zhaparov", "F213", [1, 3], 9, 11, 100, "L"],
  ["CSS 105", "Fundamentals of Programming (lab)", "Dr. Zhaparov", "F204", [2, 4], 11, 13, 24, "P"],
  ["INF 202", "Database Management Systems (lecture)", "Dr. Sadykova", "F201", [1, 4], 11, 13, 28, "L"],
  ["INF 202", "Database Management Systems (lab)", "Dr. Sadykova", "F104", [3], 14, 16, 22, "P"],
  ["MAT 151", "Linear Algebra (lecture)", "Dr. Kassymov", "F202", [2, 5], 9, 11, 30, "L"],
  ["CSS 342", "Software Engineering (lecture)", "Dr. Bekov", "F203", [2, 4], 14, 16, 26, "L"],
  ["PHY 111", "Physics I (lecture)", "Dr. Iskakov", "G101", [1, 3], 13, 15, 30, "L"],
  ["ENG 101", "Academic English (seminar)", "Ms. Omarova", "G102", [3, 5], 11, 13, 25, "S"],
  ["MDE 160", "History of Kazakhstan (lecture)", "Dr. Nurlanova", "G103", [5], 14, 16, 30, "L"]
];
function sampleTimetableCsv() {
  const p = n => String(n).padStart(2, "0"), rows = ["id,course,title,room,start,end,attendees,instructor,status"];
  for (let i = 1; i <= 14; i++) {
    const d = new Date(); d.setDate(d.getDate() + i);
    const day = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    for (const [course, title, instructor, room, days, h1, h2, n, kind] of SAMPLE_COURSES) {
      if (!days.includes(d.getDay())) continue;
      const at = h => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).toISOString();
      rows.push([`${course.replace(" ", "")}-${kind}-${day}-${p(h1)}00`, course, title, room, at(h1), at(h2), n, instructor, "active"].join(","));
    }
  }
  return rows.join("\n") + "\n";
}
/* Preview of a file before it is imported. For display only: the server has no dry-run, so this reads the same columns
   and applies the same row checks as server/timetable.js; the import itself is still validated and done by the server. */
function ttParseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false; const t = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (quoted) { if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some(x => x.trim() !== "")) rows.push(row); row = []; }
    else cell += c; }
  row.push(cell); if (row.some(x => x.trim() !== "")) rows.push(row);
  return rows;
}
function ttPreview(text, rooms) {
  const str = v => String(v == null ? "" : v).trim(), lc = v => str(v).toLowerCase(), out = { total: 0, ok: [], problems: [], blocking: "" };
  let v = text.trim(), csv = false;
  if (!v) { out.blocking = "The file is empty."; return out; }
  if (v[0] === "[" || v[0] === "{") { try { v = JSON.parse(v); } catch (e) { out.blocking = "The file is not valid JSON."; out.detail = e.message; return out; } }
  else { csv = true; const rows = ttParseCsv(v), head = rows[0].map(h => h.trim().toLowerCase()), missing = ["room", "start", "end"].filter(c => !head.includes(c));
    if (missing.length) { out.blocking = `The file is missing the ${missing.length === 1 ? "column" : "columns"} ${missing.join(", ")}.`; out.detail = "Expected columns: id, course, title, room, start, end, attendees, instructor, status. Found: " + head.join(", "); return out; }
    v = rows.slice(1).map(r => Object.fromEntries(head.map((h, k) => [h, r[k] == null ? "" : r[k]]))); }
  if (v && !Array.isArray(v) && Array.isArray(v.entries)) v = v.entries;
  if (!Array.isArray(v)) { out.blocking = "The file does not contain a list of classes."; return out; }
  out.total = v.length;
  const roomOf = n => rooms.find(r => r.id === n) || rooms.find(r => lc(r.name) === lc(n)) || rooms.find(r => lc(r.name.split(" ")[0]) === lc(n)), seen = new Set();
  v.forEach((raw, i) => { const r = raw && typeof raw === "object" ? raw : {}, where = csv ? `Row ${i + 2}` : `Entry ${i + 1}`, bad = m => out.problems.push({ where, message: m });
    const room = str(r.room), start = new Date(str(r.start)), end = new Date(str(r.end));
    if (!room) return bad("No room given.");
    if (!str(r.start) || isNaN(start) || !str(r.end) || isNaN(end)) return bad("The start or end is not a valid date and time.");
    if (end <= start) return bad("The end time is not after the start time.");
    if (end - start > 16 * 3600e3) return bad("A class cannot be longer than 16 hours.");
    if (!str(r.course) && !str(r.title)) return bad("No course code or title.");
    if (str(r.attendees) && (!/^\d+$/.test(str(r.attendees)) || Number(str(r.attendees)) < 1)) return bad("The number of students is not a whole number above 0.");
    if (!["", "active", "cancelled", "canceled"].includes(lc(r.status))) return bad('The status must be "active" or "cancelled".');
    const key = str(r.id) || `${str(r.course) || str(r.title)}|${room}|${start.toISOString()}`;
    if (seen.has(key)) return bad("This class appears more than once; only the first one is used.");
    seen.add(key);
    const known = roomOf(room); if (!known) bad(`Unknown room "${room}".`);
    out.ok.push({ course: str(r.course), title: str(r.title), room: known ? known.name : room, start, end, attendees: str(r.attendees), known: !!known }); });
  if (!out.ok.length && !out.blocking) out.blocking = "No class in this file can be imported.";
  return out;
}
/* "BUS 110 · Entrepreneurship (lecture) (Dr. Omarova)" → course, title, kind, instructor (falls back to the whole text). */
function ttClass(purpose) {
  const m = /^(.*?)(?: \(([^()]*)\))?$/.exec(String(purpose || "")), head = (m && m[1]) || String(purpose || ""), k = /^(.*?) \((lecture|lab|seminar|practice|tutorial)\)$/i.exec(head);
  const body = k ? k[1] : head, parts = body.split(" · ");
  return { course: parts.length > 1 ? parts[0] : "", title: parts.length > 1 ? parts.slice(1).join(" · ") : body, kind: k ? k[2][0].toUpperCase() + k[2].slice(1).toLowerCase() : "", instructor: (m && m[2]) || "" };
}
const TT_TABS = ["classes", "conflicts", "import", "history"];
let ttFlow = { step: 1, name: "", text: "", preview: null, result: null, error: "" }, ttUi = { q: "", building: "", day: "", conf: "Open", open: {} };
async function pageTimetable(el) {
  const r = await call(() => Api.timetable(), e => { el.innerHTML = `<div class="empty"><h1>${esc(e.code === "ACCESS_DENIED" ? "Access Denied" : e.message)}</h1></div>`; }); if (!r) return;
  const last = r.imports[0], ui = ttUi;
  const tabNow = () => { const t = new URLSearchParams(location.search).get("tab"); return TT_TABS.includes(t) ? t : r.open ? "conflicts" : "classes"; };
  const ICON_T = { people: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.4 3-5.2 6-5.2s5.400 1.800 6 5.200M16 5.500a3 3 0 010 5.600M18 14.500c1.700.800 2.700 2.600 3 5"/></svg>`,
    lock: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/></svg>`,
    up: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V5M7.500 9.500L12 5l4.500 4.500M5 19h14"/></svg>` };
  el.innerHTML = `<div class="an tt">
    <div class="an-head"><div><div class="an-card-head"><h1>Timetable</h1><details class="how pop tip"><summary aria-label="How timetable classes work"></summary><div class="pop-body small"><ul class="op-how">
          <li>Classes are confirmed bookings — students and faculty can't change or cancel them.</li><li>Importing the same file again never creates duplicates.</li>
          <li>If a class needs a room that already has a one-off booking, the class wins and the case appears under Conflicts.</li></ul></div></details></div>
        <p class="muted">Official classes from the registrar. They're confirmed and block their rooms.</p></div>
      <div class="tt-status"><span class="muted small">${last ? `Last import: ${esc(fmtWhen(last.at))} · ${plural(last.total, "class", "classes")} · <span class="${last.status === "Completed" ? "tt-good" : last.status === "Failed" ? "tt-bad" : "tt-warn"}">${last.status === "Completed" ? "✓ " : ""}${esc(last.status)}</span>` : "No import yet"}</span>
        <button type="button" class="primary sm" data-tab="import">Import timetable</button></div>
      <span class="fc-demo" id="fc-demo"></span></div>
    <div class="fm-tabs an-tabs" role="tablist" aria-label="Timetable sections" id="tt-tabs"></div>
    <div role="tabpanel" id="tt-panel" class="an-panel" tabindex="-1"></div></div>`;
  const demoBox = $("demoTools"); if (demoBox) { demoBox.classList.add("pop"); $("fc-demo").append(demoBox); }
  const emptyBox = (title, hint, btn) => `<div class="an-empty"><b>${title}</b>${hint ? `<span class="muted small">${hint}</span>` : ""}${btn || ""}</div>`;
  const setTab = (k, focus) => { if (k !== tabNow() || !new URLSearchParams(location.search).get("tab")) { try { history.pushState(null, "", location.pathname + "?tab=" + k + "#timetable"); } catch (e) {} } draw(focus); };

  /* ---- Classes: grouped by day, filtered in the browser ---- */
  const dayKey = d => dateVal(new Date(d)), today = dateVal(new Date());
  const drawClasses = () => {
    const buildings = [...new Set(r.classes.map(b => b.building).filter(Boolean))].sort(), days = [...new Set(r.classes.map(b => dayKey(b.start)))];
    $("tt-panel").innerHTML = r.classes.length ? `<form class="filters fm-tools" id="tc-tools" role="search" aria-label="Filter classes" novalidate>
        <div class="field fm-q"><label for="tc-q">Search</label><input type="search" id="tc-q" value="${esc(ui.q)}" placeholder="Course, title, instructor or room"></div>
        <div class="field"><label for="tc-b">Building</label><select id="tc-b">${opts(buildings, ui.building, "All buildings")}</select></div>
        <div class="field"><label for="tc-d">Day</label><select id="tc-d">${opts(days.map(d => [d, (d === today ? "Today · " : "") + fmtDay(d + "T12:00")]), ui.day, "All days")}</select></div>
        <span class="muted small fm-count">${plural(r.upcoming, "upcoming class", "upcoming classes")}</span></form>
      <div class="panel tt-card"><div class="tt-list" id="tc-list" tabindex="0" role="region" aria-label="Upcoming classes"></div>
        ${r.upcoming > r.classes.length ? `<p class="muted small">Showing the next ${r.classes.length} of ${r.upcoming} classes.</p>` : ""}</div>`
      : `<div class="panel">${emptyBox("No upcoming classes", "Import a timetable to block rooms for classes.", `<div><button type="button" class="primary sm" data-tab="import">Import timetable</button></div>`)}</div>`;
    if (!r.classes.length) return;
    const list = () => {
      const q = ui.q.trim().toLowerCase(), rows = r.classes.filter(b => (!ui.building || b.building === ui.building) && (!ui.day || dayKey(b.start) === ui.day) && (!q || [b.purpose, b.facilityName, b.id].some(v => String(v).toLowerCase().includes(q))));
      const groups = new Map(); rows.forEach(b => { const k = dayKey(b.start); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); });
      $("tc-list").innerHTML = rows.length ? [...groups].map(([k, items]) => `<section><h3 class="tt-day">${k === today ? "Today · " : ""}${esc(fmtDay(k + "T12:00"))}<span class="muted small">${plural(items.length, "class", "classes")}</span></h3><ul>${items.map(b => { const c = ttClass(b.purpose), name = c.course || c.title;
          return `<li class="tt-row" title="${esc(b.id)}"><span class="t-time">${esc(fmtTime(b.start))}–${esc(fmtTime(b.end))}</span>
            <span class="t-what"><span><b>${esc(c.course ? `${c.course} · ${c.title}` : c.title)}</b>${c.kind ? `<span class="tag">${esc(c.kind)}</span>` : ""}</span>${c.instructor ? `<span class="muted small">${esc(c.instructor)}</span>` : ""}</span>
            <span class="t-room"><b>${esc(b.facilityName)}</b><span class="muted small">${esc(b.building || "")}</span></span>
            <span class="t-n" title="${plural(b.attendees, "student")}">${ICON_T.people}${b.attendees}<span class="sr-only"> students</span></span>
            <span class="t-lock" title="Confirmed by timetable" role="img" aria-label="Confirmed by timetable">${ICON_T.lock}</span>
            <span class="t-act">${canCancel(b) ? `<details class="pop row-menu"><summary aria-label="Actions for ${esc(name)}, ${esc(fmtRange(b.start, b.end))}">⋯</summary><div class="pop-body"><button type="button" class="link danger-link" data-cancel="${esc(b.id)}">Cancel class</button></div></details>` : ""}</span></li>`; }).join("")}</ul></section>`).join("")
        : `<div class="an-empty"><b>No classes match these filters</b><div><button type="button" class="sm" id="tc-clear">Clear filters</button></div></div>`;
      $("tc-list").querySelectorAll("[data-cancel]").forEach(btn => btn.onclick = () => cancelDlg(r.classes.find(b => b.id === btn.dataset.cancel)));
      if ($("tc-clear")) $("tc-clear").onclick = () => { Object.assign(ui, { q: "", building: "", day: "" }); drawClasses(); };
    };
    $("tc-tools").onsubmit = e => e.preventDefault();
    $("tc-tools").oninput = () => { ui.q = $("tc-q").value; ui.building = $("tc-b").value; ui.day = $("tc-d").value; list(); };
    list();
  };

  /* ---- Conflicts ---- */
  const drawConflicts = () => {
    const shown = r.conflicts.filter(c => c.status === ui.conf), n = k => r.conflicts.filter(c => c.status === k).length;
    $("tt-panel").innerHTML = !r.conflicts.length ? `<div class="panel">${emptyBox("✓ No conflicts", "When an imported class needs a room that already has a one-off booking, it will show up here.")}</div>`
      : `<div class="seg tt-seg" role="group" aria-label="Show conflicts">${["Open", "Resolved"].map(k => `<button type="button" class="sm" data-conf="${k}" aria-pressed="${ui.conf === k}">${k} (${n(k)})</button>`).join("")}</div>
        ${shown.length ? `<ul class="sg-list tt-conf">${shown.map(c => `<li class="sg ${c.status === "Open" ? "waiting" : "approved"}"><div class="sg-main">
            <p class="sg-top"><b>${esc(c.room)}</b> · ${esc(fmtRange(c.start, c.end))} ${c.status === "Open" ? '<span class="pill pending">Open</span>' : '<span class="pill approved">Resolved</span>'}</p>
            <div class="tt-vs"><div><span class="lbl">Class (keeps the room)</span><b>${esc(c.classPurpose)}</b></div>
              <div><span class="lbl">One-off booking (replaced)</span><b>${esc(c.bookingPurpose)}</b><span class="muted small">${esc(c.bookingUser)} · ${esc(fmtRange(c.bookingStart, c.bookingEnd))} · was ${esc(c.bookingStatus === "Approved" ? "confirmed" : String(c.bookingStatus).toLowerCase())}</span></div></div>
            <p class="muted small">Requester was notified on ${esc(fmtDay(c.at))}${c.resolvedBy ? ` · resolved by ${esc(c.resolvedBy)}` : ""}. ${esc(c.resolution || "")}</p></div>
            <div class="sg-act">${c.status === "Open" ? `<button type="button" class="primary" data-rebook="${c.id}">Help rebook</button><button type="button" data-resolve="${c.id}">Mark as resolved</button>` : `<span class="sg-state ok">Resolved</span>`}</div></li>`).join("")}</ul>`
          : `<div class="panel">${emptyBox(ui.conf === "Open" ? "✓ No open conflicts" : "No resolved conflicts yet")}</div>`}`;
    $("tt-panel").querySelectorAll("[data-conf]").forEach(b => b.onclick = () => { ui.conf = b.dataset.conf; drawConflicts(); });
    $("tt-panel").querySelectorAll("[data-rebook]").forEach(b => b.onclick = () => { const c = r.conflicts.find(x => String(x.id) === b.dataset.rebook), d0 = new Date(c.bookingStart), d1 = new Date(c.bookingEnd);
      searchState = { q: "", type: "", building: "", floor: "", capMin: "", capMax: "", equipment: [], date: dateVal(d0), from: `${pad(d0.getHours())}:${pad(d0.getMinutes())}`, to: `${pad(d1.getHours())}:${pad(d1.getMinutes())}` }; go("search"); });
    $("tt-panel").querySelectorAll("[data-resolve]").forEach(btn => btn.onclick = async () => {
      btn.disabled = true;
      const ok = await call(() => Api.resolveConflict(btn.dataset.resolve), x => { flash = { kind: "err", text: x.message }; });
      if (ok) flash = { text: "The conflict was marked as resolved." };
      if (Api.hasToken()) render();
    });
  };

  /* ---- Import: choose file → check → result ---- */
  const drawImport = () => {
    const f = ttFlow, steps = ["Choose file", "Check", "Import"];
    const head = `<ol class="op-steps tt-steps" aria-label="Steps">${steps.map((t, i) => `<li class="${i + 1 === f.step ? "cur" : i + 1 < f.step ? "past" : ""}"${i + 1 === f.step ? ' aria-current="step"' : ""}><i aria-hidden="true">${i + 1 < f.step ? "✓" : i + 1}</i><span>${t}</span></li>`).join("")}</ol>`;
    let body;
    if (f.step === 1) body = `<h2>Choose your timetable file</h2>
        <div class="drop" id="t-drop" role="button" tabindex="0" aria-label="Choose a timetable file: drag a CSV or JSON file here, or press Enter to browse">${ICON_T.up}<b>Drag your timetable file here, or <u>browse</u></b><span class="muted small">CSV or JSON, up to 5 MB</span></div>
        <input type="file" id="t-file" class="sr-only" tabindex="-1" aria-hidden="true" accept=".json,.csv,.txt,application/json,text/csv">
        <div class="err" id="t-err" ${f.error ? "" : "hidden"} role="alert">${esc(f.error)}</div>
        <div class="tt-links"><button type="button" class="link small" id="t-sample">Download a sample file</button><button type="button" class="link small" id="t-paste" aria-expanded="false" aria-controls="t-paste-box">Paste data instead</button></div>
        <div id="t-paste-box" hidden class="stack" style="gap:8px"><label for="t-text" class="sr-only">Timetable data</label><textarea id="t-text" class="code-in" spellcheck="false" placeholder="id,course,title,room,start,end,attendees,instructor,status"></textarea><div><button type="button" class="sm" id="t-check">Check this data</button></div></div>
        <p class="muted small">${r.feed.configured ? `Automatic import is on. <button type="button" class="link small" id="t-run">Import from the registrar now</button>` : "Automatic import is off — upload the registrar's file here."}</p>`;
    else if (f.step === 2) { const p = f.preview, span = p.ok.length ? fmtSpan(new Date(Math.min(...p.ok.map(x => +x.start))), new Date(Math.max(...p.ok.map(x => +x.start)))) : "";
      body = `<h2>Check before importing</h2>
        <div class="tags tt-facts"><span class="tag">${esc(f.name)}</span>${p.blocking ? "" : `<span class="tag">${plural(p.ok.length, "class", "classes")} found</span><span class="tag">Dates: ${esc(span)}</span>`}</div>
        ${p.blocking ? `<div class="err" role="alert"><b>This file can't be imported.</b> ${esc(p.blocking)}${p.detail ? `<details class="tt-tech"><summary>Technical details</summary><p class="small">${esc(p.detail)}</p></details>` : ""}</div>` : `<div class="scroll"><table class="nopage an-table"><thead><tr><th>Course</th><th>Title</th><th>Room</th><th>When</th><th class="c-num">Students</th></tr></thead><tbody>
          ${p.ok.slice(0, 5).map(x => `<tr><td style="font-weight:600">${esc(x.course || "—")}</td><td>${esc(x.title || "—")}</td><td${x.known ? "" : ' class="tt-warn"'}>${esc(x.room)}</td><td>${esc(fmtRange(x.start, x.end))}</td><td class="c-num">${esc(x.attendees || "—")}</td></tr>`).join("")}</tbody></table></div>
          ${p.ok.length > 5 ? `<p class="muted small">First 5 of ${p.ok.length} classes.</p>` : ""}`}
        ${p.problems.length ? `<div class="note"><b>${plural(p.problems.length, "row")} with a problem</b> — ${p.blocking ? "" : "these rows will be skipped or reported by the import."}<ul class="small tt-probs">${p.problems.slice(0, 8).map(x => `<li><b>${esc(x.where)}:</b> ${esc(x.message)}</li>`).join("")}${p.problems.length > 8 ? `<li>… and ${p.problems.length - 8} more</li>` : ""}</ul></div>` : ""}
        <div class="err" id="t-err" hidden role="alert"></div>
        <div class="actions"><button type="button" id="t-other">Choose another file</button><button type="button" class="primary" id="t-go"${p.blocking ? " disabled" : ""}>Import ${p.blocking ? "" : plural(p.ok.length, "class", "classes")}</button></div>`; }
    else { const x = f.result, ok = x && x.status !== "Failed";
      body = ok ? `<div class="op-state"><div class="op-state-ico good" aria-hidden="true">✓</div><h2>${x.status === "Completed" ? "Timetable imported" : "Timetable imported with problems"}</h2>
          <div class="tags tt-facts"><span class="tag">${x.created} new</span><span class="tag">${x.updated} updated</span><span class="tag">${x.unchanged} unchanged</span>${x.cancelled ? `<span class="tag">${x.cancelled} cancelled</span>` : ""}${x.skipped ? `<span class="tag">${x.skipped} already over</span>` : ""}<span class="tag${x.conflicts ? " tt-warn" : ""}">${plural(x.conflicts, "conflict")}</span></div>
          ${x.errors.length ? `<details class="tt-tech"><summary>${plural(x.errors.length, "row")} could not be imported</summary>${errorList(x.errors)}</details>` : ""}
          <div class="actions"><button type="button" class="primary" data-tab="classes">View classes</button>${x.conflicts ? `<button type="button" data-tab="conflicts">View conflicts</button>` : ""}<button type="button" id="t-again">Import another file</button></div></div>`
        : `<div class="op-state"><div class="op-state-ico bad" aria-hidden="true">!</div><h2>Import failed</h2><p class="muted">The file could not be imported. Nothing was changed. Check the file and try again.</p>
          <details class="tt-tech"><summary>Technical details</summary>${x && x.errors && x.errors.length ? errorList(x.errors) : `<p class="small">${esc(f.error || "No details available.")}</p>`}</details>
          <div class="actions"><button type="button" class="primary" id="t-again">Try again</button></div></div>`; }
    $("tt-panel").innerHTML = `<div class="panel tt-import" aria-live="polite">${head}${body}</div>`;
    const reset = () => { ttFlow = { step: 1, name: "", text: "", preview: null, result: null, error: "" }; drawImport(); };
    const check = async (name, text) => { const rooms = await call(() => Api.facilities(), () => {}); ttFlow = { step: 2, name, text, preview: ttPreview(text, rooms || []), result: null, error: "" }; if ($("tt-panel") && tabNow() === "import") drawImport(); };
    const take = async file => { if (!file) return; if (file.size > 5 * 1024 * 1024) { ttFlow.error = "The file is larger than 5 MB."; drawImport(); return; } check(file.name, await file.text()); };
    const send = async body => { const btn = $("t-go") || $("t-run"); if (btn) { btn.disabled = true; btn.classList.add("busy"); }
      let failed = null; const out = await call(() => Api.importTimetable(body), x => { failed = x; });
      if (!out && !failed) return; // session ended
      ttFlow = { ...ttFlow, step: 3, result: out || (failed.extra && failed.extra.run) || null, error: failed ? failed.message : "" };
      if (Api.hasToken()) render(); };
    if (f.step === 1) { const drop = $("t-drop"), input = $("t-file");
      drop.onclick = () => input.click(); drop.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } };
      drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); }; drop.ondragleave = () => drop.classList.remove("over");
      drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); take(e.dataTransfer.files[0]); };
      input.onchange = () => take(input.files[0]);
      $("t-sample").onclick = () => { const url = URL.createObjectURL(new Blob([sampleTimetableCsv()], { type: "text/csv" })), a = document.createElement("a");
        a.href = url; a.download = "sample-timetable.csv"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
      $("t-paste").onclick = () => { const box = $("t-paste-box"); box.hidden = !box.hidden; $("t-paste").setAttribute("aria-expanded", String(!box.hidden)); if (!box.hidden) $("t-text").focus(); };
      $("t-check").onclick = () => { if (!$("t-text").value.trim()) { showErr($("t-err"), "Paste the timetable data first."); return; } check("Pasted data", $("t-text").value); };
      if ($("t-run")) $("t-run").onclick = () => send({});
    } else if (f.step === 2) { $("t-other").onclick = reset; $("t-go").onclick = () => send({ text: f.text }); }
    else { if ($("t-again")) $("t-again").onclick = reset; }
  };

  /* ---- History ---- */
  const SOURCE = { upload: "Upload", "demo feed": "Demo feed" };
  const drawHistory = () => {
    $("tt-panel").innerHTML = r.imports.length ? `<div class="panel tt-card"><div class="fc-scroll" tabindex="0" role="region" aria-label="Import history"><table class="fc-table tt-hist"><thead><tr><th class="c-name">Run</th><th>When</th><th>Source</th><th>Status</th><th>Result</th><th><span class="sr-only">Details</span></th></tr></thead><tbody>
        ${r.imports.map(i => { const open = !!ui.open[i.id], failed = i.status === "Failed";
          return `<tr><td class="c-name"><b>#${i.id}</b></td><td class="two"><span>${esc(fmtWhen(i.at))}</span><span class="muted">by ${esc(i.by === "system" ? "the scheduled job" : i.by)}</span></td>
            <td>${esc(i.by === "system" ? "Automatic" : SOURCE[i.feed] || "Automatic")}</td><td>${importPill(i.status)}</td>
            <td>${failed ? `<span class="muted">Nothing imported</span>` : `${plural(i.total, "class", "classes")} · ${i.created || i.updated ? [i.created ? `${i.created} new` : "", i.updated ? `${i.updated} updated` : ""].filter(Boolean).join(", ") : "no changes"}`}${i.conflicts ? ` · <span class="tt-warn">${plural(i.conflicts, "conflict")}</span>` : ""}${i.errors.length && !failed ? ` · <span class="tt-warn">${plural(i.errors.length, "problem")}</span>` : ""}</td>
            <td><button type="button" class="icon-btn chev${open ? " open" : ""}" data-more="${i.id}" aria-expanded="${open}" aria-label="Details of run ${i.id}">▾</button></td></tr>
            ${open ? `<tr class="tt-more"><td></td><td colspan="5"><div class="tags"><span class="tag">${i.total} entries</span><span class="tag">${i.created} created</span><span class="tag">${i.updated} updated</span><span class="tag">${i.unchanged} unchanged</span><span class="tag">${i.cancelled} cancelled</span><span class="tag">${i.skipped} already over</span><span class="tag">${plural(i.conflicts, "conflict")}</span></div>${i.errors.length ? errorList(i.errors) : ""}</td></tr>` : ""}`; }).join("")}
        </tbody></table></div><p class="muted small">The latest 20 imports.</p></div>` : `<div class="panel">${emptyBox("No import has run yet", "", `<div><button type="button" class="primary sm" data-tab="import">Import timetable</button></div>`)}</div>`;
    $("tt-panel").querySelectorAll("[data-more]").forEach(b => b.onclick = () => { ui.open[b.dataset.more] = !ui.open[b.dataset.more]; drawHistory(); bindTabLinks(); const again = $("tt-panel").querySelector(`[data-more="${b.dataset.more}"]`); if (again) again.focus(); });
  };

  const bindTabLinks = () => el.querySelectorAll(".an-head [data-tab], #tt-panel [data-tab]").forEach(b => b.onclick = () => setTab(b.dataset.tab, true));
  const draw = focus => {
    const tab = tabNow(), labels = { classes: `Classes (${r.upcoming})`, conflicts: `Conflicts${r.open ? `<span class="n warn" aria-label="${r.open} open">${r.open}</span>` : " (0)"}`, import: "Import", history: "History" };
    $("tt-tabs").innerHTML = TT_TABS.map(k => `<button type="button" role="tab" id="tt-tab-${k}" data-tab="${k}" aria-selected="${tab === k}" aria-controls="tt-panel" tabindex="${tab === k ? 0 : -1}">${labels[k]}</button>`).join("");
    $("tt-panel").setAttribute("aria-labelledby", "tt-tab-" + tab); el.querySelector(".tt").dataset.tab = tab;
    ({ classes: drawClasses, conflicts: drawConflicts, import: drawImport, history: drawHistory })[tab]();
    el.querySelectorAll("#tt-tabs [role=tab]").forEach(b => { b.onclick = () => setTab(b.dataset.tab, true);
      b.onkeydown = e => { if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return; e.preventDefault(); const i = TT_TABS.indexOf(tab), n = TT_TABS.length; setTab(TT_TABS[(i + (e.key === "ArrowRight" ? 1 : n - 1)) % n], true); }; });
    bindTabLinks();
    if (focus) { const t = $("tt-tab-" + tab); if (t) t.focus(); }
  };
  draw(false);
}

/* ===== Approval: Admin / Facility Manager review Pending requests ===== */
async function pageApprovals(el) {
  const list = await call(() => Api.approvals(), e => { el.innerHTML = `<div class="empty"><h1>${esc(e.message)}</h1></div>`; }); if (!list) return;
  el.innerHTML = `<div><span class="eyebrow">Approval</span><h1>Pending requests</h1>
      <p class="muted">Approve a request to confirm the room, or reject it with a reason the requester will see. You cannot decide your own requests. Every decision is written to the audit log.</p></div>
    ${list.length ? `<div class="scroll"><table><thead><tr><th>Request ID</th><th>Room</th><th>When</th><th>Requested by</th><th style="text-align:right">People</th><th>Purpose</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${list.map(b => `<tr><td class="mono">${esc(b.id)}</td><td style="font-weight:600">${esc(b.facilityName)}</td><td>${esc(fmtRange(b.start, b.end))}</td><td>${esc(b.userName)}</td><td class="num">${b.attendees}</td><td>${esc(b.purpose)}</td>
        <td style="white-space:nowrap">${b.username === me.username ? '<span class="muted small">Your request</span>' : `<button class="sm primary" type="button" data-ok="${esc(b.id)}">Approve</button> <button class="sm" type="button" data-no="${esc(b.id)}">Reject</button>`}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty"><h3>No pending requests</h3><p class="muted small">New booking requests will appear here.</p></div>`}`;
  const find = id => list.find(b => b.id === id);
  el.querySelectorAll("[data-ok]").forEach(btn => btn.onclick = async () => {
    btn.disabled = true;
    const b = find(btn.dataset.ok);
    const r = await call(() => Api.decide(b.id, "Approved"), x => {
      flash = { kind: "err", text: x.message + (x.extra.conflicts ? " Conflicting: " + x.extra.conflicts.map(c => `${c.id} (${fmtRange(c.start, c.end)})`).join(", ") : "") };
    });
    if (r) flash = { text: `${r.id} approved. ${r.facilityName} is booked for ${r.userName}.` };
    if (Api.hasToken()) render();
  });
  el.querySelectorAll("[data-no]").forEach(btn => btn.onclick = () => rejectDlg(find(btn.dataset.no)));
}
function rejectDlg(b) {
  openDlg(`<form id="jForm" novalidate><div><span class="eyebrow mono">${esc(b.id)}</span><h2>Reject this request?</h2></div>
    <p class="muted">${esc(b.facilityName)} · ${esc(fmtRange(b.start, b.end))} · requested by ${esc(b.userName)}</p>
    <div class="field"><label for="j-note">Reason (shown to the requester)</label><input type="text" id="j-note" maxlength="200" placeholder="e.g. Room is reserved for exams that week"></div>
    <div class="err" id="j-err" hidden role="alert"></div>
    <div class="actions"><button type="button" id="j-cancel">Cancel</button><button class="danger" type="submit">Reject request</button></div></form>`);
  $("j-note").focus();
  $("j-cancel").onclick = closeDlg;
  $("jForm").onsubmit = async e => {
    e.preventDefault();
    const note = $("j-note").value.trim();
    if (!note) { showErr($("j-err"), { message: "Enter a reason for the rejection." }); $("j-note").focus(); return; }
    const r = await call(() => Api.decide(b.id, "Rejected", note), x => showErr($("j-err"), x));
    if (r) { closeDlg(); flash = { text: `${r.id} rejected. ${r.userName} will see your reason.` }; render(); }
  };
}

/* ===== US3: Facility management =====
   Two tabs (Facilities | Equipment catalogue); the open tab is kept in the URL (?tab=equipment), so refresh and Back work.
   The facility list is loaded once; search, filters, sorting and paging are done in the browser. */
let facState = { q: "", type: "", building: "", status: "", sort: "", dir: 1, page: 0, size: 10 };
const ICON = {
  edit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>`,
  del: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>`
};
const facTab = () => new URLSearchParams(location.search).get("tab") === "equipment" ? "equipment" : "facilities";
async function pageFacilities(el) {
  const list = await call(() => Api.facilities(), e => { el.innerHTML = `<div class="empty"><h1>${esc(e.message)}</h1></div>`; }); if (!list) return;
  const o = await getOptions();
  let eqErr = null;
  const items = await call(() => Api.equipment(), e => { eqErr = e; }); if (!items && !eqErr) return;
  const tab = facTab(), st = facState;
  const tabBtn = (k, label) => `<button type="button" role="tab" id="fm-tab-${k}" data-tab="${k}" aria-selected="${tab === k}" aria-controls="fm-panel" tabindex="${tab === k ? 0 : -1}">${label}</button>`;
  el.innerHTML = `<div class="between fm-head"><h1>Facility management</h1><button class="primary" type="button" id="fm-add">${tab === "equipment" ? "Add equipment" : "Add facility"}</button></div>
    <div class="fm-top"><div class="fm-tabs" role="tablist" aria-label="Facility management sections">${tabBtn("facilities", `Facilities (${list.length})`)}${tabBtn("equipment", `Equipment catalogue${items ? ` (${items.length})` : ""}`)}</div>
      <p class="muted small">${tab === "equipment" ? "The items rooms can have. They appear as filter options in Find a room, Recommendations and Book a room. " : ""}Every change is written to the audit log (Users &amp; roles page, Admin only).</p></div>
    <div role="tabpanel" id="fm-panel" aria-labelledby="fm-tab-${tab}" class="stack fm-panel"></div>`;
  const setTab = k => {
    if (k === tab) return;
    try { history.pushState(null, "", location.pathname + (k === "equipment" ? "?tab=equipment" : "") + "#facilities"); } catch (e) {}
    pageFacilities(el).then(() => { const t = $("fm-tab-" + k); if (t) t.focus(); });
  };
  el.querySelectorAll("[role=tab]").forEach(b => {
    b.onclick = () => setTab(b.dataset.tab);
    b.onkeydown = e => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); setTab(tab === "facilities" ? "equipment" : "facilities"); } };
  });
  const panel = $("fm-panel");
  if (tab === "equipment") {
    $("fm-add").onclick = () => { const i = $("eq-name"); if (i) { i.scrollIntoView({ block: "center" }); i.focus(); } };
    if (items) equipmentPanel(panel, items, list.length); else panel.innerHTML = `<div class="err">${esc(eqErr.message)}</div>`;
    return;
  }
  $("fm-add").onclick = () => editFacility(null, list, o);
  const buildings = [...new Set(list.map(f => f.building))].sort();
  panel.innerHTML = `<form class="filters fm-tools" id="fm-tools" role="search" aria-label="Filter facilities" novalidate>
      <div class="field fm-q"><label for="fm-q">Search</label><input type="search" id="fm-q" value="${esc(st.q)}" placeholder="Name, ID or equipment"></div>
      <div class="field"><label for="fm-type">Type</label><select id="fm-type">${opts(meta.types, st.type, "All types")}</select></div>
      <div class="field"><label for="fm-building">Building</label><select id="fm-building">${opts(buildings, st.building, "All buildings")}</select></div>
      <div class="field"><label for="fm-status">Status</label><select id="fm-status">${opts(meta.statuses, st.status, "All statuses")}</select></div>
      <span class="muted small fm-count" id="fm-count" aria-live="polite"></span></form>
    <div id="fm-list" class="fm-list"></div>`;
  const SORTS = { name: "Name", building: "Building", floor: "Floor", capacity: "Seats" };
  const th = (k, cls) => `<th${cls ? ` class="${cls}"` : ""} aria-sort="${st.sort === k ? (st.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="th-sort" data-sort="${k}">${SORTS[k]}<span aria-hidden="true">${st.sort === k ? (st.dir > 0 ? "▲" : "▼") : "↕"}</span></button></th>`;
  const eqCell = eq => !eq.length ? '<span class="muted">—</span>'
    : `<div class="tags fm-eq-tags" title="${esc(eq.join(", "))}">${eq.slice(0, 2).map(e => `<span class="tag">${esc(e)}</span>`).join("")}${eq.length > 2 ? `<span class="tag more" aria-label="and ${eq.length - 2} more: ${esc(eq.slice(2).join(", "))}">+${eq.length - 2}</span>` : ""}</div>`;
  const pageNums = (cur, pages) => {
    const want = new Set([0, pages - 1, cur - 1, cur, cur + 1].filter(n => n >= 0 && n < pages)), out = []; let prev = -1;
    for (const n of [...want].sort((x, y) => x - y)) { if (n - prev > 1) out.push(null); out.push(n); prev = n; }
    return out;
  };
  const draw = () => {
    const q = st.q.trim().toLowerCase();
    let rows = list.filter(f => (!st.type || f.type === st.type) && (!st.building || f.building === st.building) && (!st.status || f.status === st.status)
      && (!q || [f.id, f.name, ...f.equipment].some(x => String(x).toLowerCase().includes(q))));
    if (st.sort) rows = [...rows].sort((x, y) => { const u = x[st.sort], v = y[st.sort]; return st.dir * (typeof u === "number" && typeof v === "number" ? u - v : String(u).localeCompare(String(v), undefined, { numeric: true })); });
    $("fm-count").textContent = plural(rows.length, "facility", "facilities");
    const box = $("fm-list");
    if (!rows.length) {
      box.innerHTML = `<div class="empty"><h3>No facilities match these filters</h3><div><button type="button" id="fm-clear">Clear filters</button></div></div>`;
      $("fm-clear").onclick = () => { Object.assign(st, { q: "", type: "", building: "", status: "", page: 0 }); pageFacilities(el); };
      return;
    }
    const pages = Math.ceil(rows.length / st.size); st.page = Math.max(0, Math.min(st.page, pages - 1));
    const from = st.page * st.size, shown = rows.slice(from, from + st.size);
    box.innerHTML = `<div class="scroll fm-table"><table class="nopage"><thead><tr><th class="c-id">ID</th>${th("name", "c-name")}<th>Type</th>${th("building")}${th("floor", "c-mid")}${th("capacity", "c-num")}<th>Equipment</th><th>Status</th><th class="c-act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${shown.map(f => `<tr><td class="mono c-id">${esc(f.id)}</td><td class="c-name">${esc(f.name)}</td><td>${esc(f.type)}</td><td>${esc(f.building)}</td><td class="mono c-mid">${f.floor}</td><td class="num c-num">${f.capacity}</td><td>${eqCell(f.equipment)}</td>
        <td><span class="pill ${f.status === "Active" ? "active" : f.status === "Inactive" ? "" : "maint"}">${esc(f.status)}</span></td>
        <td class="c-act"><button class="icon-btn" type="button" data-edit="${esc(f.id)}" aria-label="Edit ${esc(f.name)}" title="Edit">${ICON.edit}</button><button class="icon-btn danger-link" type="button" data-del="${esc(f.id)}" aria-label="Delete ${esc(f.name)}" title="Delete">${ICON.del}</button></td></tr>`).join("")}
      </tbody></table></div>
      <div class="pager fm-pager"><span class="muted small">${from + 1}–${from + shown.length} of ${rows.length}</span>
        <label class="muted small rpp" for="fm-size">Rows per page <select id="fm-size">${opts(["10", "25", "50"], String(st.size))}</select></label>
        <nav class="pg-nums" aria-label="Pages"><button type="button" class="sm" data-p="${st.page - 1}"${st.page === 0 ? " disabled" : ""}>Previous</button>
          ${pageNums(st.page, pages).map(n => n == null ? '<span class="muted" aria-hidden="true">…</span>' : `<button type="button" class="sm pg"${n === st.page ? ' aria-current="page"' : ""} data-p="${n}" aria-label="Page ${n + 1}">${n + 1}</button>`).join("")}
          <button type="button" class="sm" data-p="${st.page + 1}"${st.page >= pages - 1 ? " disabled" : ""}>Next</button></nav></div>`;
    box.querySelectorAll("[data-sort]").forEach(b => b.onclick = () => { const k = b.dataset.sort; if (st.sort === k) { if (st.dir > 0) st.dir = -1; else { st.sort = ""; st.dir = 1; } } else { st.sort = k; st.dir = 1; } st.page = 0; draw(); const again = box.querySelector(`[data-sort="${k}"]`); if (again) again.focus(); });
    box.querySelectorAll("[data-p]").forEach(b => b.onclick = () => { st.page = Number(b.dataset.p); draw(); if (box.getBoundingClientRect().top < 70) panel.scrollIntoView({ block: "start" }); });
    $("fm-size").onchange = e => { st.size = Number(e.target.value); st.page = 0; draw(); $("fm-size").focus(); };
    box.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => editFacility(list.find(f => f.id === b.dataset.edit), list, o));
    box.querySelectorAll("[data-del]").forEach(b => b.onclick = () => deleteFacilityDlg(list.find(f => f.id === b.dataset.del)));
  };
  $("fm-tools").onsubmit = e => e.preventDefault();
  $("fm-tools").oninput = () => { Object.assign(st, { q: $("fm-q").value, type: $("fm-type").value, building: $("fm-building").value, status: $("fm-status").value, page: 0 }); draw(); };
  draw();
}
function editFacility(f, list, o) {
  const v = f || { name: "", type: "Classroom", capacity: "", building: "", floor: "", equipment: [], equipmentIds: [], status: "Active" };
  const buildings = [...new Set(list.map(x => x.building))].sort();
  openDlg(`<form id="fForm" novalidate><div><span class="eyebrow">${f ? esc(f.id) : "New facility"}</span><h2>${f ? "Edit " + esc(f.name) : "Add a facility"}</h2></div>
    <div class="field"><label for="f-name">Name</label><input type="text" id="f-name" value="${esc(v.name)}" placeholder="e.g. MB-220 Classroom"></div>
    <div class="row2"><div class="field"><label for="f-type">Type</label><select id="f-type">${opts(meta.types, v.type)}</select></div><div class="field"><label for="f-cap">Capacity (seats)</label><input type="text" inputmode="numeric" id="f-cap" value="${esc(v.capacity)}"></div></div>
    <div class="row2"><div class="field"><label for="f-building">Building</label><input type="text" id="f-building" list="f-blist" value="${esc(v.building)}"><datalist id="f-blist">${buildings.map(b => `<option value="${esc(b)}">`).join("")}</datalist></div><div class="field"><label for="f-floor">Floor</label><input type="text" inputmode="numeric" id="f-floor" value="${esc(v.floor)}"></div></div>
    <fieldset class="field"><legend class="lbl">Equipment</legend><div class="chips" id="f-eq">${chips("f-eq", o.equipment, v.equipmentIds)}</div></fieldset>
    <div class="field"><label for="f-status">Status</label><select id="f-status">${opts(meta.statuses, v.status)}</select></div>
    <div class="err" id="f-err" hidden role="alert"></div><div class="actions"><button type="button" id="f-cancel">Cancel</button><button class="primary" type="submit">${f ? "Save changes" : "Create facility"}</button></div></form>`);
  $("f-cancel").onclick = closeDlg;
  const save = async force => {
    const err = $("f-err");
    const saved = await call(() => Api.saveFacility({ id: f && f.id, name: $("f-name").value, type: $("f-type").value, capacity: $("f-cap").value, building: $("f-building").value, floor: $("f-floor").value, equipment: readChips($("f-eq")), status: $("f-status").value, force }), x => {
      showErr(err, x);
      if (x.code !== "HAS_BOOKINGS") return;
      /* The edit would invalidate existing bookings: list them; only an Admin may save anyway (they are cancelled). */
      err.innerHTML += `<ul class="small" style="margin:6px 0 0;padding-left:18px">${x.extra.conflicts.map(c => `<li><span class="mono">${esc(c.id)}</span> · ${esc(fmtRange(c.start, c.end))} · ${esc(c.user)} · ${plural(c.attendees, "person", "people")}</li>`).join("")}</ul>
        <p class="small" style="margin:6px 0 0">${me.role === "Admin" ? "As an Admin you can save anyway. These bookings will be cancelled." : "Only an Admin can save this change. Cancel or move these bookings first."}</p>
        ${me.role === "Admin" ? `<div style="margin-top:8px"><button type="button" class="danger sm" id="f-force">Save and cancel ${plural(x.extra.conflicts.length, "booking")}</button></div>` : ""}`;
      if ($("f-force")) $("f-force").onclick = () => save(true);
    });
    if (saved) { closeDlg(); options = null; flash = { text: `${saved.name} was ${f ? "updated" : "created"}${saved.cancelled ? `, ${plural(saved.cancelled, "booking")} cancelled` : ""}.` }; render(); }
  };
  $("fForm").onsubmit = e => { e.preventDefault(); save(false); };
}
/* ===== US14: Equipment catalogue (Admin / Facility Manager; the page itself is staff-only and the API checks the role) =====
   Table on the left, "Add equipment" card on the right. Rename is done in the row; Remove asks in a dialog. */
function equipmentPanel(box, items, totalRooms) {
  box.innerHTML = `<div class="fm-eq"><div class="fm-eq-main">
      ${items.length ? `<div class="scroll"><table class="eq-table"><thead><tr><th>Equipment</th><th>Rooms that have it</th><th class="c-act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${items.map(e => `<tr><td class="c-name" data-eq-cell="${e.id}">${esc(e.name)}</td>
        <td><span class="meter u" aria-hidden="true"><span style="width:${totalRooms ? Math.round(100 * e.facilities / totalRooms) : 0}%"></span></span><span class="mono small">${e.facilities} / ${totalRooms} rooms</span></td>
        <td class="c-act"><button class="sm" type="button" data-eq-edit="${e.id}">Rename</button><button class="icon-btn danger-link" type="button" data-eq-del="${e.id}" aria-label="Remove ${esc(e.name)}" title="Remove">${ICON.del}</button></td></tr>`).join("")}
      </tbody></table></div>` : '<div class="empty"><h3>No equipment yet</h3><p class="muted small">Add the first item with the form.</p></div>'}
      <div class="err" id="eq-err" hidden role="alert"></div></div>
    <form id="eqForm" class="panel cream fm-add-card" novalidate><h3>Add equipment</h3>
      <div class="field"><label for="eq-name">Name</label><input type="text" id="eq-name" maxlength="60" placeholder="e.g. Document camera"></div>
      <div class="err" id="eq-add-err" hidden role="alert"></div>
      <button class="primary" type="submit">Add to catalogue</button>
      <p class="muted small">New items show up in the filters at once. Tick them per room with Edit on the Facilities tab.</p></form></div>`;
  const done = text => { options = null; flash = { text }; render(); };
  $("eqForm").onsubmit = async e => {
    e.preventDefault(); $("eq-add-err").hidden = true;
    const r = await call(() => Api.saveEquipment({ name: $("eq-name").value }), x => showErr($("eq-add-err"), x));
    if (r) done(`${r.name} was added to the equipment catalogue.`);
  };
  const find = id => items.find(e => String(e.id) === String(id));
  box.querySelectorAll("[data-eq-edit]").forEach(b => b.onclick = () => {
    const it = find(b.dataset.eqEdit), cell = box.querySelector(`[data-eq-cell="${it.id}"]`);
    if (cell.querySelector("form")) return;
    $("eq-err").hidden = true;
    cell.innerHTML = `<form class="eq-inline" novalidate><input type="text" maxlength="60" value="${esc(it.name)}" aria-label="New name for ${esc(it.name)}"><button class="primary sm" type="submit">Save</button><button class="sm" type="button">Cancel</button></form>`;
    const form = cell.querySelector("form"), input = form.querySelector("input"), cancel = () => { cell.textContent = it.name; b.hidden = false; b.focus(); };
    b.hidden = true; input.focus(); input.select();
    form.querySelector("button[type=button]").onclick = cancel;
    form.onkeydown = e => { if (e.key === "Escape") { e.preventDefault(); cancel(); } };
    form.onsubmit = async e => {
      e.preventDefault();
      if (input.value.trim() === it.name) return cancel();
      const r = await call(() => Api.saveEquipment({ id: it.id, name: input.value }), x => showErr($("eq-err"), x));
      if (r) done(`${it.name} is now called ${r.name}.`);
    };
  });
  box.querySelectorAll("[data-eq-del]").forEach(b => b.onclick = () => {
    const it = find(b.dataset.eqDel);
    openDlg(`<h2>Remove ${esc(it.name)}?</h2>
      ${it.facilities ? `<div class="err">${plural(it.facilities, "room")} still list this item. Removing it from the catalogue also removes it from those rooms.</div>` : '<p class="muted">No room has this item. It will disappear from the filters.</p>'}
      <div class="err" id="y-err" hidden role="alert"></div>
      <div class="actions"><button type="button" id="y-cancel">Keep it</button><button class="danger" type="button" id="y-del">${it.facilities ? `Remove from catalogue and ${plural(it.facilities, "room")}` : "Remove from catalogue"}</button></div>`);
    $("y-cancel").onclick = closeDlg;
    $("y-del").onclick = async () => {
      const r = await call(() => Api.deleteEquipment(it.id, it.facilities > 0), x => showErr($("y-err"), x));
      if (r) { closeDlg(); done(`${r.name} was removed from the catalogue${r.facilities ? ` and from ${plural(r.facilities, "room")}` : ""}.`); }
    };
  });
}
async function deleteFacilityDlg(f) {
  const conflicts = await call(() => Api.futureBookings(f.id)); if (!conflicts) return;
  const admin = me.role === "Admin";
  openDlg(`<h2>Delete ${esc(f.name)}?</h2>${conflicts.length ? `<div class="err">Deletion is blocked. This facility has ${plural(conflicts.length, "future booking")}:</div><ul class="small" style="margin:0;padding-left:18px">${conflicts.map(c => `<li><span class="mono">${esc(c.id)}</span> · ${esc(fmtRange(c.start, c.end))} · ${esc(c.status)} · ${esc(c.user)}</li>`).join("")}</ul>
      <p class="muted small">${admin ? "As an Admin you can force the deletion. The bookings above will be cancelled." : "Only an Admin can force the deletion. Cancel or move these bookings first."}</p>` : `<p class="muted">It has no future bookings. This removes it from the catalogue.</p>`}
    <div class="err" id="x-err" hidden role="alert"></div><div class="actions"><button type="button" id="x-cancel">Keep facility</button>${conflicts.length ? (admin ? `<button class="danger" type="button" id="x-force">Force delete and cancel bookings</button>` : "") : `<button class="danger" type="button" id="x-del">Delete facility</button>`}</div>`);
  $("x-cancel").onclick = closeDlg;
  const doIt = async force => { const r = await call(() => Api.deleteFacility(f.id, force), x => showErr($("x-err"), x)); if (r) { closeDlg(); options = null; flash = { text: `${f.name} was deleted${r.cancelled ? `, ${plural(r.cancelled, "booking")} cancelled` : ""}.` }; render(); } };
  if ($("x-del")) $("x-del").onclick = () => doIt(false);
  if ($("x-force")) $("x-force").onclick = () => doIt(true);
}

/* ===== US2: Users & roles ===== */
async function pageAdmin(el) {
  const users = await call(() => Api.users(), e => { el.innerHTML = `<div class="empty"><h1>${esc(e.message)}</h1></div>`; }); if (!users) return;
  const logs = await call(() => Api.logs()); if (!logs) return;
  el.innerHTML = `<div><span class="eyebrow">User story 2</span><h1>Users &amp; roles</h1><p class="muted">Each user has exactly one role. A change is saved at once and applies from that user's next login.</p></div>
    <div class="scroll"><table><thead><tr><th>Username</th><th>Name</th><th>Email</th><th>Role</th><th>Booking limits</th></tr></thead><tbody>
    ${users.map(u => `<tr><td class="mono">${esc(u.username)}</td><td>${esc(u.name)}</td><td class="small">${esc(u.email)}</td><td><select data-role="${esc(u.username)}" id="role-${esc(u.username)}" aria-label="Role for ${esc(u.name)}"${u.username === me.username ? " disabled" : ""}>${opts(meta.roles, u.role)}</select>${u.username === me.username ? '<div class="muted small">You cannot change your own role.</div>' : ""}</td><td class="small">${u.maxActive} active · ${fmtMinutes(u.maxMinutes)} each</td></tr>`).join("")}
    </tbody></table></div>
    <div class="grid3" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr))">
      <div class="panel"><h2>Audit log</h2><ul class="list">${logs.audit.length ? logs.audit.slice(0, 15).map(a => `<li><div class="l1"><b>${esc(a.action)}</b><span class="muted small mono">${esc(fmtTs(a.ts))}</span></div><div class="small">${esc(a.detail)}</div><div class="muted small">by ${esc(a.user)}</div></li>`).join("") : '<li class="muted">No changes recorded yet.</li>'}</ul></div>
      <div class="panel"><h2>Sign-in log</h2><ul class="list">${logs.loginLog.length ? logs.loginLog.slice(0, 15).map(a => `<li><div class="l1"><span><span class="mono">${esc(a.username)}</span> <span class="pill ${a.ok ? "pass" : "fail"}">${a.ok ? "OK" : "Failed"}</span></span><span class="muted small mono">${esc(fmtTs(a.ts))}</span></div><div class="small muted">${esc(a.detail)}</div></li>`).join("") : '<li class="muted">No sign-ins recorded yet.</li>'}</ul></div></div>`;
  el.querySelectorAll("[data-role]").forEach(s => s.onchange = async () => {
    const u = await call(() => Api.setRole(s.dataset.role, s.value), x => { flash = { kind: "err", text: x.message }; });
    if (u) flash = { text: `${u.name} is now ${u.role}. Saved; it applies from their next login.` };
    if (Api.hasToken()) render();
  });
}

/* Pager under a table that is paged in the browser: "1–10 of 117", rows per page, page numbers, Previous / Next (buttons carry data-p). */
function pagerHtml(st, from, count, total, pages, sizeId) {
  const want = new Set([0, pages - 1, st.page - 1, st.page, st.page + 1].filter(n => n >= 0 && n < pages)), nums = []; let prev = -1;
  for (const n of [...want].sort((x, y) => x - y)) { if (n - prev > 1) nums.push(null); nums.push(n); prev = n; }
  return `<div class="pager fm-pager"><span class="muted small">${from + 1}–${from + count} of ${total}</span>
    <label class="muted small rpp" for="${sizeId}">Rows per page <select id="${sizeId}">${opts(["10", "25", "50"], String(st.size))}</select></label>
    <nav class="pg-nums" aria-label="Pages"><button type="button" class="sm" data-p="${st.page - 1}"${st.page === 0 ? " disabled" : ""}>Previous</button>
      ${nums.map(n => n == null ? '<span class="muted" aria-hidden="true">…</span>' : `<button type="button" class="sm pg"${n === st.page ? ' aria-current="page"' : ""} data-p="${n}" aria-label="Page ${n + 1}">${n + 1}</button>`).join("")}
      <button type="button" class="sm" data-p="${st.page + 1}"${st.page >= pages - 1 ? " disabled" : ""}>Next</button></nav></div>`;
}
/* ===== US10: Occupancy analysis (Admin / Facility Manager) ===== */
let occState = { building: "", type: "", from: "", to: "" }, occTimer = null;
const OCC_REFRESH_MS = 30000;
const occQuery = () => ({ ...occState, tz: new Date().getTimezoneOffset() });
const pctTxt = v => v == null ? "—" : `${v}%`;
const livePill = s => `<span class="pill ${{ Occupied: "over", Free: "active", "Under Maintenance": "maint" }[s]}">${esc(s)}</span>`;
/* Right now: summary chips (also filters), details for the rooms in use or under maintenance, and every room as a small
   tile grouped by block. occUi.live is the chip filter; it survives the 30-second refresh. */
let occUi = { live: "", q: "", flag: "", sort: "utilization", dir: -1, page: 0, size: 10 };
const LIVE_CLS = { Occupied: "occ", Free: "free", "Under Maintenance": "mnt" };
function liveHtml(r) {
  const n = r.now, f = occUi.live, list = n.live.filter(x => !f || x.state === f), busy = list.filter(x => x.state !== "Free");
  const chip = (state, count, label) => `<button type="button" class="live-chip ${LIVE_CLS[state]}" data-live="${state}" aria-pressed="${f === state}"><i aria-hidden="true"></i><b>${count}</b> ${label}</button>`;
  const blocks = new Map(); for (const x of list) { if (!blocks.has(x.building)) blocks.set(x.building, []); blocks.get(x.building).push(x); }
  const tip = x => `${x.name} · ${x.type} · ${x.capacity} seats · ${x.state}${x.state === "Occupied" ? ` until ${fmtTime(x.until)}` : ""}`;
  return `<div class="live-head"><h2>Right now</h2>
      <div class="live-chips" role="group" aria-label="Show only rooms with this status">${chip("Occupied", n.occupied, "occupied")}${chip("Free", n.free, "free")}${chip("Under Maintenance", n.maintenance, "under maintenance")}</div>
      <span class="muted small live-upd">Updated ${esc(fmtTime(n.at))} · refreshes every ${OCC_REFRESH_MS / 1000} s${n.open ? "" : " · outside opening hours"}</span></div>
    ${busy.length ? `<ul class="busy">${busy.map(x => `<li class="${LIVE_CLS[x.state]}"><div class="l1"><b>${esc(x.name)}</b>${livePill(x.state)}</div>
      <div class="muted small">${esc(x.building)} · ${esc(x.type)} · ${x.capacity} seats</div>
      <div class="small">${x.state === "Occupied" ? `${esc(x.purpose)} · until ${esc(fmtTime(x.until))}` : "Closed for maintenance"}</div></li>`).join("")}</ul>` : ""}
    ${list.length ? `<div class="tiles">${[...blocks.keys()].sort((x, y) => x.localeCompare(y)).map(b => `<div class="tile-row"><span class="muted small">${esc(b)}</span>
      <div class="tile-set">${blocks.get(b).map(x => `<span class="tile ${LIVE_CLS[x.state]}" title="${esc(tip(x))}">${esc(String(x.name).split(" ")[0])}<span class="sr-only">, ${esc(x.state)}</span></span>`).join("")}</div></div>`).join("")}</div>
      <div class="legend small"><span><i class="tile-key free"></i>Free</span><span><i class="tile-key occ"></i>Occupied</span><span><i class="tile-key mnt"></i>Maintenance</span><span class="muted">Hover a room for its type and seats.</span></div>`
      : `<p class="muted">No rooms ${f ? "with this status" : "match the filters"}.</p>`}`;
}
/* Heat-map coloured relative to the busiest cell of the period (not 0–100 %), so a pattern shows even when utilisation is low. */
function occHeatHtml(r, naTip, noPeak) {
  const max = Math.max(0, ...r.heatmap.flatMap(d => d.hours.map(h => h.utilization || 0)));
  const shade = u => u == null ? ' class="na"' : ` style="background:color-mix(in srgb,var(--bar) ${max > 0 ? Math.round(6 + 94 * u / max) : 0}%,var(--surface-soft))"`;
  return `<div class="heat-wrap"><table class="heat occ-heat"><caption class="sr-only">Utilisation by day of week and hour</caption>
    <thead><tr><th scope="col"><span class="sr-only">Day</span></th>${r.hours.map(h => `<th scope="col">${pad(h.hour)}</th>`).join("")}</tr></thead>
    <tbody>${r.heatmap.map(d => `<tr><th scope="row">${d.day}</th>${d.hours.map(h => `<td${shade(h.utilization)} title="${h.utilization == null && naTip ? `${d.day} ${pad(h.hour)}:00 — ${naTip}` : `${d.day} ${pad(h.hour)}:00 — ${pctTxt(h.utilization)} · ${h.bookedHours} of ${h.availableHours} room-hours`}"><span class="sr-only">${pctTxt(h.utilization)}</span></td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <div class="heat-foot"><span class="muted small">${noPeak ? (naTip ? "Hatched cells: no opening hours in this period" : "") : `Peak hour: ${pad(r.peakHour.hour)}:00 (${r.peakHour.utilization}%)`}</span>
      <span class="heat-key small muted" aria-label="Colour scale from 0% to ${max}%">0%<i></i>${max}%</span></div>`;
}
async function pageOccupancy(el) {
  clearInterval(occTimer);
  const o = await getOptions(); if (!o) return;
  let r = await call(() => Api.occupancy(occQuery()), e => { flash = { kind: "err", text: e.message }; });
  if (!r && Api.hasToken()) { occState = { building: "", type: "", from: "", to: "" }; r = await call(() => Api.occupancy(occQuery())); }
  if (!r) return;
  occState.from = r.from; occState.to = r.to;
  const O = r.overall, T = r.thresholds, used = r.rooms.filter(x => x.utilization != null && x.flag !== "maintenance");
  const byU = [...used].sort((x, y) => y.utilization - x.utilization), hi = byU[0], lo = byU[byU.length - 1];
  const range = `${esc(fmtDay(r.from + "T12:00"))} – ${esc(fmtDay(r.to + "T12:00"))}`;
  const kpi = (cls, num, label, sub) => `<div class="kpi ${cls}"><b>${num}</b><span class="k-l">${label}</span><span class="muted small">${sub}</span></div>`;
  const maxB = Math.max(0, ...r.buildings.map(x => x.utilization || 0));
  const today = new Date(), back = n => dateVal(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));
  el.innerHTML = `<div class="occ-head"><h1>Occupancy analysis</h1>
      <p class="muted">Utilisation of approved bookings, weekdays ${pad(r.openHours[0])}:00–${pad(r.openHours[1])}:00.</p>
      <details class="how"><summary>How is this calculated?</summary><p class="muted small">Utilisation = hours of confirmed (approved) bookings ÷ available hours (weekdays ${pad(r.openHours[0])}:00–${pad(r.openHours[1])}:00, minus maintenance periods). Cancelled, pending and rejected requests do not count. Rooms below ${T.under}% are under-used; ${T.over}% or more is over-used. Rooms currently under maintenance are left out of the totals, the heat-map and the under/over-used counts.</p></details></div>
    <form id="oForm" class="filters occ-bar" novalidate>
      <div class="field"><label for="o-bld">Building</label><select id="o-bld">${opts(o.buildings, occState.building, "All buildings")}</select></div>
      <div class="field"><label for="o-type">Facility type</label><select id="o-type">${opts(meta.types, occState.type, "All types")}</select></div>
      <div class="field f-date"><label for="o-from">From</label><input type="date" id="o-from" value="${esc(r.from)}"></div>
      <div class="field f-date"><label for="o-to">To</label><input type="date" id="o-to" value="${esc(r.to)}"></div>
      <button class="primary" type="submit">Show</button>
      <div class="occ-presets" role="group" aria-label="Quick ranges"><button type="button" class="sm" data-days="6">Last 7 days</button><button type="button" class="sm" data-days="29">Last 30 days</button></div>
      <div class="occ-csv" role="group" aria-label="Export and share this report"><button type="button" id="o-csv">Export CSV</button><button type="button" id="o-pdf">Export PDF</button><button type="button" id="o-link">Copy link</button></div>
    </form>
    <div class="occ-kpis">
      ${kpi("k-main", pctTxt(O.utilization), "Utilisation", range + (hi ? `<br>Highest: ${esc(hi.name)} ${pctTxt(hi.utilization)} · lowest: ${esc(lo.name)} ${pctTxt(lo.utilization)}` : ""))}
      ${kpi("k-hours", `${O.bookedHours} h`, "Booked", `of ${O.availableHours} h available`)}
      ${kpi("k-under", O.under, "Under-used rooms", `below ${T.under}% · of ${plural(r.rooms.length, "room")}`)}
      ${kpi("k-over", O.over, "Over-used rooms", `${T.over}% or more · of ${plural(r.rooms.length, "room")}`)}</div>
    <div class="occ-two">
      <div class="panel"><h2>Heat-map: day of week × hour</h2>${occHeatHtml(r)}</div>
      <div class="panel"><h2>By building</h2>${r.buildings.length ? `<ul class="hbars occ-bld">${r.buildings.map(x => `<li><span>${esc(x.building)}</span><span class="track"><i style="width:${maxB > 0 ? (x.utilization || 0) / maxB * 100 : 0}%"></i>${maxB >= T.under ? `<em style="left:${T.under / maxB * 100}%" title="Under-used below ${T.under}%"></em>` : ""}</span><b>${x.utilization}%</b></li>`).join("")}</ul>
        <p class="muted small">Bars are relative to the busiest building${maxB >= T.under ? `; the line marks the ${T.under}% under-used threshold` : ""}.</p>` : '<p class="muted">No rooms match the filters.</p>'}</div>
    </div>
    <div class="panel occ-live" id="o-live" aria-live="polite">${liveHtml(r)}</div>
    <div class="panel"><div class="between occ-rooms-head"><h2>By room</h2>
        <form class="filters occ-tools" id="or-tools" role="search" aria-label="Filter rooms" novalidate>
          <div class="field"><label for="or-q" class="sr-only">Search rooms</label><input type="search" id="or-q" value="${esc(occUi.q)}" placeholder="Search room"></div>
          <div class="field"><label for="or-flag" class="sr-only">Flag</label><select id="or-flag">${opts([["", "All flags"], ["under", "Under-used"], ["normal", "Normal"], ["over", "Over-used"], ["maintenance", "Maintenance"]], occUi.flag)}</select></div>
          <span class="muted small" id="or-count" aria-live="polite"></span></form></div>
      <div id="or-list" class="fm-list"></div></div>`;
  /* By room: search, flag filter, sorting and paging in the browser (the rows are already loaded). */
  const maxR = Math.max(0, ...r.rooms.map(x => x.utilization || 0)), st = occUi;
  const SORTS = { capacity: "Seats", bookings: "Bookings", hours: "Booked h", utilization: "Utilisation" };
  const th = (k, cls) => `<th${cls ? ` class="${cls}"` : ""} aria-sort="${st.sort === k ? (st.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="th-sort" data-sort="${k}">${SORTS[k]}<span aria-hidden="true">${st.sort === k ? (st.dir > 0 ? "▲" : "▼") : "↕"}</span></button></th>`;
  const flag = f => `<span class="pill ${{ under: "under", over: "over", maintenance: "maint" }[f] || "normal"}">${{ under: "Under-used", over: "Over-used", maintenance: "Maintenance" }[f] || "Normal"}</span>`;
  const drawRooms = () => {
    const q = st.q.trim().toLowerCase();
    let rows = r.rooms.filter(x => (!st.flag || (x.flag || "normal") === st.flag) && (!q || [x.name, x.building, x.type].some(v => String(v).toLowerCase().includes(q))));
    if (st.sort) rows = [...rows].sort((x, y) => st.dir * ((x[st.sort] == null ? -1 : x[st.sort]) - (y[st.sort] == null ? -1 : y[st.sort])));
    $("or-count").textContent = plural(rows.length, "room");
    const box = $("or-list");
    if (!rows.length) { box.innerHTML = `<div class="empty"><h3>No rooms match these filters</h3><div><button type="button" id="or-clear">Clear filters</button></div></div>`; $("or-clear").onclick = () => { st.q = ""; st.flag = ""; $("or-q").value = ""; $("or-flag").value = ""; drawRooms(); }; return; }
    const pages = Math.ceil(rows.length / st.size); st.page = Math.max(0, Math.min(st.page, pages - 1));
    const from = st.page * st.size, shown = rows.slice(from, from + st.size);
    box.innerHTML = `<div class="scroll fm-table occ-table"><table class="nopage"><thead><tr><th class="c-name">Room</th><th>Building</th><th>Type</th>${th("capacity", "c-num")}${th("bookings", "c-num")}${th("hours", "c-num")}<th class="c-num">Available h</th>${th("utilization")}<th>Flag</th></tr></thead><tbody>
      ${shown.map(x => `<tr><td class="c-name">${esc(x.name)}</td><td>${esc(x.building)}</td><td>${esc(x.type)}</td><td class="c-num">${x.capacity}</td><td class="c-num">${x.bookings}</td><td class="c-num">${x.hours}</td><td class="c-num">${x.availableHours}</td>
        <td class="c-util"><span class="meter u" aria-hidden="true"><span style="width:${maxR > 0 ? (x.utilization || 0) / maxR * 100 : 0}%"></span></span>${pctTxt(x.utilization)}</td><td>${flag(x.flag)}</td></tr>`).join("")}
      </tbody></table></div>${pagerHtml(st, from, shown.length, rows.length, pages, "or-size")}`;
    box.querySelectorAll("[data-sort]").forEach(b => b.onclick = () => { const k = b.dataset.sort; if (st.sort === k) st.dir = -st.dir; else { st.sort = k; st.dir = -1; } st.page = 0; drawRooms(); const again = box.querySelector(`[data-sort="${k}"]`); if (again) again.focus(); });
    box.querySelectorAll("[data-p]").forEach(b => b.onclick = () => { st.page = Number(b.dataset.p); drawRooms(); });
    $("or-size").onchange = e => { st.size = Number(e.target.value); st.page = 0; drawRooms(); $("or-size").focus(); };
  };
  $("or-tools").onsubmit = e => e.preventDefault();
  $("or-tools").oninput = () => { st.q = $("or-q").value; st.flag = $("or-flag").value; st.page = 0; drawRooms(); };
  drawRooms();
  /* The table header sticks below the top bar and the sticky filter bar. */
  const setTop = () => el.style.setProperty("--occ-top", (68 + $("oForm").offsetHeight) + "px"); setTop();
  /* Right now: the chips filter the rooms; the last data is kept so a click redraws without a request. */
  let live = r;
  $("o-live").onclick = e => { const b = e.target.closest("[data-live]"); if (!b) return; occUi.live = occUi.live === b.dataset.live ? "" : b.dataset.live; $("o-live").innerHTML = liveHtml(live); const again = $("o-live").querySelector(`[data-live="${b.dataset.live}"]`); if (again) again.focus(); };
  el.querySelectorAll("[data-days]").forEach(b => b.onclick = () => { $("o-from").value = back(Number(b.dataset.days)); $("o-to").value = dateVal(today); $("oForm").requestSubmit(); });
  $("oForm").onsubmit = e => {
    e.preventDefault();
    occState = { building: $("o-bld").value, type: $("o-type").value, from: $("o-from").value, to: $("o-to").value };
    render();
  };
  /* US19: the files and the link use the filters as they are in the form */
  const filters = () => ({ building: $("o-bld").value, type: $("o-type").value, from: $("o-from").value, to: $("o-to").value });
  $("o-csv").onclick = e => exportReport(e.currentTarget, "occupancy", "csv", filters());
  $("o-pdf").onclick = e => exportReport(e.currentTarget, "occupancy", "pdf", filters());
  $("o-link").onclick = () => copyReportLink("occupancy", filters(), STAFF_ONLY);
  /* Live view: poll while this page is open, so a booking approved elsewhere shows up without a reload. */
  occTimer = setInterval(async () => {
    if (route !== "occupancy" || !document.body.contains(el) || !$("o-live")) { clearInterval(occTimer); return; }
    const x = await call(() => Api.occupancy(occQuery()), () => {});
    if (x && $("o-live")) { live = x; $("o-live").innerHTML = liveHtml(x); }
  }, OCC_REFRESH_MS);
}

/* ===== US15: Admin analytics dashboard (Admin / Facility Manager) ===== */
let anState = { preset: "month", from: "", to: "" };
const AN_PRESETS = [["month", "This month"], ["prev", "Previous month"], ["week", "Last 7 days"], ["custom", "Custom"]];
/* The local dates of a preset. "This month" runs from the 1st to today. */
function anRange(st) {
  const t = new Date(), y = t.getFullYear(), m = t.getMonth();
  if (st.preset === "prev") return { from: dateVal(new Date(y, m - 1, 1)), to: dateVal(new Date(y, m, 0)) };
  if (st.preset === "week") return { from: dateVal(new Date(y, m, t.getDate() - 6)), to: dateVal(t) };
  if (st.preset === "custom" && st.from && st.to) return { from: st.from, to: st.to };
  return { from: dateVal(new Date(y, m, 1)), to: dateVal(t) };
}
const dayLabel = s => fmtDay(s + "T12:00");
/* vertical bars: cols = [{ label, title, peak, bars: [{ value, text, cls }] }], scaled to max */
const vbars = (cols, max, label) => `<div class="vbars" role="img" aria-label="${esc(label)}">${cols.map(c => `<div class="col${c.peak ? " peak" : ""}" title="${esc(c.title || "")}">
    <div class="bars">${c.bars.map(b => `<span class="b"><em>${esc(b.text)}</em><i class="${b.cls || ""}" style="height:${max > 0 ? Math.max(0, Math.min(100, b.value / max * 100)) : 0}%"></i></span>`).join("")}</div>
    <span class="x">${esc(c.label)}</span></div>`).join("")}</div>`;
/* The page is split into tabs (Overview · Rooms · Peak hours · Forecast · Feedback); the open tab is kept in the URL (?tab=rooms).
   One request loads the whole period; switching tabs only redraws. */
const AN_TABS = [["overview", "Overview"], ["rooms", "Rooms"], ["peak", "Peak hours"], ["forecast", "Forecast"], ["feedback", "Feedback"]];
const anTab = () => { const t = new URLSearchParams(location.search).get("tab"); return AN_TABS.some(x => x[0] === t) ? t : "overview"; };
const nfmt = n => Number(n).toLocaleString("en-US");
const infoTip = text => `<details class="how pop tip"><summary aria-label="What this shows"></summary><div class="pop-body small"><p>${text}</p></div></details>`;
/* Hourly bars: one decimal on the labels, the peak hour in a darker shade with a "Peak" label; small = preview without the labels. */
function hourChart(r, small) {
  const max = Math.max(0, ...r.hours.map(h => h.utilization));
  return `<div class="hchart${small ? " sm" : ""}" role="img" aria-label="Share of room-hours booked in each opening hour">${r.hours.map(h => { const peak = r.peakHour && h.hour === r.peakHour.hour;
    return `<div class="hc-col${peak ? " peak" : ""}" title="${pad(h.hour)}:00–${pad(h.hour + 1)}:00 · ${h.utilization}% of room-hours · ${plural(h.requests, "request")} start">
      <span class="hc-v">${peak ? "<em>Peak</em>" : ""}<span>${Number(h.utilization).toFixed(1)}%</span></span><span class="hc-bar"><i style="height:${max > 0 ? Math.max(1, h.utilization / max * 100) : 0}%"></i></span><span class="hc-x">${pad(h.hour)}</span></div>`; }).join("")}</div>`;
}
async function pageAnalytics(el) {
  const range = anRange(anState);
  const r = await call(() => Api.analytics({ ...range, tz: new Date().getTimezoneOffset() }), e => {
    el.innerHTML = `<div class="empty"><h1>${esc(e.code === "ACCESS_DENIED" ? "Access Denied" : e.message)}</h1><div><button type="button" class="primary" id="an-back">${e.code === "ACCESS_DENIED" ? "Back to dashboard" : "Show this month"}</button></div></div>`;
    $("an-back").onclick = () => { if (e.code === "ACCESS_DENIED") go("dashboard"); else { anState = { preset: "month", from: "", to: "" }; render(); } };
  });
  if (!r) return;
  const K = r.kpis, B = K.bookings, F = r.forecast, FB = r.feedback, custom = anState.preset === "custom";
  const compared = F.weeks.filter(w => w.status === "compared"), maxFc = Math.max(0, ...compared.map(w => Math.max(w.forecast, w.actual)));
  const maxReq = Math.max(0, ...r.topRooms.map(x => x.requests)), maxFb = Math.max(0, ...FB.distribution.map(x => x.count)), avgOf = x => x.count ? x.average.toFixed(1) : "—";
  const count = { rooms: r.topRooms.length || "–", peak: r.peakHour ? "" : "–", forecast: F.sufficient ? "" : "–", feedback: FB.count || "–" };
  el.innerHTML = `<div class="an">
    <div class="an-head"><h1>Analytics</h1>
      <div class="an-period"><div class="seg" role="group" aria-label="Period">${AN_PRESETS.map(([k, l]) => `<button type="button" class="sm" data-preset="${k}" aria-pressed="${anState.preset === k}">${l}</button>`).join("")}</div>
        <span class="muted small">${esc(fmtSpan(r.from, r.to))} · ${r.openDays} opening ${r.openDays === 1 ? "day" : "days"}</span></div>
      <div class="an-export" role="group" aria-label="Export and share this report"><button type="button" class="sm" id="an-csv">Export CSV</button><button type="button" class="sm" id="an-pdf">Export PDF</button><button type="button" class="sm" id="an-link">Copy link</button></div>
      <span class="fc-demo" id="fc-demo"></span></div>
    <form id="anForm" class="filters an-custom" novalidate${custom ? "" : " hidden"}>
      <div class="field"><label for="an-from">From</label><input type="date" id="an-from" value="${esc(r.from)}"></div>
      <div class="field"><label for="an-to">To</label><input type="date" id="an-to" value="${esc(r.to)}"></div>
      <button class="primary" type="submit">Apply</button></form>
    <div class="err" id="an-err" hidden role="alert"></div>
    <div class="fm-tabs an-tabs" role="tablist" aria-label="Analytics sections" id="an-tabs"></div>
    <div role="tabpanel" id="an-panel" class="an-panel" tabindex="-1"></div></div>`;
  const demoBox = $("demoTools"); if (demoBox) { demoBox.classList.add("pop"); $("fc-demo").append(demoBox); }
  /* Ranked list; rooms with the same number of requests share a rank. */
  const ranked = (() => { let rank = 0, prev = null; return r.topRooms.map((x, i) => { if (x.requests !== prev) { rank = i + 1; prev = x.requests; } return { ...x, rank }; }); })();
  const roomList = rows => `<ol class="rank-list">${rows.map(x => `<li title="${esc(x.name)}: ${plural(x.requests, "request")}, ${x.approved} approved, ${x.hours} h">
      <span class="rk">${x.rank}</span><span class="rn"><b>${esc(x.name)}</b><span class="tag">${esc(x.building || "removed")}</span></span>
      <span class="track"><i style="width:${maxReq ? x.requests / maxReq * 100 : 0}%"></i></span><span class="rc">${x.requests}</span></li>`).join("")}</ol>`;
  const head = (title, tip, action) => `<div class="an-card-head"><h2>${title}</h2>${tip ? infoTip(tip) : ""}${action || ""}</div>`;
  const tabLink = (k, label) => `<button type="button" class="link small an-more" data-tab="${k}">${label}</button>`;
  const drillLink = (k, label) => `<a href="#${k}" data-drill="${k}" class="small an-more">${label}</a>`;
  const prevBtn = anState.preset === "prev" ? "" : `<div><button type="button" class="sm" data-prev>View previous month</button></div>`;
  const emptyBox = (title, hint, btn) => `<div class="an-empty"><b>${title}</b>${hint ? `<span class="muted small">${hint}</span>` : ""}${btn || ""}</div>`;
  const peakLine = () => `<p class="muted small">Busiest: ${pad(r.peakHour.hour)}:00–${pad(r.peakHour.hour + 1)}:00${r.peakRequests ? ` · most requests start at ${pad(r.peakRequests.hour)}:00` : ""}</p>`;
  const parts = [["approved", B.approved], ["pending", B.pending], ["rejected", B.rejected], ["cancelled", B.cancelled]].filter(x => x[1] > 0);
  const kpiCard = (to, label, value, sub, cls, extra) => `<a class="an-kpi" href="#${to}" data-drill="${to}"><span class="k-l">${label}</span><b${cls ? ` class="${cls}"` : ""}>${value}</b>${extra || ""}<span class="muted small">${sub}</span></a>`;
  const TABS = {
    overview: () => `<div class="an-kpis">
        ${kpiCard("occupancy", "Utilisation", `${K.utilization}%`, `${nfmt(K.bookedHours)} of ${nfmt(K.availableHours)} room-hours`)}
        ${kpiCard("approvals", "Pending approvals", nfmt(K.pending.total), `${K.pending.inPeriod} in this period`, K.pending.total > 0 ? "warn-n" : "")}
        ${kpiCard("requests", "Bookings", nfmt(B.total), parts.length ? parts.map(x => `${x[1]} ${x[0]}`).join(" · ") : "None in this period", "", B.total ? `<span class="stack-bar" aria-hidden="true">${parts.map(x => `<i class="${x[0]}" style="flex:${x[1]}"></i>`).join("")}</span>` : "")}
        ${kpiCard("forecast", "Forecast accuracy", F.sufficient ? `${F.accuracy}%` : "—", F.sufficient ? `${plural(F.compared, "week")} compared · average error ${F.error}%` : "Not enough data yet")}</div>
      <div class="an-two">
        <div class="panel">${head("Most requested rooms", "", r.topRooms.length > 5 ? tabLink("rooms", "See all") : "")}${r.topRooms.length ? roomList(ranked.slice(0, 5)) : emptyBox("No room was requested in this period")}</div>
        <div class="panel">${head("Busiest hours", "", r.peakHour ? tabLink("peak", "See details") : "")}${r.peakHour ? hourChart(r, true) + peakLine() : emptyBox("No confirmed bookings in this period")}</div>
      </div>`,
    rooms: () => `<div class="panel an-narrow">${head("Most requested rooms", "Booking requests that start in the period, all except cancelled ones. The top 10 rooms are listed; rooms with the same number of requests share a rank.", drillLink("occupancy", "Details"))}
        ${r.topRooms.length ? roomList(ranked) : emptyBox("No room was requested in this period", "Requests show up here as soon as bookings start in the period.", prevBtn)}</div>`,
    peak: () => r.peakHour ? `<div class="an-two">
        <div class="panel">${head("Busiest hours", "Share of room-hours booked in each opening hour (confirmed bookings). Hover a bar for the number of requests that start in that hour.", drillLink("occupancy", "Details"))}${hourChart(r)}${peakLine()}</div>
        <div class="panel">${head("Weekday × hour", "Booked ÷ available room-hours for each weekday and opening hour. The colours are relative to the busiest cell of the period.")}${occHeatHtml(r, "No opening hours in this period", true)}</div></div>`
      : `<div class="panel an-narrow">${head("Busiest hours")}${emptyBox("No confirmed bookings in this period", "There is no peak hour to show yet.", prevBtn)}</div>`,
    forecast: () => `<div class="panel">${head("Forecast vs actual", `Requested room-hours per week: what the demand forecast predicted one week ahead, against what was actually requested. Accuracy = 100% − (total absolute difference ÷ total actual hours) over the compared weeks. A week is compared once it is over and at least ${F.method.minHistoryWeeks} of the ${F.method.historyWeeks} weeks before it have bookings.`, drillLink("forecast", "Details"))}
        ${F.sufficient ? `<div class="an-fc"><div><div class="legend"><span><i class="fc"></i>Forecast</span><span><i></i>Actual</span></div>
          ${vbars(compared.map(w => ({ label: dayLabel(w.start).replace(/^\w+ /, ""), title: `Week of ${dayLabel(w.start)} (${w.kind}): forecast ${w.forecast} h (80% range ${w.low}–${w.high} h), actual ${w.actual} h`,
            bars: [{ value: w.forecast, text: Math.round(w.forecast), cls: "fc" }, { value: w.actual, text: Math.round(w.actual) }] })), maxFc, "Forecast and actual room-hours per week")}
          <p class="muted small">Accuracy <b>${F.accuracy}%</b> · average bias ${F.bias > 0 ? "+" : ""}${F.bias}% · ${F.withinRange} of ${F.compared} weeks inside the 80% range</p></div>
          <div class="scroll"><table class="nopage an-table"><thead><tr><th>Week</th><th>Calendar</th><th class="c-num">Forecast (h)</th><th class="c-num">Actual (h)</th><th class="c-num">Difference</th><th>In range</th></tr></thead><tbody>
          ${F.weeks.map(w => w.status === "compared" ? `<tr><td style="font-weight:600">${esc(fmtSpan(w.start, w.end))}</td><td>${esc(w.kind)}</td><td class="c-num">${w.forecast}</td><td class="c-num">${w.actual}</td><td class="c-num">${w.error > 0 ? "+" : ""}${w.error} h${w.errorPct == null ? "" : ` (${w.errorPct > 0 ? "+" : ""}${w.errorPct}%)`}</td><td>${w.withinRange ? '<span class="pill approved">Yes</span>' : '<span class="pill fail">No</span>'}</td></tr>`
            : `<tr><td style="font-weight:600">${esc(fmtSpan(w.start, w.end))}</td><td colspan="5" class="muted">${w.status === "open" ? "Not finished yet" : `Not enough history (${w.historyWeeks} of ${F.method.historyWeeks} weeks have bookings)`}</td></tr>`).join("")}
          </tbody></table></div></div>`
        : emptyBox(F.open && !F.insufficient ? "Not enough data yet — this period hasn't finished." : "Not enough data yet — no week of this period can be compared.", "No figures are shown rather than estimated ones.", prevBtn)}</div>`,
    feedback: () => `<div class="panel an-narrow">${head("User feedback", "Ratings that users left in the period for completed bookings and for recommendation lists (1–5 stars).", FB.count ? `<button type="button" class="sm an-more" id="an-fb">Ratings and comments</button>` : "")}
        ${FB.count ? `<div class="fb-grid"><div class="stack" style="gap:12px"><div class="fb-score"><b>${FB.average.toFixed(1)}</b>${stars(Math.round(FB.average))}<span class="muted small">${plural(FB.count, "rating")}</span></div>
            <dl class="an-split"><div><dt>Bookings</dt><dd>${avgOf(FB.bookings)} <span class="muted small">(${FB.bookings.count})</span></dd></div><div><dt>Recommendations</dt><dd>${avgOf(FB.recommendations)} <span class="muted small">(${FB.recommendations.count})</span></dd></div><div><dt>With a comment</dt><dd>${FB.comments}</dd></div></dl></div>
          <ol class="hbars stars-dist" aria-label="Number of ratings per star">${FB.distribution.slice().reverse().map(x => `<li><span>${plural(x.stars, "star")}</span><span class="track"><i style="width:${maxFb ? x.count / maxFb * 100 : 0}%"></i></span><b>${x.count}</b></li>`).join("")}</ol></div>`
        : emptyBox("No ratings in this period", "Users can rate a booking once it has taken place.", prevBtn)}</div>`
  };
  const drawTab = focus => {
    const tab = anTab();
    $("an-tabs").innerHTML = AN_TABS.map(([k, l]) => `<button type="button" role="tab" id="an-tab-${k}" data-tab="${k}" aria-selected="${tab === k}" aria-controls="an-panel" tabindex="${tab === k ? 0 : -1}">${l}${count[k] ? `<span class="n" ${count[k] === "–" ? 'aria-label="no data"' : ""}>${count[k]}</span>` : ""}</button>`).join("");
    const panel = $("an-panel"); panel.setAttribute("aria-labelledby", "an-tab-" + tab);
    panel.innerHTML = (B.total === 0 && tab === "overview" ? `<p class="muted small">No bookings start in this period.</p>` : "") + TABS[tab]();
    el.querySelectorAll("#an-tabs [role=tab]").forEach(b => { b.onclick = () => setTab(b.dataset.tab, true);
      b.onkeydown = e => { if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return; e.preventDefault(); const i = AN_TABS.findIndex(x => x[0] === tab), n = AN_TABS.length; setTab(AN_TABS[(i + (e.key === "ArrowRight" ? 1 : n - 1)) % n][0], true); }; });
    panel.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => setTab(b.dataset.tab, true));
    panel.querySelectorAll("[data-prev]").forEach(b => b.onclick = () => { anState = { preset: "prev", from: "", to: "" }; render(); });
    /* Drill-down: the occupancy page opens on the same period. */
    panel.querySelectorAll("[data-drill]").forEach(a => a.onclick = e => { e.preventDefault(); if (a.dataset.drill === "occupancy") occState = { building: "", type: "", from: r.from, to: r.to }; go(a.dataset.drill); });
    if ($("an-fb")) $("an-fb").onclick = () => feedbackDlg(r.from, r.to);
    if (focus) { const t = $("an-tab-" + tab); if (t) t.focus(); }
  };
  const setTab = (k, focus) => { if (k !== anTab()) { try { history.pushState(null, "", location.pathname + (k === "overview" ? "" : "?tab=" + k) + "#analytics"); } catch (e) {} } drawTab(focus); window.scrollTo(0, 0); };
  drawTab(false);
  /* US19: the files hold the figures of the period on screen */
  $("an-csv").onclick = e => exportReport(e.currentTarget, "analytics", "csv", { from: r.from, to: r.to });
  $("an-pdf").onclick = e => exportReport(e.currentTarget, "analytics", "pdf", { from: r.from, to: r.to });
  $("an-link").onclick = () => copyReportLink("analytics", { from: r.from, to: r.to }, STAFF_ONLY);
  el.querySelectorAll("[data-preset]").forEach(b => b.onclick = () => {
    anState.preset = b.dataset.preset;
    if (anState.preset === "custom") { anState.from = r.from; anState.to = r.to; }
    render();
  });
  $("anForm").onsubmit = e => {
    e.preventDefault();
    const from = $("an-from").value, to = $("an-to").value;
    if (!from || !to) { showErr($("an-err"), "Choose both a start and an end date."); return; }
    if (to < from) { showErr($("an-err"), "The end date must be on or after the start date."); return; }
    anState = { preset: "custom", from, to }; render();
  };
}

/* US18: the detail view behind the dashboard figures: every rating with its comment, and the average per room. Staff only. */
async function feedbackDlg(from, to) {
  const r = await call(() => Api.feedback({ from, to, tz: new Date().getTimezoneOffset() }), e => { flash = { kind: "err", text: e.message }; renderFlash(); }); if (!r) return;
  openDlg(`<div><span class="eyebrow">User feedback · ${esc(dayLabel(from))} – ${esc(dayLabel(to))}</span><h2>${plural(r.items.length, "rating")}</h2></div>
    ${r.rooms.length ? `<div><h3>Average per room</h3><div class="tags" style="margin-top:8px">${r.rooms.map(x => `<span class="tag">${esc(x.name)} · ${x.average.toFixed(1)} (${x.count})</span>`).join("")}</div></div>` : ""}
    ${r.items.length ? `<div class="scroll" style="max-height:50vh;overflow-y:auto"><table style="min-width:640px"><thead><tr><th>When</th><th>User</th><th>Rated</th><th>Rating</th><th>Comment</th></tr></thead><tbody>
      ${r.items.map(x => `<tr><td>${esc(fmtTs(x.createdAt))}</td><td>${esc(x.userName)}</td>
        <td>${x.kind === "booking" ? `<span class="mono">${esc(x.bookingId)}</span> · ${esc(x.room)}<div class="muted small">${esc(x.purpose)} · ${esc(fmtRange(x.start, x.end))}</div>` : `Recommendation #${x.recommendationId}<div class="muted small">${esc(x.detail || "")}</div>`}</td>
        <td>${stars(x.rating)}</td><td>${x.comment ? esc(x.comment) : "<span class=\"muted\">No comment</span>"}</td></tr>`).join("")}
      </tbody></table></div>` : "<p class=\"muted\">No ratings in this period.</p>"}
    <div class="actions"><button type="button" id="fb-close">Close</button></div>`, true);
  $("fb-close").onclick = closeDlg;
}

/* ===== US9: Demand forecast (Admin / Facility Manager) =====
   A one-screen page that shows one number and one short label per element: three KPIs, a type switch and a three-column
   room table. Everything else (range, hours, history) is in the details panel that opens when a row is clicked.
   Only the room table scrolls; below 1024px the page scrolls normally (see .fc in styles.css). */
let fcState = { week: 0, building: "", type: "", flagged: false };
let fcUi = { q: "", sort: "util", dir: -1, open: null, page: 0, per: 10 };
let fcResize = null; // ResizeObserver of the room table (rows per page follow the card height)
const FC_ROW = 40;   // fixed row height in px, so the rows-per-page maths is exact
const FC_TYPE = { Classroom: "Classrooms", "Conference Room": "Conference", Laboratory: "Labs" };
const FC_STATUS = { under: ["low", "Low"], over: ["high", "High"], "": ["ok", "OK"] };
/* Forecast interval on a 0–100 % track: shaded band = prediction interval, dot = point forecast, ticks = the two flag thresholds. */
const fcRange = (c, T, band) => { const lo = Math.min(100, c.lowUtilization), hi = Math.min(100, c.highUtilization), at = Math.min(100, c.utilization);
  return `<span class="rbar" title="Predicted ${c.utilization}% · ${band} range ${c.lowUtilization}–${c.highUtilization}%" aria-hidden="true"><i class="tk" style="left:${T.under}%"></i><i class="tk" style="left:${T.over}%"></i><i class="band" style="left:${lo}%;width:${Math.max(1, hi - lo)}%"></i><b style="left:${at}%"></b></span>`; };
/* Popovers (<details class="pop">) close on a click outside and on Escape. */
document.addEventListener("click", e => document.querySelectorAll("details.pop[open]").forEach(d => { if (!d.contains(e.target)) d.open = false; }));
document.addEventListener("keydown", e => { if (e.key === "Escape") document.querySelectorAll("details.pop[open]").forEach(d => { d.open = false; d.querySelector("summary").focus(); }); });
async function pageForecast(el) {
  const r = await call(() => Api.forecast({ weeks: 8, tz: new Date().getTimezoneOffset() }), e => { el.innerHTML = `<div class="empty"><h1>${esc(e.message)}</h1></div>`; }); if (!r) return;
  const T = r.method.thresholds, band = r.method.band;
  if (fcState.week >= r.weeks.length) fcState.week = 0;
  if (fcState.type && !r.types.some(t => t.type === fcState.type)) fcState.type = "";
  const buildings = [...new Set(r.rooms.map(x => x.building))].sort();
  el.classList.add("one-screen");
  el.innerHTML = `<div class="fc fc2">
    <div class="fc-head"><div class="an-card-head"><h1>Demand forecast</h1><details class="how pop tip"><summary aria-label="How is this calculated?"></summary><div class="pop-body small">
        <p>Predicted utilisation per room for the next ${r.weeks.length} weeks (weekdays ${pad(r.method.openHours[0])}:00–${pad(r.method.openHours[1])}:00, 60 h per room per week).</p>
        <p>Based on the last ${r.method.historyWeeks} weeks of requests, adjusted for the academic calendar (teaching, exams, breaks) and enrollment.</p>
        <p>The range is the ${band} prediction interval. Rooms predicted below ${T.under}% are flagged as under-used, above ${T.over}% as over-used.</p></div></details></div>
      <span class="fc-demo" id="fc-demo"></span></div>
    <form id="fcForm" class="filters fc-bar" novalidate>
      <div class="field fc-week"><label for="fc-week">Week</label><select id="fc-week">${opts(r.weeks.map((w, i) => [i, fmtSpan(w.start, w.end)]), fcState.week)}</select><span class="tag" id="fc-kind"></span></div>
      <div class="field"><label for="fc-bld">Building</label><select id="fc-bld">${opts(buildings, fcState.building, "All buildings")}</select></div>
      <label class="switch"><input type="checkbox" id="fc-flag" role="switch"${fcState.flagged ? " checked" : ""}><i aria-hidden="true"></i>Flagged rooms only</label>
    </form>
    <div class="fc-kpis fc-kpis3" id="fc-kpis"></div>
    <div class="panel fc-rooms"><div class="fc-rooms-head"><div class="seg fc-seg" role="group" aria-label="Room type" id="fc-seg"></div><span class="muted small" id="fc-count" aria-live="polite"></span>
        <input type="search" id="fc-q" value="${esc(fcUi.q)}" placeholder="Search room" aria-label="Search room"></div>
      <div class="fc-body"><div class="fc-scroll" id="fc-table" tabindex="0" role="region" aria-label="Rooms. Use the left and right arrow keys to change the page"></div></div>
      <div class="fc-foot" id="fc-foot"></div>
      <aside class="fc-detail" id="fc-detail" hidden aria-label="Room details"></aside></div></div>`;
  const demoBox = $("demoTools"); if (demoBox) { demoBox.classList.add("pop"); $("fc-demo").append(demoBox); }
  const kpi = (cls, num, label) => `<div class="kpi ${cls}"><b>${num}</b><span class="k-l">${label}</span></div>`;
  const status = f => { const [cls, word] = FC_STATUS[f || ""]; return `<span class="st ${cls}"><i aria-hidden="true"></i>${word}</span>`; };
  const SORTS = { name: ["Room", x => x.name], util: ["Predicted use", (x, c) => c.utilization] };
  const th = (k, cls) => `<th${cls ? ` class="${cls}"` : ""} aria-sort="${fcUi.sort === k ? (fcUi.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="th-sort" data-sort="${k}"><span>${SORTS[k][0]}</span><span aria-hidden="true">${fcUi.sort === k ? (fcUi.dir > 0 ? "▲" : "▼") : "↕"}</span></button></th>`;
  /* Details of one room: everything the table leaves out. Closes with ×, Esc or a click outside. */
  const closeDetail = back => { const was = fcUi.open; fcUi.open = null; const d = $("fc-detail"); if (!d) return; d.hidden = true; d.innerHTML = "";
    $("fc-table").querySelectorAll("tr.sel").forEach(t => t.classList.remove("sel")); if (back && was) { const row = $("fc-table").querySelector(`tr[data-room="${CSS.escape(was)}"]`); if (row) row.focus(); } };
  const openDetail = id => {
    const x = r.rooms.find(y => y.id === id), c = x && x.weeks[fcState.week]; if (!x) return closeDetail();
    fcUi.open = id; const d = $("fc-detail"), w = r.weeks[fcState.week], f = c.flag || "";
    d.innerHTML = `<div class="fd-head"><div><h3>${esc(x.name)}</h3><span class="muted small">${esc(fmtSpan(w.start, w.end))}</span></div><button type="button" class="icon-btn" id="fd-close" aria-label="Close details">×</button></div>
      <dl class="fd-list">
        <div><dt>Building</dt><dd>${esc(x.building)}${x.floor != null ? `, floor ${x.floor}` : ""}</dd></div>
        <div><dt>Type</dt><dd>${esc(x.type)}</dd></div>
        <div><dt>Seats</dt><dd>${x.capacity}</dd></div>
        <div class="wide"><dt>Predicted use</dt><dd><b>${c.utilization}%</b> <span class="muted">(${band} range ${c.lowUtilization}–${c.highUtilization}%)</span>${fcRange(c, T, band)}</dd></div>
        <div><dt>Predicted hours</dt><dd>${c.hours} h</dd></div>
        <div><dt>Requested so far</dt><dd>${c.booked} h</dd></div>
        <div class="wide"><dt>Average, last ${r.method.historyWeeks} weeks</dt><dd>${x.history} h/week</dd></div>
        <div class="wide"><dt>Status</dt><dd>${status(f)} <span class="muted">— ${f === "under" ? `below ${T.under}%` : f === "over" ? `above ${T.over}%` : `between ${T.under}% and ${T.over}%`}</span></dd></div></dl>`;
    d.hidden = false; $("fd-close").onclick = () => closeDetail(true); $("fd-close").focus();
    $("fc-table").querySelectorAll("tr[data-room]").forEach(t => t.classList.toggle("sel", t.dataset.room === id));
  };
  const drawTable = () => {
    const i = fcState.week, q = fcUi.q.trim().toLowerCase();
    const list = r.rooms.filter(x => (!fcState.building || x.building === fcState.building) && (!fcState.type || x.type === fcState.type));
    let shown = list.filter(x => (!fcState.flagged || x.weeks[i].flag) && (!q || x.name.toLowerCase().includes(q)));
    const val = SORTS[fcUi.sort][1];
    shown = [...shown].sort((x, y) => { const u = val(x, x.weeks[i]), v = val(y, y.weeks[i]); return fcUi.dir * (typeof u === "number" && typeof v === "number" ? u - v : String(u).localeCompare(String(v), undefined, { numeric: true })); });
    $("fc-count").textContent = shown.length === list.length ? plural(list.length, "room") : `${shown.length} of ${plural(list.length, "room")}`;
    const box = $("fc-table"), all = shown.length, per = fcUi.per, pages = Math.max(1, Math.ceil(all / per));
    fcUi.page = Math.max(0, Math.min(fcUi.page, pages - 1));
    const from = fcUi.page * per; shown = shown.slice(from, from + per);
    /* footer: "1–14 of 74" and ‹ Prev · up to 5 page numbers · Next › */
    const nums = (() => { if (pages <= 5) return [...Array(pages).keys()]; const p = fcUi.page, mid = p <= 1 ? [1, 2] : p >= pages - 2 ? [pages - 3, pages - 2] : [p]; const out = []; let prev = -1;
      for (const n of [0, ...mid, pages - 1]) { if (n - prev > 1) out.push(null); out.push(n); prev = n; } return out; })();
    $("fc-foot").innerHTML = all ? `<span class="muted small">${from + 1}–${from + shown.length} of ${all}</span>
      <nav class="pg-nums" aria-label="Pages"><button type="button" class="sm" data-p="${fcUi.page - 1}"${fcUi.page === 0 ? " disabled" : ""} aria-label="Previous page">‹ Prev</button>
        ${nums.map(n => n == null ? '<span class="muted" aria-hidden="true">…</span>' : `<button type="button" class="sm pg"${n === fcUi.page ? ' aria-current="page"' : ""} data-p="${n}" aria-label="Page ${n + 1}">${n + 1}</button>`).join("")}
        <button type="button" class="sm" data-p="${fcUi.page + 1}"${fcUi.page >= pages - 1 ? " disabled" : ""} aria-label="Next page">Next ›</button></nav>` : "";
    $("fc-foot").querySelectorAll("[data-p]").forEach(b => b.onclick = () => { fcUi.page = Number(b.dataset.p); drawTable(); const again = $("fc-foot").querySelector(`[data-p="${b.dataset.p}"]:not(:disabled)`); if (again) again.focus(); });
    box.onkeydown = e => { if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return; const to = fcUi.page + (e.key === "ArrowRight" ? 1 : -1); if (to < 0 || to >= pages) return; e.preventDefault(); fcUi.page = to; drawTable(); box.focus(); };
    box.innerHTML = shown.length ? `<table class="fc-table fc3"><thead><tr>${th("name", "c-name")}${th("util")}<th>Status</th></tr></thead><tbody>
      ${shown.map(x => { const c = x.weeks[i]; return `<tr data-room="${esc(x.id)}" tabindex="0" role="button" aria-label="${esc(x.name)}, predicted use ${c.utilization}%, ${FC_STATUS[c.flag || ""][1]}. Show details"${fcUi.open === x.id ? ' class="sel"' : ""}>
        <td class="c-name"><b>${esc(x.name)}</b><span class="muted"> · ${esc(x.building)}</span></td><td class="c-util">${fcRange(c, T, band)}<b>${c.utilization}%</b></td><td>${status(c.flag)}</td></tr>`; }).join("")}
      </tbody></table>` : `<p class="muted fc-none">No rooms match the filters${fcState.flagged ? " (none are flagged this week)" : ""}.</p>`;
    box.scrollTop = 0; // a redraw starts at the top, so no row is left half under the sticky header
    box.querySelectorAll("[data-sort]").forEach(b => b.onclick = () => { const k = b.dataset.sort; if (fcUi.sort === k) fcUi.dir = -fcUi.dir; else { fcUi.sort = k; fcUi.dir = k === "name" ? 1 : -1; } fcUi.page = 0; drawTable(); const again = box.querySelector(`[data-sort="${k}"]`); if (again) again.focus(); });
    box.querySelectorAll("tr[data-room]").forEach(t => { const go = () => (fcUi.open === t.dataset.room ? closeDetail() : openDetail(t.dataset.room));
      t.onclick = go; t.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } }; });
    if (fcUi.open) { if (shown.some(x => x.id === fcUi.open)) openDetail(fcUi.open); else closeDetail(); }
  };
  const draw = () => {
    const w = r.weeks[fcState.week], i = fcState.week;
    const list = r.rooms.filter(x => (!fcState.building || x.building === fcState.building) && (!fcState.type || x.type === fcState.type));
    const n = f => list.filter(x => (x.weeks[i].flag || "") === f).length;
    $("fc-kind").textContent = w.kind; $("fc-kind").title = `${w.periods.join(", ") || "No calendar period"} · ${w.term} · ${Number(w.students).toLocaleString("en-US")} students`;
    $("fc-kpis").innerHTML = kpi("k-main", `${(fcState.type ? w.types[fcState.type] : w.total).utilization}%`, "predicted use") + kpi("k-under", n("under"), "under-used rooms") + kpi("k-over", n("over"), "over-used rooms");
    $("fc-seg").innerHTML = `<button type="button" class="sm" data-type="" aria-pressed="${!fcState.type}">All</button>` + r.types.map(t => `<button type="button" class="sm" data-type="${esc(t.type)}" aria-pressed="${fcState.type === t.type}" title="${plural(t.rooms, "room")} · predicted ${w.types[t.type].hours} h · requested so far ${w.types[t.type].booked} h">${esc(FC_TYPE[t.type] || t.type)} <span>${w.types[t.type].utilization}%</span></button>`).join("");
    $("fc-seg").querySelectorAll("[data-type]").forEach(b => b.onclick = () => { fcState.type = b.dataset.type; fcUi.page = 0; draw(); const again = $("fc-seg").querySelector(`[data-type="${CSS.escape(b.dataset.type)}"]`); if (again) again.focus(); });
    drawTable();
  };
  $("fc-q").oninput = () => { fcUi.q = $("fc-q").value; fcUi.page = 0; drawTable(); };
  $("fcForm").onchange = () => { Object.assign(fcState, { week: Number($("fc-week").value), building: $("fc-bld").value, flagged: $("fc-flag").checked }); fcUi.page = 0; draw(); };
  /* Rows per page = what fits in the card (desktop one-screen layout); 10 on small screens, where the page scrolls normally.
     When the number changes, the user stays on the page that holds the row that was first on screen. */
  const oneScreen = matchMedia("(min-width:1025px) and (min-height:620px)");
  const fit = () => {
    const box = $("fc-table"); if (!box) return;
    const head = box.querySelector("thead"), per = oneScreen.matches ? Math.max(5, Math.floor((box.clientHeight - (head ? head.offsetHeight : 36)) / FC_ROW)) : 10;
    if (per === fcUi.per) return;
    const first = fcUi.page * fcUi.per; fcUi.per = per; fcUi.page = Math.floor(first / per); drawTable();
  };
  if (fcResize) fcResize.disconnect();
  if (window.ResizeObserver) { fcResize = new ResizeObserver(fit); fcResize.observe($("fc-table")); }
  $("fcForm").onsubmit = e => e.preventDefault();
  el.onkeydown = e => { if (e.key === "Escape" && fcUi.open) { e.stopPropagation(); closeDetail(true); } };
  el.onclick = e => { if (fcUi.open && !e.target.closest("#fc-detail") && !e.target.closest("tr[data-room]")) closeDetail(); };
  fcUi.open = null; fcUi.page = 0;
  draw(); fit();
}

/* ===== US12: Personal & room calendar ===== */
const narrow = () => window.matchMedia("(max-width:560px)").matches;
let myCalState = { view: narrow() ? "day" : "week", date: null }, roomCalState = { view: narrow() ? "day" : "week", date: null, facilityId: "" };
const calLegend = (withOwn) => `<div class="legend cal-legend" aria-label="Legend"><span><i class="lg approved"></i>Confirmed</span><span><i class="lg pending"></i>Pending</span>${withOwn ? `<span><i class="lg own"></i>Your booking</span><span><i class="lg other"></i>Other users</span>` : ""}</div>`;
/* Toolbar + grid shared by both pages. load() returns the events for the current range; st keeps view and date. */
function calendarBox(el, st, load) {
  el.innerHTML = `<div class="cal-bar"><div class="cal-nav"><button type="button" class="sm" id="c-prev" aria-label="Previous">‹</button><button type="button" class="sm" id="c-today">Today</button><button type="button" class="sm" id="c-next" aria-label="Next">›</button><h2 id="c-title" aria-live="polite"></h2></div>
      <div class="seg" role="group" aria-label="View">${["day", "week", "month"].map(v => `<button type="button" data-view="${v}" aria-pressed="${st.view === v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join("")}</div></div>
    <div class="err" id="c-err" hidden role="alert"></div><div id="c-grid" class="cal-wrap"></div>`;
  let seq = 0;
  const draw = async () => {
    const my = ++seq, { start, end } = Cal.range(st.view, st.date);
    $("c-title").textContent = Cal.title(st.view, st.date);
    el.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.view === st.view)));
    $("c-err").hidden = true;
    const events = await load(start.toISOString(), end.toISOString());
    if (!events || my !== seq || !$("c-grid")) return;
    Cal.render($("c-grid"), { view: st.view, date: st.date, events, onEvent: ev => bookingDlg(ev), onDay: d => { st.view = "day"; st.date = d; draw(); } });
    if (!events.length) $("c-grid").insertAdjacentHTML("afterbegin", `<p class="muted small cal-empty">No bookings in this ${st.view}.</p>`);
  };
  $("c-prev").onclick = () => { st.date = Cal.step(st.view, st.date, -1); draw(); };
  $("c-next").onclick = () => { st.date = Cal.step(st.view, st.date, 1); draw(); };
  $("c-today").onclick = () => { st.date = new Date(); draw(); };
  el.querySelectorAll("[data-view]").forEach(b => b.onclick = () => { st.view = b.dataset.view; draw(); });
  return draw;
}
async function pageMyCalendar(el) {
  const st = myCalState; if (!st.date) st.date = new Date();
  el.innerHTML = `<div class="between"><div><span class="eyebrow">User story 12</span><h1>My calendar</h1><p class="muted">Your own pending and confirmed bookings. Click a booking for its details.</p></div>
      <div class="cal-tools">${calLegend(false)}<button type="button" id="mc-export" aria-haspopup="dialog">Export PDF</button></div></div>
    <div class="panel" id="c-box"></div>`;
  $("mc-export").onclick = () => exportScheduleDlg(st);
  const draw = calendarBox($("c-box"), st, (from, to) => call(() => Api.myCalendar(from, to), e => showErr($("c-err"), e)).then(list => list && list.map(ev => ({ ...ev, showRoom: true, title: `${ev.facilityName} · ${ev.purpose}` }))));
  await draw();
}
/* Room calendar: one screen on desktop. Header row, one toolbar row, and a calendar card whose grid takes the remaining
   height (Cal.render with fit), so neither the page nor the calendar scrolls. Below 1024px the page scrolls normally and
   the week view shows three days. */
async function pageRoomCalendar(el) {
  const st = roomCalState; if (!st.date) st.date = new Date();
  const all = await call(() => Api.search({})); if (!all) return;
  const rooms = all.results;
  if (!rooms.some(f => f.id === st.facilityId)) st.facilityId = rooms.length ? rooms[0].id : "";
  const small = matchMedia("(max-width:1024px)"), short = matchMedia("(min-width:1025px) and (max-height:699px)");
  const addDays = (d, n) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + n); return x; };
  el.classList.add("one-screen");
  el.innerHTML = `<div class="fc rc">
    <div class="fc-head"><div class="an-card-head"><h1>Room calendar</h1><details class="how pop tip"><summary aria-label="What this calendar shows"></summary><div class="pop-body small">
        <p>Confirmed bookings${STAFF.includes(me.role) ? " and pending requests" : ", plus your own pending requests,"} for this room. Your bookings are highlighted; other requesters aren't named.</p></div></details></div>
      ${calLegend(true)}<span class="fc-demo" id="fc-demo"></span></div>
    <div class="rc-bar">
      <label class="sr-only" for="rc-room">Room</label><select id="rc-room">${opts(rooms.map(f => [f.id, `${f.name} · ${f.building} · ${f.capacity} seats${f.status !== "Active" ? " · " + f.status : ""}`]), st.facilityId)}</select>
      <div class="cal-nav"><button type="button" class="sm" id="c-prev" aria-label="Previous">‹</button><button type="button" class="sm" id="c-today">Today</button><button type="button" class="sm" id="c-next" aria-label="Next">›</button><h2 id="c-title" aria-live="polite"></h2></div>
      <span class="rc-space"></span>
      <label class="check small rc-hours" id="rc-hours" hidden><input type="checkbox" id="rc-all"${st.allHours ? " checked" : ""}> Show all hours</label>
      <div class="seg" role="group" aria-label="View">${["day", "week", "month"].map(v => `<button type="button" class="sm" data-view="${v}" aria-pressed="${st.view === v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join("")}</div>
      <button type="button" class="sm" id="rc-info" aria-label="Room details"><span class="rc-l">Room details</span><span class="rc-s" aria-hidden="true">Details</span></button><button type="button" class="primary sm" id="rc-book" aria-label="Request this room"><span class="rc-l">Request this room</span><span class="rc-s" aria-hidden="true">Request room</span></button></div>
    <div class="err" id="c-err" hidden role="alert"></div>
    <div class="panel rc-card"><div id="c-grid" class="cal-wrap rc-fit"></div></div></div>`;
  const demoBox = $("demoTools"); if (demoBox) { demoBox.classList.add("pop"); $("fc-demo").append(demoBox); }
  let seq = 0, last = null;
  /* what is on screen: on small screens the week view shows three days from the chosen date */
  const span = () => { if (st.view === "week" && small.matches) { const s = addDays(st.date, 0); return { start: s, end: addDays(s, 3), days: [0, 1, 2].map(i => addDays(s, i)), title: fmtSpan(s, addDays(s, 2)) }; }
    return { ...Cal.range(st.view, st.date), title: st.view === "day" ? `${fmtDay(st.date)} ${st.date.getFullYear()}` : Cal.title(st.view, st.date) }; };
  const paint = () => {
    if (!last || !$("c-grid")) return;
    const tight = short.matches; $("rc-hours").hidden = !tight || st.view === "month";
    const fit = small.matches && st.view === "month" ? null : tight && !st.allHours ? { from: 8, to: 18 } : { from: 7, to: 20 };
    Cal.render($("c-grid"), { view: st.view, date: st.date, events: last.events, days: last.days, fit, onEvent: ev => bookingDlg(ev), onDay: d => { st.view = "day"; st.date = d; draw(); } });
    if (!last.events.length) $("c-grid").insertAdjacentHTML("beforeend", `<p class="rc-empty">No bookings this ${st.view} — the room is free <button type="button" class="link" id="rc-book2">Request this room</button></p>`);
    if ($("rc-book2")) $("rc-book2").onclick = () => $("rc-book").click();
  };
  const draw = async () => {
    const my = ++seq, v = span();
    $("c-title").textContent = v.title;
    el.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.view === st.view)));
    $("c-err").hidden = true;
    const r = await call(() => Api.roomCalendar(st.facilityId, v.start.toISOString(), v.end.toISOString()), e => showErr($("c-err"), e));
    if (!r || my !== seq || !$("c-grid")) return;
    last = { days: v.days, events: r.events.map(ev => ({ ...ev, title: ev.own ? ev.purpose : ev.userName ? `${ev.userName} · ${ev.purpose}` : "Booked" })) };
    paint();
  };
  const move = dir => { st.date = st.view === "week" && small.matches ? addDays(st.date, dir * 3) : Cal.step(st.view, st.date, dir); draw(); };
  $("c-prev").onclick = () => move(-1); $("c-next").onclick = () => move(1);
  $("c-today").onclick = () => { st.date = new Date(); draw(); };
  el.querySelectorAll("[data-view]").forEach(b => b.onclick = () => { st.view = b.dataset.view; draw(); });
  $("rc-all").onchange = () => { st.allHours = $("rc-all").checked; paint(); };
  $("rc-room").onchange = () => { st.facilityId = $("rc-room").value; draw(); };
  $("rc-info").onclick = () => facilityDlg(st.facilityId);
  $("rc-book").onclick = () => { bookPrefill = { facilityId: st.facilityId }; go("book"); };
  /* crossing a breakpoint (3-day week, business hours on short windows) redraws; plain resizing needs nothing, the grid is in % */
  const onMq = () => { if (route === "roomcal" && document.body.contains(el)) draw(); else { small.removeEventListener("change", onMq); short.removeEventListener("change", onMq); } };
  small.addEventListener("change", onMq); short.addEventListener("change", onMq);
  await draw();
}
/* ===== US19: Export & share =====
   The files come from /api/export/… with the session token, so an export is allowed exactly where the page is. */
const exportQuery = q => ({ ...q, tz: new Date().getTimezoneOffset() });
/* A report button (analytics, occupancy): download the file and say so; the message is also read by screen readers. */
async function exportReport(btn, kind, format, query) {
  btn.disabled = true; btn.setAttribute("aria-busy", "true");
  const f = await call(() => Api.exportFile(kind, format, exportQuery(query)), x => { flash = { kind: "err", text: x.message }; renderFlash(); });
  if (btn.isConnected) { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.focus(); }
  if (!f) return;
  Api.saveFile(f); flash = { text: `Downloaded ${f.name}.` }; renderFlash();
}
/* A link to the live page for the same filters. It carries no data and no token: whoever opens it signs in and passes
   the same role check as everyone else. */
async function copyReportLink(page, query, who) {
  const qs = Object.entries(query).filter(([, v]) => v).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const url = `${location.origin}${location.pathname}?${qs}#${page}`, note = `It opens this report for the same period. ${who}`;
  try { await navigator.clipboard.writeText(url); flash = { text: `Link copied. ${note}` }; renderFlash(); }
  catch (e) {
    openDlg(`<div><span class="eyebrow">Share</span><h2>Link to this report</h2></div><p class="muted">${esc(note)}</p>
      <div class="field"><label for="sh-url">Link</label><input type="text" id="sh-url" readonly value="${esc(url)}"></div>
      <div class="actions"><button type="button" class="primary" id="sh-close">Close</button></div>`);
    $("sh-url").focus(); $("sh-url").select(); $("sh-close").onclick = closeDlg;
  }
}
const STAFF_ONLY = "Only Admin and Facility Manager accounts can open it; anyone else sees Access Denied.";
/* Personal schedule: choose the period (the one on screen by default), then download a PDF or CSV, or share the PDF. */
function exportScheduleDlg(st) {
  const d = st.date || new Date(), r = Cal.range(st.view, d);
  const from = st.view === "month" ? new Date(d.getFullYear(), d.getMonth(), 1) : r.start;
  const to = st.view === "month" ? new Date(d.getFullYear(), d.getMonth() + 1, 0) : new Date(r.end.getFullYear(), r.end.getMonth(), r.end.getDate() - 1);
  openDlg(`<form id="eForm" novalidate><div><span class="eyebrow">User story 19</span><h2>Export my schedule</h2></div>
    <p class="muted">Your pending and confirmed bookings in the period you choose. The PDF carries the university logo and the time it was generated; the CSV opens in any spreadsheet.</p>
    <div class="row2"><div class="field"><label for="e-from">From</label><input type="date" id="e-from" value="${dateVal(from)}" required></div>
      <div class="field"><label for="e-to">To</label><input type="date" id="e-to" value="${dateVal(to)}" required></div></div>
    <div class="err" id="e-err" hidden role="alert"></div>
    <div class="actions"><button type="button" id="e-close">Close</button><button type="button" id="e-share">Share PDF</button><button type="button" id="e-csv">Download CSV</button><button class="primary" type="submit" id="e-pdf">Download PDF</button></div></form>`);
  const done = msg => { closeDlg(); flash = msg; renderFlash(); };
  const run = async (format, share) => {
    const err = $("e-err"), a = $("e-from").value, z = $("e-to").value; err.hidden = true;
    if (!a || !z) { showErr(err, "Choose both a start and an end date."); $(a ? "e-to" : "e-from").focus(); return; }
    if (z < a) { showErr(err, "The end date must be on or after the start date."); $("e-to").focus(); return; }
    const btns = ["e-share", "e-csv", "e-pdf"].map($); btns.forEach(b => b.disabled = true);
    const f = await call(() => Api.exportFile("schedule", format, exportQuery({ from: a, to: z })), x => showErr(err, x));
    btns.forEach(b => { if (b.isConnected) b.disabled = false; });
    if (!f) return;
    if (!share) { Api.saveFile(f); done({ text: `Downloaded ${f.name}.` }); return; }
    /* Share: the device's share sheet where the browser can share files; otherwise the file is downloaded to be attached by hand. */
    let file = null; try { file = new File([f.blob], f.name, { type: "application/pdf" }); } catch (e) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: "My room bookings", text: `My room bookings, ${a} to ${z}` }); done({ text: `Shared ${f.name}.` }); return; }
      catch (x) { if (x && x.name === "AbortError") return; } // the user closed the share sheet: stay in the dialog
    }
    Api.saveFile(f); done({ kind: "note", text: `This browser cannot share files directly, so ${f.name} was downloaded. Attach it to an e-mail or a message to share it.` });
  };
  $("e-close").onclick = closeDlg;
  $("e-csv").onclick = () => run("csv"); $("e-share").onclick = () => run("pdf", true);
  $("eForm").onsubmit = e => { e.preventDefault(); run("pdf"); };
}

function bookingDlg(ev) {
  const own = ev.own, known = own || ev.purpose != null;
  openDlg(`<div><span class="eyebrow">${known ? esc(ev.id) : "Booking"} · ${esc(ev.status === "Approved" ? "Confirmed" : ev.status)}${ev.protected ? " · Timetable" : ""}</span><h2>${esc(known ? ev.purpose : "Booked by another user")}</h2></div>
    <dl class="facts"><div><dt>Room</dt><dd>${esc(ev.facilityName)}${ev.building ? `, ${esc(ev.building)}` : ""}</dd></div><div><dt>When</dt><dd>${esc(fmtRange(ev.start, ev.end))}</dd></div>
      <div><dt>Status</dt><dd>${statusPill(ev.status)}${own ? ' <span class="pill role">Yours</span>' : ""}</dd></div>
      ${known ? `<div><dt>Requested by</dt><dd>${esc(ev.userName || me.name)}</dd></div><div><dt>Attendees</dt><dd>${ev.attendees}</dd></div>` : `<div><dt>Requested by</dt><dd class="muted">Hidden for privacy</dd></div>`}</dl>
    ${ev.protected ? `<p class="muted small">This class comes from the official university timetable. It cannot be cancelled or changed by users.</p>` : tooLate(ev) ? `<p class="muted small">It starts within ${me.limits.cancelMinHours} hours, so only a facility manager can change or cancel it now.</p>` : ""}
    <div class="actions"><button type="button" id="k-close">Close</button><button type="button" id="k-room">Room calendar</button>${canCancel(ev) ? `<button type="button" class="danger" id="k-cancel">Cancel</button>` : ""}${canModify(ev) ? `<button type="button" id="k-modify">Modify</button>` : ""}${own ? `<button type="button" class="primary" id="k-req">My requests</button>` : ""}</div>`);
  if ($("k-cancel")) $("k-cancel").onclick = () => cancelDlg(ev);
  if ($("k-modify")) $("k-modify").onclick = () => modifyDlg(ev);
  $("k-close").onclick = closeDlg;
  $("k-room").onclick = () => { closeDlg(); roomCalState.facilityId = ev.facilityId; roomCalState.date = new Date(ev.start); go("roomcal"); };
  if ($("k-req")) $("k-req").onclick = () => { closeDlg(); go("requests"); };
}

/* ===== US11: Room optimization (Admin / Facility Manager) =====
   A guided flow in plain language: 1) choose a period, 2) find better rooms, 3) review the suggestions.
   Left: "Start a check" and the list of past checks. Right: the result of the selected check, one card per suggestion.
   The engine, the endpoints and the stored statuses are unchanged; only the wording and the layout differ.
   - Approve sends the suggestion to the server after a 5-second Undo window (the change itself cannot be undone by the API).
   - The API has no "reject one suggestion": Reject on a card is remembered in this browser only; "Reject all" discards the check. */
let optState = { horizon: "week", seed: "1", run: null };
let optUi = { hideEmpty: true, mode: "empty", err: "" };
const OPT_UNDO_MS = 5000, optPending = new Map(), optFailed = new Map(); // suggestion id → pending approval / reason it could not be applied
let optFlush = () => {};
const optRej = {
  all() { try { return JSON.parse(localStorage.getItem("cfa-opt-rejected")) || {}; } catch (e) { return {}; } },
  ids(run) { return this.all()[run] || []; },
  set(run, id, on) { const a = this.all(), l = new Set(a[run] || []); if (on) l.add(id); else l.delete(id); a[run] = [...l]; try { localStorage.setItem("cfa-opt-rejected", JSON.stringify(a)); } catch (e) {} }
};
const OPT_STATUS = { Open: ["pending", "Waiting for review"], Applied: ["approved", "Approved"], "Partially applied": ["approved", "Partly approved"], Discarded: ["closed", "Rejected"] };
const optPill = (status, count) => count === 0 ? '<span class="pill none">No changes needed</span>' : `<span class="pill ${(OPT_STATUS[status] || [""])[0]}">${esc((OPT_STATUS[status] || [0, status])[1])}</span>`;
const fmtWhen = d => new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/* "10–16 Nov", "28 Nov – 4 Dec" (from two YYYY-MM-DD strings or dates) */
const fmtSpan = (from, to) => { const a = from instanceof Date ? from : new Date(from + "T12:00"), b = to instanceof Date ? to : new Date(to + "T12:00"), m = d => d.toLocaleDateString("en-GB", { month: "short" });
  return +a === +b ? `${a.getDate()} ${m(a)}` : a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? `${a.getDate()}–${b.getDate()} ${m(b)}` : `${a.getDate()} ${m(a)} – ${b.getDate()} ${m(b)}`; };
const fmtAgo = t => { const m = Math.round((Date.now() - new Date(t).getTime()) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 2880 ? "yesterday" : m < 43200 ? `${Math.round(m / 1440)} days ago` : fmtDay(t); };
document.addEventListener("click", e => { const f = e.target.closest("#page.one-screen > .flash"); if (f) f.remove(); }); // one-screen pages show messages as a dismissible toast
const OPT_ICON = {
  cal: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14v14H5zM5 10h14M9 3v5M15 3v5"/></svg>`,
  door: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 21V4h10v17M4 21h16M14 12.5v.5"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  big: `<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="8" y="18" width="20" height="34" rx="3"/><rect x="36" y="26" width="20" height="26" rx="3"/><path d="M22 10h20M36 5l6 5-6 5"/><path d="M15 27h6M15 34h6M43 34h6M43 41h6"/></svg>`
};
async function pageOptimize(el) {
  let runs = await call(() => Api.optimizationRuns(), e => { el.innerHTML = `<div class="empty"><h1>${esc(e.message)}</h1></div>`; }); if (!runs) return;
  const st = optState, ui = optUi;
  if (st.run) ui.mode = "run"; else if (ui.mode === "run" || ui.mode === "loading") ui.mode = "empty";
  const now = new Date(), day = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  let nextDay = 1; while ([0, 6].includes(day(nextDay).getDay())) nextDay++;
  const sem = runs.find(r => r.horizon === "semester" && r.params.to >= dateVal(now));
  const PERIODS = [["day", `Next working day (${fmtDay(day(nextDay))})`], ["week", `Next week (${fmtSpan(day(1), day(7))})`],
    ["semester", `Rest of the semester${sem ? ` (until ${fmtSpan(sem.params.to, sem.params.to)})` : ""}`]];
  el.classList.add("one-screen");
  el.innerHTML = `<div class="fc op2">
    <div class="fc-head"><div><h1>Room optimization</h1><p class="muted">Find better rooms for upcoming bookings. Nothing changes until you approve it.</p></div>
      <details class="how pop"><summary>How does it work?</summary><div class="pop-body small"><ul class="op-how">
        <li>We look at upcoming bookings, room sizes, equipment and how busy rooms usually are.</li>
        <li>We suggest moving a booking to a better-fitting room. The time never changes.</li>
        <li>Nothing is changed until you approve it. Confirmed bookings are never moved without your approval.</li></ul></div></details>
      <span class="fc-demo" id="fc-demo"></span></div>
    <div class="op2-main">
      <form id="opForm" class="panel op2-start" novalidate>
        <ol class="op-steps" id="op-steps" aria-label="Steps"></ol>
        <div class="field"><label for="op-h" class="ico-l">${OPT_ICON.cal}Which period?</label><select id="op-h">${opts(PERIODS, st.horizon)}</select></div>
        <button class="primary op-go" type="submit" id="op-go">Find better rooms</button>
        <ul class="op-safe"><li>${OPT_ICON.check}Booking times never change</li><li>${OPT_ICON.check}Nothing is applied without your approval</li></ul>
        <details class="op-adv"><summary>Advanced</summary><div class="field"><label for="op-seed">Variation</label><input type="number" id="op-seed" min="1" step="1" value="${esc(st.seed)}"><span class="muted small">Try a different variation to get other suggestions</span></div></details>
      </form>
      <section class="panel op2-result" id="op-right" aria-live="polite"></section>
      <section class="panel op2-past" aria-label="Past checks"><div class="op-past-head"><h2>Past checks</h2>
          <label class="switch"><input type="checkbox" id="op-hide" role="switch"${ui.hideEmpty ? " checked" : ""}><i aria-hidden="true"></i>Hide checks with no changes</label></div>
        <ul class="op-past" id="op-past"></ul></section>
    </div></div>`;
  const demoBox = $("demoTools"); if (demoBox) { demoBox.classList.add("pop"); $("fc-demo").append(demoBox); }
  const alive = () => route === "optimize" && document.body.contains(el) && $("op-right");
  const toast = (text, kind) => { flash = { kind: kind || "ok", text }; renderFlash(); };
  const refreshRuns = async () => { const x = await call(() => Api.optimizationRuns(), () => {}); if (x) { runs = x; if (alive()) drawPast(); } };

  const drawSteps = () => { const cur = ui.mode === "loading" ? 2 : ui.mode === "run" ? 3 : 1;
    $("op-steps").innerHTML = ["Choose period", "Find better rooms", "Review"].map((t, i) => `<li class="${i + 1 === cur ? "cur" : i + 1 < cur ? "past" : ""}"${i + 1 === cur ? ' aria-current="step"' : ""}><i aria-hidden="true">${i + 1 < cur ? "✓" : i + 1}</i><span>${t}</span></li>`).join(""); };

  /* Past checks: a compact list; a click loads that check on the right. */
  const drawPast = () => {
    const shown = runs.filter(r => !ui.hideEmpty || r.suggestionCount > 0), box = $("op-past");
    box.innerHTML = shown.length ? shown.map(r => `<li><button type="button" class="op-past-item${r.suggestionCount ? "" : " none"}${st.run && st.run.id === r.id ? " sel" : ""}" data-run="${r.id}" aria-label="Review the check for ${esc(fmtSpan(r.params.from, r.params.to))}, ${r.suggestionCount ? plural(r.suggestionCount, "suggestion") : "no changes needed"}">
        <span class="p1"><b>${esc(fmtSpan(r.params.from, r.params.to))}</b><span>${r.suggestionCount ? `${plural(r.suggestionCount, "suggestion")}${r.accepted ? ` · ${r.accepted} approved` : ""}` : "No changes needed"}</span></span>
        <span class="p2">${r.suggestionCount ? optPill(r.status, r.suggestionCount) : ""}<span class="muted small">${esc(fmtAgo(r.at))}</span></span></button></li>`).join("")
      : `<li class="muted small op-past-empty">${runs.length ? "No past checks suggested any changes. Turn off the switch to see all of them." : "No checks yet. Your checks will be listed here."}</li>`;
    box.querySelectorAll("[data-run]").forEach(b => b.onclick = () => view(b.dataset.run));
  };
  $("op-hide").onchange = () => { ui.hideEmpty = $("op-hide").checked; drawPast(); };

  /* Result area: empty, loading, error, or the selected check (no changes / suggestion cards). */
  const drawRight = () => {
    const box = $("op-right"); drawSteps();
    if (ui.mode === "loading") { box.innerHTML = `<div class="op-loading" role="status"><h2>Looking for better rooms…</h2><div class="sk-card"></div><div class="sk-card"></div><div class="sk-card"></div></div>`; return; }
    if (ui.mode === "error") { box.innerHTML = `<div class="op-state"><div class="op-state-ico bad" aria-hidden="true">!</div><h2>Something went wrong. Try again</h2><p class="muted">${esc(ui.err || "The check could not be completed.")}</p><div><button type="button" class="primary" id="op-retry">Try again</button></div></div>`;
      $("op-retry").onclick = () => $("opForm").requestSubmit(); return; }
    if (ui.mode !== "run" || !st.run) { box.innerHTML = `<div class="op-state"><div class="op-state-ico">${OPT_ICON.big}</div><h2>Check if your rooms are used well</h2>
        <p class="muted">Choose a period and we will look for bookings that would fit better in another room: a smaller room for a small group, or a free room when two bookings clash.</p>
        <p class="op-point"><span aria-hidden="true">←</span> Start with <b>Find better rooms</b></p></div>`; return; }
    drawRun();
  };
  const drawRun = () => {
    const r = st.run, box = $("op-right"), S = r.summary, span = fmtSpan(r.params.from, r.params.to), open = r.status === "Open" || r.status === "Partially applied";
    const applied = new Set(r.changes.filter(c => c.result === "applied").map(c => c.suggestionId));
    const skipped = Object.fromEntries(r.changes.filter(c => c.result.startsWith("skipped")).map(c => [c.suggestionId, c.result.slice(9)]));
    const rejected = new Set(optRej.ids(r.id));
    const stateOf = x => applied.has(x.id) ? "approved" : optPending.has(x.id) ? "pending" : optFailed.has(x.id) || skipped[x.id] ? "failed" : r.status === "Discarded" || rejected.has(x.id) ? "rejected" : open ? "waiting" : "closed";
    const waiting = r.suggestions.filter(x => stateOf(x) === "waiting");
    const head = `<div class="op-res-head"><div><h2>Check for ${esc(span)}</h2><p class="muted small">${esc(fmtWhen(r.at))} · by ${esc(r.userName)}</p></div>${optPill(r.status, r.suggestions.length)}</div>`;
    if (!r.suggestions.length) {
      box.innerHTML = `${head}<div class="op-state good"><div class="op-state-ico good" aria-hidden="true">✓</div><h2>Everything looks good — no changes needed for ${esc(span)}</h2>
        <p class="muted">Every booking in this period already sits in a fitting room, or there is no better free room.</p><div><button type="button" id="op-other">Try another period</button></div></div>`;
      $("op-other").onclick = () => { st.run = null; ui.mode = "empty"; drawRight(); drawPast(); $("op-h").focus(); };
      return;
    }
    const fixed = Math.max(0, S.before.conflicts - S.after.conflicts);
    /* "Why" chips, built only from what the engine returns for the suggestion. */
    const why = x => { const out = [], has = t => x.reasons.some(y => y.includes(t));
      if (x.kind === "place") out.push(["fix", x.from.capacity == null ? "The booking had no room" : x.from.status && x.from.status !== "Active" ? `${x.from.name} is ${String(x.from.status).toLowerCase()}` : `${x.from.name} is too small for ${plural(x.attendees, "person", "people")}`]);
      else if (x.from.capacity != null) out.push(["size", `Better size fit: ${plural(x.attendees, "person", "people")}, ${x.from.capacity} seats → ${x.to.capacity} seats`]);
      if (has("the same building")) out.push(["ok", "Same building"]); else if (has("a different building")) out.push(["warn", `Different building (${x.to.building})`]);
      if (has("Has all of")) out.push(["ok", "Has the same equipment"]); else if (has("Lacks ")) out.push(["warn", "Without the old room's equipment"]); else if (x.reasons.some(y => /^Has \d+% of/.test(y))) out.push(["warn", "Has part of the old room's equipment"]);
      if (x.kind !== "place" && x.fitBefore != null && x.fitAfter != null) out.push(["ok", x.fitAfter - x.fitBefore >= 30 ? "Big improvement" : "Small improvement"]);
      return out; };
    const card = x => { const s = stateOf(x), label = `${x.purpose || x.bookingId}, ${x.from.name} to ${x.to.name}`;
      const act = s === "waiting" ? `<button type="button" class="ok-btn" data-ok="${x.id}" aria-label="Approve: ${esc(label)}">Approve</button><button type="button" data-no="${x.id}" aria-label="Reject: ${esc(label)}">Reject</button>`
        : s === "pending" ? `<span class="sg-state ok" role="status">${OPT_ICON.check}Approving…</span><button type="button" class="link small" data-undo="${x.id}">Undo</button>`
        : s === "approved" ? `<span class="sg-state ok">${OPT_ICON.check}Approved</span>`
        : s === "failed" ? `<span class="sg-state bad">Not applied</span>`
        : s === "rejected" ? `<span class="sg-state">Rejected</span>${open && rejected.has(x.id) ? `<button type="button" class="link small" data-back="${x.id}">Undo</button>` : ""}` : `<span class="sg-state">Not approved</span>`;
      return `<li class="sg ${s}"><div class="sg-main">
          <p class="sg-top"><b>${esc(x.purpose || "Booking " + x.bookingId)}</b> · ${esc(fmtRange(x.start, x.end))} · requested by ${esc(x.userName)} · ${plural(x.attendees, "person", "people")}</p>
          <div class="sg-move"><span class="rm old">${OPT_ICON.door}<span><s>${esc(x.from.name)}</s><span class="muted">${x.from.capacity != null ? `${x.from.capacity} seats` : "no room"}</span></span></span>
            <span class="sg-arrow" aria-label="moves to">→</span>
            <span class="rm new">${OPT_ICON.door}<span><b>${esc(x.to.name)}</b><span class="muted">${x.to.capacity} seats · ${esc(x.to.building)}</span></span></span></div>
          <div class="sg-why"><span class="sr-only">Why: </span>${why(x).map(w => `<span class="why ${w[0]}">${esc(w[1])}</span>`).join("")}</div>
          ${x.confirmed && (s === "waiting" || s === "pending") ? `<p class="sg-warn small">This booking is confirmed — the requester will be notified.</p>` : ""}
          ${s === "failed" ? `<p class="sg-warn small bad">Could not be applied: ${esc(optFailed.get(x.id) || skipped[x.id])}</p>` : ""}
          <details class="sg-more"><summary>Details</summary><ul class="small muted">${x.reasons.map(y => `<li>${esc(y)}</li>`).join("")}<li>Booking ${esc(x.bookingId)}</li></ul></details>
        </div><div class="sg-act">${act}</div></li>`; };
    box.innerHTML = `${head}
      <div class="op-sum"><div class="op-sum-stats"><span><b>${r.suggestions.length}</b> ${r.suggestions.length === 1 ? "suggestion" : "suggestions"}</span>
          <span><b>${S.before.seatUtilization}% → ${S.after.seatUtilization}%</b> of booked seats in use</span>
          <span><b>${fixed}</b> ${fixed === 1 ? "conflict" : "conflicts"} fixed</span></div>
        ${waiting.length ? `<div class="op-sum-act"><button type="button" class="sm" id="op-all">Approve all</button><button type="button" class="sm ghost" id="op-none">Reject all</button></div>` : ""}</div>
      ${S.checks.ok ? "" : `<p class="err small">This plan has a problem: ${plural(S.checks.overlaps.length, "overlap")}, ${plural(S.checks.overCapacity.length, "capacity problem")}. Review each suggestion carefully.</p>`}
      <ul class="sg-list" id="op-list" tabindex="0" aria-label="Suggestions">${r.suggestions.map(card).join("")}</ul>`;
    const byId = id => r.suggestions.find(x => x.id === id);
    /* Approve: wait 5 s (Undo), then send. A confirmed booking asks first. */
    const commit = async (id, allowConfirmed) => {
      const pend = optPending.get(id); if (!pend) return; clearTimeout(pend.timer); optPending.delete(id);
      const res = await call(() => Api.applyOptimization(pend.runId, [id], allowConfirmed), x => { optFailed.set(id, x.message); });
      if (res) { if (res.skipped.length) optFailed.set(id, res.skipped[0].reason); if (st.run && st.run.id === pend.runId) st.run = res.run; }
      if (alive()) { if (st.run && st.run.id === pend.runId && ui.mode === "run") drawRun(); refreshRuns(); }
    };
    const approve = (id, allowConfirmed) => { optFailed.delete(id); optPending.set(id, { runId: r.id, allow: allowConfirmed, timer: setTimeout(() => commit(id, allowConfirmed), OPT_UNDO_MS) }); drawRun(); const u = box.querySelector(`[data-undo="${id}"]`); if (u) u.focus(); };
    const askConfirmed = (list, go) => {
      openDlg(`<form id="cfForm"><div><span class="eyebrow">Confirmed ${list.length === 1 ? "booking" : "bookings"}</span><h2>Move ${plural(list.length, "confirmed booking")}?</h2></div>
        <p class="muted small">${list.length === 1 ? "This booking was" : "These bookings were"} already approved. Each requester gets a notification with the new room.</p>
        <ul class="list small">${list.map(x => `<li><div class="l1"><b>${esc(x.purpose || x.bookingId)}</b><span>${esc(x.from.name)} → ${esc(x.to.name)}</span></div><div class="muted">${esc(x.userName)} · ${esc(fmtRange(x.start, x.end))}</div></li>`).join("")}</ul>
        <div class="actions"><button type="button" id="cf-cancel">Cancel</button><button type="submit" class="primary" id="cf-go">Yes, move ${list.length === 1 ? "it" : "them"}</button></div></form>`);
      $("cf-cancel").onclick = closeDlg; $("cf-cancel").focus();
      $("cfForm").onsubmit = e => { e.preventDefault(); closeDlg(); go(); };
    };
    box.querySelectorAll("[data-ok]").forEach(b => b.onclick = () => { const x = byId(b.dataset.ok); if (x.confirmed) askConfirmed([x], () => approve(x.id, true)); else approve(x.id, false); });
    box.querySelectorAll("[data-undo]").forEach(b => b.onclick = () => { const pnd = optPending.get(b.dataset.undo); if (pnd) { clearTimeout(pnd.timer); optPending.delete(b.dataset.undo); } drawRun(); });
    box.querySelectorAll("[data-no]").forEach(b => b.onclick = () => { optRej.set(r.id, b.dataset.no, true); drawRun(); const u = box.querySelector(`[data-back="${b.dataset.no}"]`); if (u) u.focus(); });
    box.querySelectorAll("[data-back]").forEach(b => b.onclick = () => { optRej.set(r.id, b.dataset.back, false); drawRun(); });
    if ($("op-all")) $("op-all").onclick = () => {
      const ids = waiting.map(x => x.id), conf = waiting.filter(x => x.confirmed);
      const go = async () => {
        const res = await call(() => Api.applyOptimization(r.id, ids, conf.length > 0), x => toast(x.message, "err")); if (!res) return;
        res.skipped.forEach(k => optFailed.set(k.id, k.reason)); st.run = res.run;
        toast(`${plural(res.applied.length, "change")} approved.${res.skipped.length ? ` ${plural(res.skipped.length, "suggestion")} could not be applied.` : ""}`, res.skipped.length ? "note" : "ok");
        if (alive()) { drawRun(); refreshRuns(); }
      };
      if (conf.length) askConfirmed(conf, go); else go();
    };
    if ($("op-none")) $("op-none").onclick = async () => {
      [...optPending.keys()].forEach(id => { clearTimeout(optPending.get(id).timer); optPending.delete(id); });
      const d = await call(() => Api.discardOptimization(r.id), x => toast(x.message, "err"));
      if (d) { st.run = d; toast("All remaining suggestions were rejected. No booking was changed by this."); if (alive()) { drawRun(); refreshRuns(); } }
    };
  };
  /* Leaving the page sends approvals that are still inside their Undo window. */
  optFlush = () => { for (const [id, pnd] of [...optPending]) { clearTimeout(pnd.timer); optPending.delete(id); Api.applyOptimization(pnd.runId, [id], pnd.allow).catch(() => {}); } };

  const view = async id => {
    const r = await call(() => Api.optimizationRun(id), x => toast(x.message, "err"));
    if (r) { st.run = r; ui.mode = "run"; drawRight(); drawPast(); if (matchMedia("(max-width:1024px)").matches) $("op-right").scrollIntoView({ block: "start" }); }
  };
  $("opForm").onsubmit = async e => {
    e.preventDefault();
    const go = $("op-go");
    st.horizon = $("op-h").value; st.seed = $("op-seed").value || "1"; st.run = null; ui.mode = "loading"; ui.err = "";
    go.disabled = true; go.classList.add("busy"); drawRight(); drawPast();
    const r = await call(() => Api.optimize({ horizon: st.horizon, seed: st.seed, tz: new Date().getTimezoneOffset() }), x => { ui.err = x.message; });
    if (!alive()) return;
    go.disabled = false; go.classList.remove("busy");
    if (r) { st.run = r; ui.mode = "run"; } else ui.mode = "error";
    drawRight(); refreshRuns();
  };
  drawRight(); drawPast();
}
/* US20: the dialog is named after its heading, so a screen reader announces what opened. */
function openDlg(html, wide) {
  $("dlgBody").innerHTML = html; const d = $("dlg"), h = $("dlgBody").querySelector("h2");
  if (h) { h.id = "dlgTitle"; d.setAttribute("aria-labelledby", "dlgTitle"); } else d.removeAttribute("aria-labelledby");
  d.classList.toggle("wide", !!wide); if (!d.open) { if (d.showModal) d.showModal(); else d.setAttribute("open", ""); }
}
function closeDlg() { const d = $("dlg"); if (d.open) { if (d.close) d.close(); else d.removeAttribute("open"); } }

/* Boot */
const ALIASES = { "admin/dashboard": "analytics" }; // US15: /#admin/dashboard opens the analytics dashboard
const routeOf = () => { const h = location.hash.slice(1); return ALIASES[h] || h; };
/* Back from the confirmation link in the registration e-mail: Supabase adds the result to the URL fragment. */
try {
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get("access_token") || hp.get("error")) {
    loginMsg = hp.get("error") ? { kind: "err", text: (hp.get("error_description") || "The confirmation link is not valid.") + ". Log in to get a new link." }
      : { kind: "ok", text: "Your e-mail address is confirmed. You can log in now." };
    history.replaceState(null, "", location.pathname + location.search);
  }
} catch (e) {}
try { const h = routeOf(); if (ROUTES[h]) route = h; } catch (e) {}
/* US19: a shared report link (?from=…&to=…#analytics or #occupancy) opens the page for that period. If the visitor has
   to log in first, the page opens after the login; the usual role check decides whether they may see it. */
let sharedRoute = null;
try {
  const sp = new URLSearchParams(location.search), day = k => /^\d{4}-\d{2}-\d{2}$/.test(sp.get(k) || "") ? sp.get(k) : "";
  if (day("from") && day("to")) {
    if (route === "analytics") anState = { preset: "custom", from: day("from"), to: day("to") };
    if (route === "occupancy") occState = { building: sp.get("building") || "", type: sp.get("type") || "", from: day("from"), to: day("to") };
    if (["analytics", "occupancy"].includes(route) && !Api.hasToken()) sharedRoute = route;
  }
} catch (e) {}
window.addEventListener("popstate", () => { if (me && ["facilities", "analytics", "timetable"].includes(route) && routeOf() === route) render(); }); // Back / Forward between the two Facility management tabs
window.addEventListener("hashchange", () => { const h = routeOf(); if (ROUTES[h] && h !== route) { route = h; render(); } });
$("dlg").addEventListener("click", e => { if (e.target === $("dlg")) closeDlg(); });
render();
