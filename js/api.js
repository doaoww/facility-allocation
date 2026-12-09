/* Browser client for the REST API in server/server.js. Keeps the session token and turns HTTP errors into ApiError. */
"use strict";
const Api = (() => {
  const KEY = "cfa-token";
  let token = null;
  try { token = sessionStorage.getItem(KEY); } catch (e) {}
  const setToken = t => { token = t; try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch (e) {} };

  class ApiError extends Error { constructor(code, message, extra) { super(message); this.code = code; this.extra = extra || {}; } }

  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) { throw new ApiError("NETWORK", "Cannot reach the server. Is it running?"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.code === "EXPIRED" || data.code === "UNAUTH") setToken(null);
      const { code, message, ...extra } = data;
      throw new ApiError(code || "SERVER", message || "Something went wrong.", extra);
    }
    return data;
  }
  const qs = o => Object.entries(o).filter(([, v]) => v !== "" && v != null && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(Array.isArray(v) ? v.join(",") : v)).join("&");

  async function fetchFile(path, o) {
    let res;
    try { res = await fetch(path + "?" + qs(o || {}), { headers: token ? { authorization: "Bearer " + token } : {} }); }
    catch (e) { throw new ApiError("NETWORK", "Cannot reach the server. Is it running?"); }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.code === "EXPIRED" || data.code === "UNAUTH") setToken(null);
      const { code, message, ...extra } = data;
      throw new ApiError(code || "SERVER", message || "Something went wrong.", extra);
    }
    const name = ((res.headers.get("content-disposition") || "").match(/filename="([^"]+)"/) || [])[1] || path.split("/").pop();
    return { name, blob: await res.blob() };
  }
  function saveFile(f) {
    const url = URL.createObjectURL(f.blob), a = document.createElement("a");
    a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return f;
  }

  return {
    ApiError,
    hasToken: () => !!token,
    meta: () => call("GET", "/api/meta"),
    async login(username, password) { const r = await call("POST", "/api/login", { username, password }); setToken(r.token); return r; },
    register: a => call("POST", "/api/register", a),
    resendConfirmation: email => call("POST", "/api/register/resend", { email }),
    async logout() { try { await call("POST", "/api/logout"); } finally { setToken(null); } },
    me: () => call("GET", "/api/me"),
    dashboard: () => call("GET", "/api/dashboard"),
    users: () => call("GET", "/api/users"),
    setRole: (username, role) => call("PUT", `/api/users/${encodeURIComponent(username)}/role`, { role }),
    logs: () => call("GET", "/api/logs"),
    facilities: () => call("GET", "/api/facilities"),
    saveFacility: f => f.id ? call("PUT", `/api/facilities/${encodeURIComponent(f.id)}`, f) : call("POST", "/api/facilities", f),
    futureBookings: id => call("GET", `/api/facilities/${encodeURIComponent(id)}/future-bookings`),
    deleteFacility: (id, force) => call("DELETE", `/api/facilities/${encodeURIComponent(id)}${force ? "?force=1" : ""}`),
    /* US14: equipment catalogue */
    equipment: () => call("GET", "/api/equipment"),
    saveEquipment: e => e.id ? call("PUT", `/api/equipment/${encodeURIComponent(e.id)}`, { name: e.name }) : call("POST", "/api/equipment", { name: e.name }),
    deleteEquipment: (id, force) => call("DELETE", `/api/equipment/${encodeURIComponent(id)}${force ? "?force=1" : ""}`),
    assistant: message => call("POST", "/api/assistant", { message, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    search: f => call("GET", "/api/search?" + qs(f)),
    searchOptions: () => call("GET", "/api/search/options"),
    facility: id => call("GET", `/api/catalogue/${encodeURIComponent(id)}`),
    bookings: all => call("GET", "/api/bookings" + (all ? "?all=1" : "")),
    book: b => call("POST", "/api/bookings", b),
    approvals: () => call("GET", "/api/approvals"),
    resubmit: (id, b) => call("PUT", `/api/bookings/${encodeURIComponent(id)}`, b),
    /* US17: cancel (staff give a reason) or change a booking */
    cancelBooking: (id, reason) => call("POST", `/api/bookings/${encodeURIComponent(id)}/cancel`, { reason: reason || "" }),
    modifyBooking: (id, b) => call("PUT", `/api/bookings/${encodeURIComponent(id)}`, b),
    /* US16: timetable import, log and conflict report */
    timetable: () => call("GET", "/api/timetable"),
    importTimetable: body => call("POST", "/api/timetable/import", body || {}),
    resolveConflict: id => call("POST", `/api/timetable/conflicts/${encodeURIComponent(id)}/resolve`),
    /* US18: feedback */
    submitFeedback: f => call("POST", "/api/feedback", f),
    feedback: o => call("GET", "/api/feedback?" + qs(o || {})),
    forecast: o => call("GET", "/api/forecast?" + qs(o)),
    setEnrollment: (term, students) => call("PUT", `/api/enrollment/${encodeURIComponent(term)}`, { students }),
    occupancy: o => call("GET", "/api/occupancy?" + qs(o)),
    /* US10 / US19: file downloads. The file is fetched with the session token (never a token in the URL) and handed to
       the browser. exportFile(kind, format, query) returns { name, blob }; saveFile() starts the download. */
    occupancyCsv: o => fetchFile("/api/export/occupancy.csv", o).then(f => saveFile(f).name),
    exportFile: (kind, format, o) => fetchFile(`/api/export/${kind}.${format}`, o),
    saveFile,
    decide: (id, decision, note) => call("POST", `/api/bookings/${encodeURIComponent(id)}/decision`, { decision, note }),
    recommend: r => call("POST", "/api/recommendations", r),
    /* US11 */
    optimize: o => call("POST", "/api/optimization/runs", o),
    optimizationRuns: () => call("GET", "/api/optimization/runs"),
    optimizationRun: id => call("GET", `/api/optimization/runs/${encodeURIComponent(id)}`),
    applyOptimization: (id, ids, allowConfirmed) => call("POST", `/api/optimization/runs/${encodeURIComponent(id)}/apply`, { ids, allowConfirmed: !!allowConfirmed }),
    discardOptimization: id => call("POST", `/api/optimization/runs/${encodeURIComponent(id)}/discard`),
    /* US12: two separate feeds, both filtered by date range */
    myCalendar: (from, to) => call("GET", "/api/calendar/my?" + qs({ from, to })),
    roomCalendar: (id, from, to) => call("GET", `/api/calendar/room/${encodeURIComponent(id)}?` + qs({ from, to })),
    /* US15: admin analytics dashboard */
    analytics: o => call("GET", "/api/analytics?" + qs(o)),
    /* US13: in-app notifications and preferences */
    notifications: o => call("GET", "/api/notifications?" + qs(o || {})),
    readNotification: id => call("POST", `/api/notifications/${encodeURIComponent(id)}/read`),
    readAllNotifications: () => call("POST", "/api/notifications/read-all"),
    notificationPrefs: () => call("GET", "/api/notifications/preferences"),
    setNotificationPrefs: p => call("PUT", "/api/notifications/preferences", p),
    demo: {
      reminders: () => call("POST", "/api/demo/reminders"),
      reset: () => call("POST", "/api/demo/reset"),
      sso: down => call("POST", "/api/demo/sso", { down }),
      idle: () => call("POST", "/api/demo/idle")
    }
  };
})();
