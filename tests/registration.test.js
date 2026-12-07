/* Registration and sign-in for self-registered accounts. Supabase Auth is replaced by a small in-memory fake with the
   same interface as server/supabaseAuth.js; the client itself is tested against a fake fetch.
   Run:  npm test */
const { test, describe, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { connect, migrate } = require("../server/db");
const { reset } = require("../server/seed");
const { createService, MAX_FAILS } = require("../server/service");
const { createSupabaseAuth, AuthError } = require("../server/supabaseAuth");
const { DEMO_PASSWORD } = require("../server/sso");

const START = new Date(2026, 9, 5, 9, 0).getTime();
let db, api, auth;
const rows = (sql, p) => db.query(sql, p).then(r => r.rows);
async function rejects(promise, code) {
  try { await promise; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; }
  assert.fail("expected an error " + code);
}
function fakeAuth() {
  const users = new Map(), sent = [];
  return {
    users, sent, down: false,
    confirm(email) { users.get(email).confirmed = true; },
    async signUp({ email, password, name, redirectTo }) {
      if (this.down) throw new AuthError("down", "down");
      if (!users.has(email)) { users.set(email, { password, name, confirmed: false }); sent.push({ email, redirectTo }); }
      return { confirmed: false };
    },
    async signIn(email, password) {
      if (this.down) throw new AuthError("down", "down");
      const u = users.get(email);
      if (!u || u.password !== password) throw new AuthError("invalid", "Invalid login credentials");
      if (!u.confirmed) throw new AuthError("unconfirmed", "Email not confirmed");
      return { email, name: u.name };
    },
    async resend(email, redirectTo) { if (users.has(email)) sent.push({ email, redirectTo }); }
  };
}
const NEW = { name: "Dana  Akhmetova", email: "Dana@Example.com", password: "correct-horse" };

before(async () => { db = await connect({ url: "", memory: true }); await migrate(db); });
after(async () => { await db.close(); });
beforeEach(async () => { auth = fakeAuth(); api = createService({ db, now: () => START, auth }); await reset(db, START); });

describe("Registration", () => {
  test("registering asks Supabase to create the account and send the confirmation e-mail", async () => {
    const r = await api.register(NEW, "http://localhost:3000/");
    assert.deepEqual(r, { ok: true, email: "dana@example.com", needsConfirmation: true });
    assert.deepEqual(auth.sent, [{ email: "dana@example.com", redirectTo: "http://localhost:3000/" }]);
    assert.equal(auth.users.get("dana@example.com").name, "Dana Akhmetova");
    assert.equal((await rows("SELECT * FROM users WHERE username = 'dana@example.com'")).length, 0, "no local user before the first sign-in");
  });
  test("the password is never written to the database", async () => {
    await api.register(NEW);
    auth.confirm("dana@example.com");
    await api.login("dana@example.com", NEW.password);
    for (const t of ["users", "sessions", "login_log", "audit_log"])
      assert.ok(!JSON.stringify(await rows(`SELECT * FROM ${t}`)).includes(NEW.password), t + " does not contain the password");
  });
  test("invalid input is rejected before Supabase is called", async () => {
    await rejects(api.register({ ...NEW, name: "D" }), "VALIDATION");
    await rejects(api.register({ ...NEW, email: "not-an-email" }), "VALIDATION");
    await rejects(api.register({ ...NEW, password: "short" }), "VALIDATION");
    assert.equal(auth.users.size, 0);
  });
  test("signing in before the e-mail is confirmed is refused and does not count as a failed attempt", async () => {
    await api.register(NEW);
    const e = await rejects(api.login("dana@example.com", NEW.password), "UNCONFIRMED");
    assert.equal(e.extra.email, "dana@example.com");
    assert.equal((await rows("SELECT * FROM login_locks")).length, 0);
    assert.equal((await rows("SELECT * FROM sessions")).length, 0);
  });
  test("the confirmation e-mail can be requested again", async () => {
    await api.register(NEW, "http://x/");
    await api.resendConfirmation("DANA@example.com", "http://x/");
    assert.equal(auth.sent.length, 2);
  });
  test("after confirming, the user signs in with the e-mail address and gets the Student role", async () => {
    await api.register(NEW);
    auth.confirm("dana@example.com");
    const r = await api.login("Dana@Example.com", NEW.password);
    assert.equal(r.redirect, "dashboard");
    const me = await api.me(r.token);
    assert.deepEqual([me.username, me.name, me.email, me.role], ["dana@example.com", "Dana Akhmetova", "dana@example.com", "Student"]);
  });
  test("a role given by an admin is kept at the next sign-in", async () => {
    await api.register(NEW);
    auth.confirm("dana@example.com");
    await api.login("dana@example.com", NEW.password);
    const admin = (await api.login("admin", DEMO_PASSWORD)).token;
    await api.setRole(admin, "dana@example.com", "Faculty");
    assert.equal((await api.login("dana@example.com", NEW.password)).user.role, "Faculty");
  });
  test("wrong passwords for a registered account are rate limited like any other", async () => {
    await api.register(NEW);
    auth.confirm("dana@example.com");
    for (let i = 0; i < MAX_FAILS; i++) await rejects(api.login("dana@example.com", "wrong"), "INVALID");
    await rejects(api.login("dana@example.com", NEW.password), "RATE_LIMIT");
  });
  test("an outage of the sign-in service is reported, not treated as a wrong password", async () => {
    await api.register(NEW);
    auth.down = true;
    await rejects(api.login("dana@example.com", NEW.password), "SSO_DOWN");
    await rejects(api.register({ ...NEW, email: "other@example.com" }), "SSO_DOWN");
    assert.equal((await rows("SELECT * FROM login_locks")).length, 0);
  });
  test("without Supabase settings registration is off and university sign-in still works", async () => {
    const plain = createService({ db, now: () => START, auth: null });
    assert.equal(plain.registrationEnabled(), false);
    await rejects(plain.register(NEW), "NOT_CONFIGURED");
    await rejects(plain.login("dana@example.com", NEW.password), "INVALID");
    assert.equal((await plain.login("student", DEMO_PASSWORD)).redirect, "dashboard");
  });
});

describe("Supabase Auth client", () => {
  const client = (status, body, calls) => createSupabaseAuth({ url: "https://proj.supabase.co/", key: "anon-key",
    fetch: async (url, init) => { calls.push({ url, init }); return { ok: status < 300, status, json: async () => body }; } });
  test("is off when the URL or the key is missing", () => {
    assert.equal(createSupabaseAuth({ url: "", key: "k" }), null);
    assert.equal(createSupabaseAuth({ url: "https://proj.supabase.co", key: "" }), null);
  });
  test("sign-up posts to /auth/v1/signup with the key, the name and the redirect address", async () => {
    const calls = [];
    const r = await client(200, { id: "1", email: "a@b.co", confirmation_sent_at: "2026-01-01" }, calls)
      .signUp({ email: "a@b.co", password: "pw123456", name: "A B", redirectTo: "http://localhost:3000/" });
    assert.equal(r.confirmed, false);
    assert.equal(calls[0].url, "https://proj.supabase.co/auth/v1/signup?redirect_to=http%3A%2F%2Flocalhost%3A3000%2F");
    assert.equal(calls[0].init.headers.apikey, "anon-key");
    assert.deepEqual(JSON.parse(calls[0].init.body), { email: "a@b.co", password: "pw123456", data: { name: "A B" } });
  });
  test("sign-in returns the e-mail and the registered name", async () => {
    const r = await client(200, { access_token: "t", user: { email: "A@b.co", user_metadata: { name: "A B" } } }, []).signIn("a@b.co", "pw");
    assert.deepEqual(r, { email: "a@b.co", name: "A B" });
  });
  test("Supabase errors are mapped to kinds", async () => {
    const kind = async (status, body) => { try { await client(status, body, []).signIn("a@b.co", "pw"); } catch (e) { return e.kind; } };
    assert.equal(await kind(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" }), "invalid");
    assert.equal(await kind(400, { error_code: "email_not_confirmed", msg: "Email not confirmed" }), "unconfirmed");
    assert.equal(await kind(429, { error_code: "over_email_send_rate_limit", msg: "slow down" }), "rate");
    assert.equal(await kind(422, { error_code: "weak_password", msg: "Password is too weak" }), "rejected");
    assert.equal(await kind(503, {}), "down");
  });
});
