/* US13: the one place where notifications are composed, stored and e-mailed.
   service.js calls notify() wherever a booking changes state (submitted, approved, rejected, changes requested, modified,
   cancelled) and from the 24-hour reminder job; nothing else builds notification text.

   notify(t, event, outbox) runs inside the caller's transaction: it reads the recipient's preferences, stores the in-app
   notification and queues the e-mail in `outbox`. deliver(outbox) sends the queued e-mails after the transaction has
   committed, so a rolled-back change never mails anyone and a mail-server problem never undoes a booking change. */
"use strict";

const TYPES = ["Submitted", "Approved", "Rejected", "Changes Requested", "Modified", "Reminder", "Cancelled"];
const DEFAULT_PREFS = { email: true, inApp: true, reminders: true };
const TITLES = { Submitted: "Booking request submitted", Approved: "Booking approved", Rejected: "Booking rejected", "Changes Requested": "Changes requested for your booking",
  Modified: "Booking modified", Reminder: "Reminder: upcoming booking", Cancelled: "Booking cancelled" };

const iso = v => new Date(v).toISOString();
const escHtml = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* "Tue, 17 Nov 2026, 10:00–12:00 (GMT+5)" in the campus time zone (APP_TIMEZONE; the server's own zone if unset or invalid). */
function formatWhen(start, end, timeZone) {
  const make = tz => {
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" });
    const hm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    const zone = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(start)).find(p => p.type === "timeZoneName");
    const s = new Date(start), e = new Date(end), sameDay = day.format(s) === day.format(e);
    return `${day.format(s)}, ${hm.format(s)}–${sameDay ? "" : day.format(e) + ", "}${hm.format(e)}${zone ? ` (${zone.value})` : ""}`;
  };
  try { return make(timeZone || undefined); } catch (e) { return make(undefined); }
}

/* Pure: the stored notification for an event. `booking` is a bookings row as it is AFTER the change.
   ctx: { actor (display name of the staff member), note, via, fromRoom } */
function compose(type, booking, ctx, opts) {
  const c = ctx || {}, o = opts || {}, b = booking;
  const when = formatWhen(b.start_ts, b.end_ts, o.timeZone), room = b.facility_name, by = c.actor ? ` by ${c.actor}` : "";
  /* US17: the facility managers are told when a requester cancels or changes a confirmed booking (c.audience = "staff"). */
  const who = c.requester || "The requester";
  const lead = c.audience === "staff" ? {
    Cancelled: () => `${who} cancelled the confirmed booking ${b.id} for ${room}. The room is free again.`,
    Modified: () => `${who} changed the confirmed booking ${b.id}${c.fromRoom ? ` (was in ${c.fromRoom})` : ""}. ${c.reapproval ? "It needs approval again (Approvals)." : "It stays confirmed."}`
  }[type]() : {
    Submitted: () => `Your booking request ${b.id} for ${room} was submitted and is waiting for approval.`,
    Approved: () => `Your booking ${b.id} for ${room} was approved${by}. The room is confirmed for you.`,
    Rejected: () => `Your booking request ${b.id} for ${room} was rejected${by}.`,
    "Changes Requested": () => `Your booking request ${b.id} for ${room} was sent back${by}: please change it and submit it again (My requests).`,
    Modified: () => c.via === "optimization"
      ? `Your booking ${b.id} was moved${c.fromRoom ? ` from ${c.fromRoom}` : ""} to ${room}${by}. The date and time did not change.`
      : c.via === "edit" ? `Your booking ${b.id} was changed${by}. ${c.reapproval ? "It must be approved again; the room is held for you meanwhile." : b.status === "Approved" ? "It stays confirmed." : "It is waiting for approval."}`
      : `Your booking request ${b.id} was changed and submitted again. It is waiting for approval.`,
    Reminder: () => `Reminder: your booking ${b.id} in ${room} starts within 24 hours.`,
    Cancelled: () => c.via === "facility-delete" ? `Your booking ${b.id} was cancelled${by} because ${room} was removed from the catalogue.`
      : c.via === "facility-edit" ? `Your booking ${b.id} was cancelled${by} because ${room} is no longer available for it.`
      : c.via === "timetable" ? `Your booking ${b.id} for ${room} was cancelled because the official university timetable has a class in the room at that time. Please book another room or time.`
      : c.via === "staff" ? `Your booking ${b.id} for ${room} was cancelled${by}.`
      : `Your booking ${b.id} for ${room} was cancelled at your request.`
  }[type]().replace(/\.\.(?=\s|$)/g, "."); // a name such as "Timur I." already ends the sentence
  const noteLabel = type === "Rejected" || type === "Cancelled" ? "Reason" : "Note";
  const facts = [["Booking ID", b.id], ["Room", room], ["Date and time", when], ["Purpose", b.purpose], ["Status", b.status], ...(c.note ? [[noteLabel, c.note]] : [])];
  return {
    type, title: TITLES[type], lead, facts,
    message: `${lead}\n\n${facts.map(([k, v]) => `${k}: ${v}`).join("\n")}`,
    data: { bookingId: b.id, room, start: iso(b.start_ts), end: iso(b.end_ts), purpose: b.purpose, attendees: b.attendees, status: b.status,
      note: c.note || null, actor: c.actor || null, fromRoom: c.fromRoom || null }
  };
}

function emailOf(n, user, opts) {
  const o = opts || {}, hello = `Hello ${user.name},`;
  const link = o.appUrl ? `${String(o.appUrl).replace(/\/+$/, "")}/#requests` : null;
  const foot = "You receive this e-mail because e-mail notifications are switched on in your Campus Facility Allocation account (Notifications → Preferences).";
  return {
    to: user.email,
    subject: `${n.title}: ${n.data.bookingId} · ${n.data.room}`,
    text: `${hello}\n\n${n.message}\n${link ? `\nOpen your requests: ${link}\n` : ""}\n${foot}\n`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px">
<p>${escHtml(hello)}</p><p>${escHtml(n.lead)}</p>
<table style="border-collapse:collapse;margin:12px 0">${n.facts.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#6a6a6a">${escHtml(k)}</td><td style="padding:4px 0"><b>${escHtml(v)}</b></td></tr>`).join("")}</table>
${link ? `<p><a href="${escHtml(link)}">Open your requests</a></p>` : ""}<p style="font-size:12px;color:#6a6a6a">${escHtml(foot)}</p></div>`
  };
}

const toPrefs = r => r ? { email: r.email_enabled, inApp: r.inapp_enabled, reminders: r.reminders_enabled } : { ...DEFAULT_PREFS };

function createNotifier({ db, now, mailer, timeZone, appUrl, log }) {
  log = log || console;
  const opts = { timeZone, appUrl };

  /* Stores the notification for the booking's requester (or for event.to, a staff member) according to their
     preferences. Returns the stored row id, or null when the user has switched every channel (or reminders) off. */
  async function notify(t, event, outbox) {
    const b = event.booking;
    const user = (await t.query(`SELECT u.username, u.name, u.email, p.email_enabled, p.inapp_enabled, p.reminders_enabled
                                 FROM users u LEFT JOIN notification_prefs p ON p.user_id = u.username WHERE u.username = $1`, [event.to || b.username])).rows[0];
    if (!user) return null;
    const prefs = user.email_enabled == null ? { ...DEFAULT_PREFS } : toPrefs(user);
    if (event.type === "Reminder" && !prefs.reminders) return null;
    if (!prefs.email && !prefs.inApp) return null;
    const n = compose(event.type, b, event, opts);
    const id = (await t.query(`INSERT INTO notifications (user_id, booking_id, type, title, message, data, in_app, email_status, is_read, created_at)
                               VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,false,$9) RETURNING id`,
      [user.username, b.id, n.type, n.title, n.message, JSON.stringify(n.data), prefs.inApp, prefs.email ? "queued" : "off", new Date(now())])).rows[0].id;
    if (prefs.email && outbox) outbox.push({ id, mail: emailOf(n, user, opts) });
    return id;
  }

  /* Sends the queued e-mails (after commit) and records the outcome per notification. Never throws. */
  async function deliver(outbox) {
    const out = { sent: 0, logged: 0, failed: 0 };
    for (const job of outbox || []) {
      let status;
      try { status = (await mailer.send(job.mail)).status === "sent" ? "sent" : "logged"; }
      catch (e) { status = "failed"; log.error(`[mail] could not send "${job.mail.subject}" to ${job.mail.to}: ${e.message}`); }
      out[status]++;
      try { await db.query("UPDATE notifications SET email_status = $2 WHERE id = $1", [job.id, status]); } catch (e) { log.error(e); }
    }
    return out;
  }

  return { notify, deliver };
}

module.exports = { createNotifier, compose, emailOf, formatWhen, toPrefs, TYPES, TITLES, DEFAULT_PREFS };
