/* US18 — Feedback on Recommendations & Allocations. The three QA scenarios (a user rates a completed booking; a second
   rating for the same booking is not created; the admin sees the aggregated feedback and the individual comments) and the
   rules: 1–5 stars with an optional comment, one record per booking or recommendation, linked to user_id and
   booking_id / recommendation_id, aggregated on the analytics dashboard, individual feedback visible to Admin and
   Facility Manager only. PGlite in memory. */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset, weekdayAt, seedFeedback } = require("../server/seed");
const { createService } = require("../server/service");
const { DEMO_PASSWORD: PW } = require("../server/sso");
const { buildApp } = require("../server/server");

const START = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00 local time
const OCT = { from: "2026-10-01", to: "2026-10-05" }, SEP = { from: "2026-09-01", to: "2026-09-30" };
let db, api, clock;
const at = (days, hh, mm) => weekdayAt(clock, days, hh, mm).toISOString();
const login = async u => (await api.login(u, PW)).token;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
const idOf = async name => (await rows("SELECT id FROM facilities WHERE name = $1 OR name LIKE $2", [name, name + " %"]))[0].id;
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
/* the user's completed (past, confirmed) bookings from the demo data, oldest first: student 1 (E205), faculty 2 (F113), manager 1 (G305) */
const completed = async user => (await rows("SELECT id, facility_name FROM bookings WHERE username = $1 AND status = 'Approved' AND end_ts < $2 ORDER BY end_ts", [user, new Date(clock)]));
const count = async () => (await rows("SELECT count(*)::int AS n FROM feedback"))[0].n;

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { clock = START; api = createService({ db, now: () => clock, timetableUrl: "" }); await reset(db, clock); });

describe("US18 — QA scenarios", () => {
  test("Scenario 1: a completed booking that is not rated yet, the user selects 4 stars and writes a comment → the feedback is stored and the widget becomes read-only", async () => {
    const student = await login("student");
    const [past] = await completed("student");
    const before = (await api.listBookings(student)).find(b => b.id === past.id);
    assert.equal(before.feedback, null, "not rated yet: the list offers the rating");
    assert.ok((await api.dashboard(student)).toRate.some(b => b.id === past.id), "the dashboard prompts for it");

    const fb = await api.submitFeedback(student, { bookingId: past.id, rating: 4, comment: "  Quiet room, but the Wi-Fi was weak.  " });
    assert.deepEqual({ rating: fb.rating, comment: fb.comment, bookingId: fb.bookingId, recommendationId: fb.recommendationId },
      { rating: 4, comment: "Quiet room, but the Wi-Fi was weak.", bookingId: past.id, recommendationId: null });
    const [stored] = await rows("SELECT user_id, booking_id, recommendation_id, rating, comment, created_at FROM feedback");
    assert.deepEqual([stored.user_id, stored.booking_id, stored.recommendation_id, stored.rating, new Date(stored.created_at).getTime()], ["student", past.id, null, 4, clock]);

    // the booking now carries the rating, which is what makes the widget read-only; the prompt is gone
    const after = (await api.listBookings(student)).find(b => b.id === past.id);
    assert.deepEqual([after.feedback.rating, after.feedback.comment], [4, "Quiet room, but the Wi-Fi was weak."]);
    assert.ok(!(await api.dashboard(student)).toRate.some(b => b.id === past.id));
    // a comment is optional
    const faculty = await login("faculty"), [f1] = await completed("faculty");
    assert.equal((await api.submitFeedback(faculty, { bookingId: f1.id, rating: "5" })).comment, "");
  });

  test("Scenario 2: the user already submitted feedback for a booking and tries again → no second record; the existing rating is shown", async () => {
    const student = await login("student");
    const [past] = await completed("student");
    await api.submitFeedback(student, { bookingId: past.id, rating: 4, comment: "Good" });
    for (const rating of [1, 4, 5]) {
      const e = await rejects(api.submitFeedback(student, { bookingId: past.id, rating, comment: "Changed my mind" }), "ALREADY_RATED");
      assert.deepEqual([e.extra.feedback.rating, e.extra.feedback.comment, e.extra.feedback.bookingId], [4, "Good", past.id], "the existing rating comes back");
    }
    assert.equal(await count(), 1);
    assert.deepEqual((await rows("SELECT rating, comment FROM feedback"))[0], { rating: 4, comment: "Good" });
    // two requests at the same moment still give one record (unique index)
    const faculty = await login("faculty"), [f1] = await completed("faculty");
    const both = await Promise.allSettled([api.submitFeedback(faculty, { bookingId: f1.id, rating: 5 }), api.submitFeedback(faculty, { bookingId: f1.id, rating: 2 })]);
    assert.deepEqual(both.map(r => r.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(await count(), 2);
  });

  test("Scenario 3: several users have left ratings → the admin's analytics dashboard shows the average and the number of ratings, and the comments in a detail view", async () => {
    const student = await login("student"), faculty = await login("faculty"), mgr = await login("manager"), admin = await login("admin");
    const [s1] = await completed("student"), [f1, f2] = await completed("faculty"), [m1] = await completed("manager");
    await api.submitFeedback(student, { bookingId: s1.id, rating: 4, comment: "Quiet room" });
    await api.submitFeedback(faculty, { bookingId: f1.id, rating: 5, comment: "Great lecture hall" });
    await api.submitFeedback(faculty, { bookingId: f2.id, rating: 2, comment: "The projector failed" });
    await api.submitFeedback(mgr, { bookingId: m1.id, rating: 3 });

    const F = (await api.analytics(admin, OCT)).feedback;
    assert.deepEqual({ count: F.count, average: F.average, comments: F.comments, bookings: F.bookings, recommendations: F.recommendations },
      { count: 4, average: 3.5, comments: 3, bookings: { count: 4, average: 3.5 }, recommendations: { count: 0, average: null } });
    assert.deepEqual(F.distribution, [{ stars: 1, count: 0 }, { stars: 2, count: 1 }, { stars: 3, count: 1 }, { stars: 4, count: 1 }, { stars: 5, count: 1 }]);
    const [{ avg, n }] = await rows("SELECT avg(rating)::float8 AS avg, count(*)::int AS n FROM feedback");
    assert.deepEqual([F.average, F.count], [avg, n], "the same figures as the feedback table");
    assert.equal((await api.analytics(mgr, OCT)).feedback.count, 4, "the Facility Manager sees it too");

    // the detail view: every rating with its comment, who left it and what for
    const d = await api.listFeedback(admin, OCT);
    assert.equal(d.items.length, 4);
    const bad = d.items.find(x => x.rating === 2);
    assert.deepEqual({ kind: bad.kind, comment: bad.comment, userName: bad.userName, bookingId: bad.bookingId, room: bad.room }, { kind: "booking", comment: "The projector failed", userName: "Dr. Bekov", bookingId: f2.id, room: f2.facility_name });
    assert.deepEqual(d.rooms.find(r => r.name === f1.facility_name), { name: f1.facility_name, count: 2, average: 3.5 });
    assert.equal(d.rooms[0].average, Math.min(...d.rooms.map(r => r.average)), "lowest-rated room first");

    // the period filter applies to the feedback like to everything else on the dashboard
    const sep = (await api.analytics(admin, SEP)).feedback;
    assert.deepEqual([sep.count, sep.average], [0, null]);
    assert.equal((await api.listFeedback(admin, SEP)).items.length, 0);
    assert.equal((await api.listFeedback(admin, {})).items.length, 4);
  });
});

describe("US18 — rules", () => {
  test("the rating must be a whole number from 1 to 5; the comment is optional and limited", async () => {
    const student = await login("student");
    const [past] = await completed("student");
    for (const rating of [0, 6, -1, 4.5, "10", "abc", "", null, undefined, true, [5]])
      await rejects(api.submitFeedback(student, { bookingId: past.id, rating }), "VALIDATION");
    await rejects(api.submitFeedback(student, { bookingId: past.id, rating: 5, comment: "x".repeat(501) }), "VALIDATION");
    await rejects(api.submitFeedback(student, { rating: 5 }), "VALIDATION");
    await rejects(api.submitFeedback(student, { bookingId: past.id, recommendationId: 1, rating: 5 }), "VALIDATION");
    await rejects(api.submitFeedback(null, { bookingId: past.id, rating: 5 }), "UNAUTH");
    assert.equal(await count(), 0);
    await assert.rejects(db.query("INSERT INTO feedback (user_id, booking_id, rating, created_at) VALUES ('student', $1, 6, now())", [past.id]), "the database refuses it as well");
    for (const rating of [1, 5]) { await db.query("DELETE FROM feedback"); assert.equal((await api.submitFeedback(student, { bookingId: past.id, rating })).rating, rating); }
  });

  test("only the requester can rate a booking, and only once it has taken place", async () => {
    let student2 = await login("student2");
    const mgr = await login("manager");
    const [theirs] = await completed("student");
    await rejects(api.submitFeedback(student2, { bookingId: theirs.id, rating: 1 }), "NOT_FOUND");
    await rejects(api.submitFeedback(student2, { bookingId: "REQ-2026-9999", rating: 1 }), "NOT_FOUND");

    const b = await api.createBooking(student2, { facilityId: await idOf("D102"), start: at(2, 9), end: at(2, 10), purpose: "Study group", attendees: 6 });
    await rejects(api.submitFeedback(student2, { bookingId: b.id, rating: 5 }), "VALIDATION"); // still pending
    await api.decideBooking(mgr, b.id, "Approved");
    assert.match((await rejects(api.submitFeedback(student2, { bookingId: b.id, rating: 5 }), "VALIDATION")).message, /once it has taken place/);
    const c = await api.createBooking(student2, { facilityId: await idOf("D103"), start: at(3, 9), end: at(3, 10), purpose: "Cancelled later", attendees: 6 });
    await api.cancelBooking(student2, c.id);

    clock = new Date(at(4, 9)).getTime(); // both are over now
    student2 = await login("student2");
    assert.deepEqual((await api.dashboard(student2)).toRate.map(x => x.id), [b.id]);
    await rejects(api.submitFeedback(student2, { bookingId: c.id, rating: 5 }), "VALIDATION"); // a cancelled booking never took place
    assert.equal((await api.submitFeedback(student2, { bookingId: b.id, rating: 5 })).bookingId, b.id);
    assert.deepEqual((await api.dashboard(student2)).toRate, []);
  });

  test("a recommendation list can be rated once by the user it was shown to; the rating is stored with the recommendation_id", async () => {
    const student = await login("student"), other = await login("student2"), admin = await login("admin");
    const r = await api.recommend(student, { capacity: 10, equipment: ["Projector"], start: at(2, 9), end: at(2, 10) });
    assert.ok(Number.isInteger(r.recommendationId) && r.results.length > 0);
    const [rec] = await rows("SELECT user_id, params, results FROM recommendations WHERE id = $1", [r.recommendationId]);
    assert.equal(rec.user_id, "student");
    const stored = typeof rec.results === "string" ? JSON.parse(rec.results) : rec.results;
    assert.deepEqual(stored.map(x => x.id), r.results.map(x => x.id), "the list as it was shown");

    await rejects(api.submitFeedback(other, { recommendationId: r.recommendationId, rating: 1 }), "NOT_FOUND");
    await rejects(api.submitFeedback(student, { recommendationId: 999999, rating: 1 }), "NOT_FOUND");
    const fb = await api.submitFeedback(student, { recommendationId: r.recommendationId, rating: 5, comment: "The first room was exactly right" });
    assert.deepEqual([fb.recommendationId, fb.bookingId, fb.rating], [r.recommendationId, null, 5]);
    const e = await rejects(api.submitFeedback(student, { recommendationId: r.recommendationId, rating: 1 }), "ALREADY_RATED");
    assert.equal(e.extra.feedback.rating, 5);
    assert.deepEqual((await rows("SELECT user_id, booking_id, recommendation_id, rating FROM feedback"))[0], { user_id: "student", booking_id: null, recommendation_id: r.recommendationId, rating: 5 });

    // a new search is a new list; a search without results has nothing to rate
    const again = await api.recommend(student, { capacity: 10, start: at(2, 9), end: at(2, 10) });
    assert.notEqual(again.recommendationId, r.recommendationId);
    assert.equal((await api.submitFeedback(student, { recommendationId: again.recommendationId, rating: 3 })).rating, 3);
    assert.equal((await api.recommend(student, { capacity: 50, equipment: ["Fume hood"], start: at(2, 10), end: at(2, 11) })).recommendationId, null);

    const [s1] = await completed("student");
    await api.submitFeedback(student, { bookingId: s1.id, rating: 2 });
    const F = (await api.analytics(admin, OCT)).feedback;
    assert.deepEqual([F.count, F.bookings, F.recommendations], [3, { count: 1, average: 2 }, { count: 2, average: 4 }]);
    const item = (await api.listFeedback(admin, OCT)).items.find(x => x.recommendationId === r.recommendationId);
    assert.deepEqual([item.kind, item.room, item.userName], ["recommendation", r.results[0].name, "Aruzhan K."]);
    assert.ok(item.detail.includes("best match " + r.results[0].name));
  });

  test("individual feedback is visible to Admin and Facility Manager only, never to other regular users", async () => {
    const student = await login("student"), other = await login("student2"), faculty = await login("faculty");
    const [s1] = await completed("student");
    await api.submitFeedback(student, { bookingId: s1.id, rating: 1, comment: "Private remark" });
    for (const tok of [student, other, faculty]) {
      await rejects(api.listFeedback(tok, OCT), "ACCESS_DENIED");
      await rejects(api.analytics(tok, OCT), "ACCESS_DENIED");
    }
    // nothing another user can load mentions it: their own requests, the room's calendar and its detail page
    const e205 = await idOf("E205"), from = new Date(clock - 7 * 86400e3).toISOString(), to = new Date(clock + 86400e3).toISOString();
    const seen = JSON.stringify([await api.listBookings(other), await api.roomCalendar(other, e205, { from, to }), await api.facility(other, e205), await api.dashboard(other), await api.search(other, {})]);
    assert.ok(!seen.includes("Private remark") && !seen.includes('"feedback":{'));
    assert.ok(JSON.stringify(await api.listBookings(student)).includes("Private remark"), "the author sees their own rating");
  });

  test("demo data: two ratings are seeded once, and only into an empty feedback table", async () => {
    assert.equal(await seedFeedback(db, clock), 2);
    assert.equal(await seedFeedback(db, clock), 0);
    assert.deepEqual((await rows("SELECT user_id, rating FROM feedback ORDER BY user_id")), [{ user_id: "faculty", rating: 5 }, { user_id: "manager", rating: 3 }]);
    assert.equal((await api.dashboard(await login("faculty"))).toRate.length, 1, "one of the two completed bookings is left to rate");
  });
});

describe("US18 — HTTP API", () => {
  let server, base;
  before(async () => { server = buildApp(createService({ db, now: () => clock, timetableUrl: "" })).listen(0); base = `http://127.0.0.1:${server.address().port}`; });
  after(() => server.close());
  const call = (method, p, token, body) => fetch(base + p, { method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });

  test("POST /api/feedback stores a rating once (409 with the existing one afterwards); GET /api/feedback is staff-only", async () => {
    const student = await login("student"), admin = await login("admin");
    const [past] = await completed("student");
    assert.equal((await call("POST", "/api/feedback", student, { bookingId: past.id, rating: 9 })).status, 400);
    const ok = await call("POST", "/api/feedback", student, { bookingId: past.id, rating: 4, comment: "Fine" });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).rating, 4);
    const dup = await call("POST", "/api/feedback", student, { bookingId: past.id, rating: 1 });
    assert.equal(dup.status, 409);
    const body = await dup.json();
    assert.deepEqual([body.code, body.feedback.rating], ["ALREADY_RATED", 4]);
    assert.equal((await call("GET", "/api/feedback", student)).status, 403);
    assert.equal((await call("POST", "/api/feedback", null, { bookingId: past.id, rating: 4 })).status, 401);
    const list = await call("GET", "/api/feedback?from=2026-10-01&to=2026-10-05", admin);
    assert.equal(list.status, 200);
    assert.equal((await list.json()).items[0].comment, "Fine");
  });
});
