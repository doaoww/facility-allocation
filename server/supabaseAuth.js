/* Registration and sign-in for self-registered accounts, through Supabase Auth (its REST API, no extra dependency).
   Supabase stores the password and sends the confirmation e-mail; this app never sees a stored password.
   Set SUPABASE_URL and SUPABASE_ANON_KEY (Supabase: Project Settings → API). Without them createSupabaseAuth()
   returns null and the app offers only the university sign-in. */
"use strict";

class AuthError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; } // kind: invalid | unconfirmed | exists | rejected | rate | down
}

function createSupabaseAuth(opts) {
  const o = opts || {};
  const base = String(o.url !== undefined ? o.url : process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = String(o.key !== undefined ? o.key : process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
  if (!base || !key) return null;
  if (!/^https?:\/\//.test(base)) throw new Error("SUPABASE_URL must be the project URL, e.g. https://<project-ref>.supabase.co");
  const doFetch = o.fetch || fetch;

  async function post(path, body) {
    let res;
    try {
      res = await doFetch(base + "/auth/v1" + path, { method: "POST", headers: { apikey: key, "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    } catch (e) { throw new AuthError("down", "The sign-in service cannot be reached."); }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const code = data.error_code || data.error || "", msg = data.msg || data.error_description || data.message || "The request was rejected.";
    if (res.status === 429 || /rate_limit/.test(code)) throw new AuthError("rate", msg);
    if (res.status >= 500) throw new AuthError("down", "The sign-in service is unavailable.");
    if (code === "email_not_confirmed") throw new AuthError("unconfirmed", msg);
    if (code === "invalid_credentials" || code === "invalid_grant") throw new AuthError("invalid", msg);
    if (code === "user_already_exists" || code === "email_exists") throw new AuthError("exists", msg);
    throw new AuthError("rejected", msg);
  }
  const redirect = to => to ? "?redirect_to=" + encodeURIComponent(to) : "";

  return {
    /* Creates the account; Supabase e-mails the confirmation link. Returns { confirmed } (true only when the
       project has "Confirm email" switched off). An address that is already registered and confirmed gets no e-mail;
       Supabase answers as if it worked, so the form cannot be used to find out who has an account. */
    async signUp({ email, password, name, redirectTo }) {
      const r = await post("/signup" + redirect(redirectTo), { email, password, data: { name } });
      const user = r.user || r;
      return { confirmed: !!(r.access_token || user.email_confirmed_at) };
    },
    /* Returns { email, name } for valid credentials of a confirmed account; throws AuthError otherwise. */
    async signIn(email, password) {
      const r = await post("/token?grant_type=password", { email, password });
      const user = r.user || {};
      return { email: String(user.email || email).toLowerCase(), name: String((user.user_metadata || {}).name || "").trim() };
    },
    async resend(email, redirectTo) { await post("/resend" + redirect(redirectTo), { type: "signup", email }); }
  };
}

module.exports = { createSupabaseAuth, AuthError };
