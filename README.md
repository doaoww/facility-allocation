# Campus Facility Allocation — User Stories 1–20

Facility Allocation System with a Node.js (Express) backend on PostgreSQL.

| # | User story | Where in the app |
|---|-----------|------------------|
| US1 | Login & Authentication | Login page, 30-minute session timeout, logout, rate-limited sign-in |
| US2 | User Role Management | Users & roles (Admin only); Access Denied for other roles; role-based booking limits |
| US3 | Facility Inventory Management | Facility management (Admin / Facility Manager): create, edit, delete |
| US4 | Search & Browse Facilities | Find a room: filters, availability status, facility detail, relaxation suggestions |
| US5 | Request Facility Allocation | Book a room → request saved as Pending with a request ID; My requests |
| US6 | Intelligent Room Recommendations | Recommendations: ranked free rooms with match % and reasons → pre-filled booking |
| — | Request Approval | Approvals (Admin / Facility Manager): approve or reject Pending requests (reason required to reject); decision shown in My requests |
| — | Booking Conflict Detection | Rejects overlapping room bookings, the same person in two rooms at once, and too many attendees; re-checked on approval; editing a room's seats/status lists the bookings it would break (Admin may save and cancel them); a database trigger blocks overlaps even outside the app |
| US9 | Demand Forecasting | Forecast (Admin / Facility Manager): predicted utilisation per room type and room for the coming weeks, calendar- and enrollment-adjusted, with an 80% range |
| US10 | Occupancy Analysis | Occupancy (Admin / Facility Manager): utilisation of confirmed bookings per room and building (maintenance periods excluded), filters for building, type and dates, day × hour heat-map, live Occupied / Free / Under Maintenance board (refreshes every 30 s), CSV export
| US11 | Resource Optimization Suggestions | Optimization (Admin / Facility Manager): choose day / week / semester, generate a deterministic (seedable) plan of room re-allocations that raises seat utilisation and resolves conflicts, see utilisation before vs after, accept all / selected or discard; confirmed bookings are only moved after explicit acceptance; every run and accepted change is logged and listed |
| US12 | Personal & Room Calendar | My calendar (own pending + confirmed bookings) and Room calendar (a room's confirmed bookings, own ones highlighted, other requesters anonymous); day / week / month views; click an event for details; "View calendar" on the facility detail |
| US13 | Notifications & Reminders | Bell with unread count and dropdown in the header; Notifications page (mark as read / mark all as read, e-mail / in-app / reminder preferences); a notification (in-app and/or e-mail) on every booking change: submitted, approved, rejected, changes requested, modified, cancelled; reminder 24 h before a confirmed booking |
| US14 | Equipment & Amenities Filtering | Equipment catalogue (id + name) on the Facility management page (Admin / Facility Manager); multi-select equipment filter with AND logic in Find a room, Recommendations and Book a room; the room's full equipment list on the facility detail and the booking page |
| US15 | Admin Analytics Dashboard | Analytics (Admin / Facility Manager, also `/#admin/dashboard`): utilisation, pending approvals, bookings in the period, top-10 requested rooms, peak demand hours with heat-map, forecast vs actual; one period filter (this month, previous month, last 7 days, custom) for everything; links to Occupancy, Forecast and Approvals |
| US19 | Export & Share Schedules / Reports | My calendar → **Export PDF** (own pending + confirmed bookings for a chosen period, as PDF or CSV, or shared through the device's share sheet); Analytics and Occupancy (Admin / Facility Manager) → **Export CSV**, **Export PDF**, **Copy link** (a link to the same page and period, which still requires login and the role). Every PDF page carries the logo, the university name and the generation time; CSV is UTF-8 with a header row; each export is written to the audit log |
| US20 | Accessibility and Mobile Access | All pages: skip link, landmarks, page titles and announcements on navigation, labelled fields and icon buttons, visible focus, focus moved to confirmation messages, recommendation list readable by screen readers in ranking order, text contrast ≥ 4.5:1 in both themes, layout from 320 px without horizontal scrolling, touch targets ≥ 44 × 44 px, reduced-motion support |

## Run

```
npm install
npm start
```

Open http://localhost:3000. Demo accounts (password for all: `campus2026`): `student`, `student2`, `faculty`, `faculty2`, `manager`, `admin`.

## AI room assistant

Set `OPENAI_API_KEY` in `.env` (and optionally `OPENAI_MODEL`, default `gpt-4.1-mini`), then restart the server. On the AI assistant page, describe the date, time, duration, group size and any equipment in your own words. The request and equipment/building catalogue are sent to OpenAI; keep personal or sensitive information out of the request. Times use the browser's time zone. Review the interpreted details and choose a room to open the existing booking form. Submitting the form creates a pending request subject to the normal availability, capacity and policy checks. The API key stays on the server. Without a key, the assistant displays a configuration message; other features work normally.

## Database

The server reads `.env` (copy `.env.example`).

- **`DATABASE_URL` empty**: an embedded PostgreSQL engine (PGlite) stores the data in `data/pg`. Nothing to install.
- **Supabase**: in your Supabase project click **Connect**, copy the **Session pooler** connection string, put your database password in it, and set it as `DATABASE_URL` in `.env`. Restart `npm start`. The server creates the tables and loads the demo data into an empty database on first start.
- **Real room schedule**: `npm run import:real-schedule` imports `data/imports/classrooms_updated.csv` and `data/imports/occupied_rooms.csv` into the configured database. The weekly occupancy rows repeat through June 30, 2027; they appear in availability search, room calendars and occupancy reports without being expanded into thousands of booking rows. The import is safe to rerun.
- Any other PostgreSQL server works the same way: `DATABASE_URL=postgresql://user:password@host:port/dbname`.

The schema is in `server/schema.sql` (you can also paste it into the Supabase SQL editor). Tables: `roles` (booking policy per role), `users` (one role column, **no password column**), `sessions` (hashed tokens), `login_locks`, `login_log`, `facilities`, `equipment`, `facility_equipment`, `bookings`, `audit_log`, `academic_calendar`, `enrollment`, `maintenance_periods`, `optimization_runs`, `optimization_changes`, `notifications`, `notification_prefs`.

The schema file is also the migration: it is safe to run again and upgrades an older database in place (for example, US14 moves the equipment tables from names to ids and keeps every room's equipment).

Role limits live in the `roles` table: Student 2 active bookings / 2 hours each, Faculty 5 / 8 hours, Facility Manager and Admin 10 / 12 hours.

## Registration (Supabase Auth)

The demo accounts sign in through the mock university SSO. People without one can register on the login page; those accounts live in **Supabase Auth**, which stores the password and sends the confirmation e-mail.

1. In Supabase open **Project Settings → API** and copy the project URL and the anon (publishable) key into `.env` as `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Restart the server. Without them the login page shows no "Create an account" link.
2. **Authentication → URL Configuration**: set **Site URL** to the address of the app and add `http://localhost:3000/` and the deployed address to **Redirect URLs**, so the link in the e-mail returns to the app.
3. **Authentication → Sign In / Providers → Email**: keep **Confirm email** on.
4. Supabase's built-in mail service only delivers to members of your Supabase organisation and allows a few messages per hour. To reach any address, set your own SMTP server under **Authentication → Emails → SMTP Settings**.

Flow: register (name, e-mail, password) → Supabase e-mails the link → the link returns to the app, which says the address is confirmed → log in with the e-mail address. The first sign-in creates the row in `users` with the Student role; an admin can change it under Users & roles. Signing in before confirming is refused and offers to send the e-mail again. Endpoints: `POST /api/register`, `POST /api/register/resend`; the client is `server/supabaseAuth.js`.

## Notifications and e-mail (US13)

Every booking change goes through one service (`server/notifications.js`), which stores the in-app notification and sends the e-mail according to the user's preferences.

| Variable | Purpose |
|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | The university mail service (any SMTP server). **Without `SMTP_HOST` no e-mail is sent; each one is written to the server log instead.** |
| `MAIL_FROM` | Sender, e.g. `Campus Facility Allocation <rooms@university.example>` |
| `APP_TIMEZONE` | Time zone for dates in e-mails (IANA name, e.g. `Asia/Almaty`). Vercel runs in UTC. |
| `APP_URL` | Public address of the app, for the link in e-mails |
| `CRON_SECRET` | Protects the reminder job `GET /api/cron/reminders` |

**Reminders.** `vercel.json` schedules `/api/cron/reminders` once a day (02:00 UTC); Vercel sends `Authorization: Bearer <CRON_SECRET>`, so set `CRON_SECRET` in the Vercel project. Each run reminds the requester of every confirmed (Approved) booking that starts within the next 24 hours and stamps the booking (`bookings.reminder_sent_at`), so no reminder is sent twice and pending, rejected or cancelled bookings are never reminded. The daily schedule works on every Vercel plan; on a paid plan you can change it to hourly (`0 * * * *`) so reminders arrive about 24 hours ahead. A local `npm start` runs the same job every 5 minutes, and the demo tools have a "Run the 24-hour reminder job now" button.

## QA tests

The acceptance scenarios from the `US1QATest` … `US6QATest` sheets are automated in `tests/qa.test.js` (50 tests); User Story 10 is covered by `tests/occupancy.test.js` (13 tests, incl. a check of the utilisation against a manual calculation from the bookings table), US9 by `tests/forecast.test.js`, US11 by `tests/optimization.test.js` (the three acceptance scenarios, capacity / overlap checks, determinism, apply / discard, access control) and US12 by `tests/calendar.test.js` (own-bookings-only feed, room feed with anonymised requesters, date-range filtering). US14 is covered by `tests/equipment.test.js` (single and multi-select AND filtering, detail list, new catalogue items, role checks, the name-to-id migration), US13 by `tests/notifications.test.js` (e-mail + in-app on approval, reminders once and only for confirmed bookings, every preference combination, read state, the cron secret) and US15 by `tests/dashboard.test.js` (figures checked against the bookings table, period filter, access control, empty period, forecast vs actual). They run against a real PostgreSQL engine in memory, so they need no database setup:

US19 is covered by `tests/export.test.js` (the three QA scenarios, date range, logo and timestamp on every PDF page, UTF-8 CSV, role checks, audit log) and US20 by `tests/accessibility.test.js` (palette contrast, labels, landmarks, focus handling, screen-reader markup of the recommendations, small-screen rules).

```
npm test
```

## Structure

```
index.html            page shell
css/styles.css        styles (light + dark)
js/api.js             browser client for the REST API
js/calendar.js        US12 calendar renderer (day / week / month, no library)
js/app.js             UI: login, dashboard, search, recommendations, booking, requests, calendars, approvals, facility management, occupancy, forecast, optimization, users & roles
server/server.js      Express: REST endpoints + static files
server/service.js     business logic: sessions, role checks, validation, search, booking, recommendation scoring, optimization runs, calendar feeds
server/analytics.js   US9 forecast, US10 occupancy and US15 forecast-vs-actual calculations (pure functions)
server/notifications.js  US13 notification service: texts, preferences, in-app rows, e-mail queue
server/mailer.js      US13 e-mail sending (SMTP from env, console fallback)
server/optimizer.js   US11 optimization heuristic + plan validator (pure, deterministic)
server/db.js          PostgreSQL connection (Supabase / any Postgres, or embedded PGlite)
server/schema.sql     database schema
server/seed.js        demo data
server/sso.js         mock university SSO directory (replace verify() with the real SSO/LDAP call)
tests/qa.test.js      acceptance tests from the QA sheets
tests/occupancy.test.js  US10 occupancy analysis tests
tests/forecast.test.js   US9 forecast tests
tests/optimization.test.js  US11 optimization tests
tests/calendar.test.js   US12 calendar feed tests
tests/equipment.test.js  US14 equipment catalogue and filtering tests
tests/notifications.test.js  US13 notification and reminder tests
tests/dashboard.test.js  US15 analytics dashboard tests
tests/export.test.js     US19 export tests (PDF / CSV, permissions, audit log)
tests/accessibility.test.js  US20 accessibility and mobile checks
server/pdf.js         small PDF writer without dependencies (US19)
server/exports.js     CSV and PDF layouts of the schedule and the reports (US19)
docs/                 user stories and QA scenarios
```

## Demo tools

The login page and the footer have demo tools: simulate an SSO outage, simulate 30 minutes of inactivity, open the admin URL as a non-admin, reset the demo data. Set `DEMO_TOOLS=off` in `.env` to remove them (do this on any shared deployment; "Reset demo data" wipes the database).

## Exports (US19)

`GET /api/export/schedule.pdf|csv?from=YYYY-MM-DD&to=YYYY-MM-DD` (any signed-in user, own bookings, at most 366 days), `GET /api/export/analytics.pdf|csv` and `GET /api/export/occupancy.pdf|csv` (Admin / Facility Manager, same filters as the pages). The name printed in the PDF header is `UNIVERSITY_NAME` from `.env`. The PDF logo is the app's brand mark drawn as vector graphics; the built-in PDF fonts cover Latin text, so Cyrillic and Kazakh text is transliterated in PDFs (CSV keeps the original text).
