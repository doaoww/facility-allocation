# User stories 1–6 (from User_story_team_special.xlsx)

## US1 — Login & Authentication  (5 pts · LC&HV · Iteration 1 · Vakhitova Dilyara)
As a student/faculty/admin/facility manager, I want to log in with my university credentials, so that I can securely access the facility allocation system.

Responsibilities: SSO/LDAP authentication before any content; session expires after 30 min inactivity; passwords never stored locally; failed attempts rate-limited and logged.
Constraints: integrate with university SSO/LDAP API; JWT or session tokens for subsequent requests.
Implemented in: `server/service.js` → `login`, `logout`, `auth()`; `server/sso.js`; `js/app.js` → `renderLogin`, `toLogin`.

## US2 — User Role Management  (3 pts · LC&HV · Iteration 1 · Vakhitova Dilyara)
As an admin, I want to assign roles (Student, Faculty, Facility Manager, Admin) to users, so that each user has the correct permissions for booking and management.

Responsibilities: four roles; one primary role per user; only Admin changes roles; change takes effect on next login.
Constraints: role stored in users table; RBAC enforced on the backend.
Implemented in: `server/service.js` → `listUsers`, `setRole`, `auth(token, ...roles)`, booking limit in `createBooking`; `js/app.js` → `pageAdmin`, Access Denied page.

## US3 — Facility Inventory Management  (5 pts · LC&HV · Iteration 1 · Mamatova Marjan)
As a facility manager or admin, I want to create, update and delete facility records (classrooms, labs, conference rooms) with attributes (capacity, equipment, location, type), so that the system has an accurate catalogue of resources.

Responsibilities: unique ID, name, type, capacity, building, floor, equipment list, status; only Admin/Facility Manager edit; delete with future bookings is blocked or force-cancelled.
Constraints: relational storage; structured equipment list.
Implemented in: `server/service.js` → `listFacilities`, `saveFacility`, `deleteFacility`, `futureBookings`; `js/app.js` → `pageFacilities`, `editFacility`, `deleteFacilityDlg`.

## US4 — Search & Browse Facilities  (3 pts · Iteration 2 · Oteukyzy Dana)
As a user, I want a clean search and filter interface for facilities, so that I can quickly find rooms by capacity, equipment, building, or availability.

Responsibilities: visible search bar and filters (capacity range, type, building, floor, equipment, availability date/time); results with key attributes and availability status; responsive.
Constraints: results within 2 seconds.
Implemented in: `server/service.js` → `search`, `facility`, `filterOptions`, `facilityQuery`, `relaxations`; `js/app.js` → `pageSearch`, `facilityDlg`.

## US5 — Request Facility Allocation  (5 pts · Iteration 2 · Oteukyzy Dana)
As a faculty or student, I want to submit a booking request for a classroom, lab or meeting room for a specific date and time range, so that I can reserve the space I need.

Responsibilities: facility (or blank for recommendation), start, end, purpose, attendees; end > start and within policy; saved as Pending.
Constraints: role-based duration limit (Student 2 h, Faculty 8 h); request linked to the authenticated user.
Implemented in: `server/service.js` → `createBooking`, `listBookings`; `bookings` table; `js/app.js` → `pageBook`, `pageRequests`.

## US6 — Intelligent Room Recommendations  (8 pts · Iteration 2 · Ramazan Gulnur)
As a user, I want the system to recommend the most suitable rooms based on my requirements (capacity, equipment, preferred building, time), so that I do not have to manually search through all options.

Responsibilities: ranked list of available rooms considering capacity fit, equipment, location and historical preference.
Constraints: rule-based scoring; only rooms without conflicts.
Implemented in: `server/service.js` → `recommend`, `rank`; `js/app.js` → `pageRecommend`.

## US13 — Notifications & Reminders  (3 pts · depends on US8)
As a user, I want to receive email or in-app notifications about booking status changes, upcoming reservations and cancellations, so that I stay informed without checking the system constantly.

Responsibilities: types Submitted, Approved, Rejected, Modified, Reminder (24 h), Cancelled (plus Changes Requested from US8); in-app notifications stored with a read/unread state; e-mail through the university mail service; per-user e-mail and in-app switches; every notification carries the booking ID, room, date/time, purpose and status.
Implemented in: `server/notifications.js` → `notify`, `deliver`, `compose`; `server/mailer.js`; `server/service.js` → `txNotify`, `notifications`, `markNotificationRead`, `markAllNotificationsRead`, `notificationPrefs`, `setNotificationPrefs`, `sendReminders`; `server/server.js` → `/api/cron/reminders`; `js/app.js` → `bellBtn`, `drawBell`, `pageNotifications`.

## US14 — Equipment & Amenities Filtering  (3 pts · depends on US3)
As a user, I want to filter and request rooms that have specific equipment (projector, whiteboard, lab instruments, video-conferencing), so that the allocated room matches my teaching or meeting needs.

Responsibilities: structured catalogue (id + name) maintained by Admin / Facility Manager; many-to-many link to facilities; multi-select filter with AND logic in search and recommendations; full equipment list on the facility detail and booking pages; changes visible in search at once.
Implemented in: `server/schema.sql` (tables + migration); `server/service.js` → `resolveEquipment`, `facilityQuery`, `listEquipment`, `saveEquipment`, `deleteEquipment`; `js/app.js` → `equipmentPanel`, `chips`, `eqTags`, `pageBook`, `facilityDlg`.

## US15 — Admin Analytics Dashboard  (5 pts · depends on US9, US10, US11)
As an admin, I want a dashboard showing key metrics (utilization rates, peak demand hours, top requested rooms, forecast accuracy, pending approvals), so that I can make data-driven decisions about facility management.

Responsibilities: overall utilisation, pending approvals, bookings in the period, top-10 requested rooms, peak hours, forecast vs actual; one date-range filter for everything; Admin and Facility Manager only; loads within 3 s for a month.
Implemented in: `server/service.js` → `analyticsReport`, `analytics` (reuses `occupancyReport`); `server/analytics.js` → `forecastAccuracy` (reuses `forecast`); `js/app.js` → `pageAnalytics`.

## US19 — Export & Share Schedules / Reports  (3 pts · Iteration 7 · Vakhitova Dilyara · depends on US12, US15)
As a user, I want to export my personal schedule and, as an admin, the utilisation reports to PDF/CSV and share them, so that the information can be used outside the system.

Responsibilities: personal schedule export (PDF, also CSV) for a selectable period; utilisation report with the analytics dashboard metrics and occupancy report as CSV and PDF; PDFs carry the university logo and the generation timestamp; CSV is UTF-8 with a clear header row; exports follow the role rules of the live pages (a shared link is only a link to the page and needs login and the role); every export is recorded in the audit log.
Implemented in: `server/pdf.js` (PDF writer); `server/exports.js` (layouts); `server/service.js` → `exportSchedule`, `exportAnalytics`, `exportOccupancy`; `server/server.js` → `/api/export/*`; `js/api.js` → `exportFile`, `saveFile`; `js/app.js` → `exportScheduleDlg`, `exportReport`, `copyReportLink`.

## US20 — Accessibility and Mobile Access  (8 pts · Mynbayeva Zhanel · depends on US4, US5)
As a user with a disability or on a phone, I want the system to be usable with a keyboard, a screen reader and a small touch screen, so that everybody can find and book rooms.

Responsibilities: WCAG 2.1 AA on all pages; everything reachable by keyboard with a visible focus; layout from 320 px without horizontal scrolling; touch targets at least 44 × 44 px; brand colours kept with text contrast ≥ 4.5:1 (3:1 large text); ARIA labels and landmarks; text alternatives for images and icons.
Implemented in: `index.html` (skip link, live region); `js/app.js` → `go`, `announce`, `pageName`, `openDlg`, `eqTags`, `pageRecommend`, `pageBook`; `css/styles.css` (sections "US20", "Touch targets", contrast fixes).
