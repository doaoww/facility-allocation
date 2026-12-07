# Real Room Schedule Implementation Plan

> **For agentic workers:** Use the plan task-by-task. Steps use checkbox syntax.

**Goal:** Import real classrooms and weekly occupied-room data so the site displays availability through June 30, 2027 without creating tens of thousands of ordinary bookings.

**Architecture:** Store normalized rooms in `facilities` and recurring time slots in a dedicated database table with validity dates. Import the supplied CSVs idempotently at application initialization. Availability search, booking conflict validation, occupancy reports, and room calendars must account for recurring slots.

**Tech Stack:** Node.js, PostgreSQL/PGlite, existing RFC 4180 CSV parser, existing service and analytics modules.

**Spec:** Approved in conversation on 2026-12-07: use a separate recurring schedule source; repeat weekly through the end of the academic year.

## Global Constraints

- Preserve existing booking and timetable behavior.
- Keep the importer idempotent and safe across repeated serverless cold starts.
- Treat CSV content as data only.
- Do not turn recurring slots into ordinary booking rows.

## Review Focus

- Re-running import does not duplicate facilities or schedule slots (test importer twice).
- Unknown room codes and malformed rows are reported and skipped (test validation).
- Search and booking reject overlaps with recurring slots but allow free slots (test service behavior).
- Occupancy report and room calendar show recurrence on the selected dates (test outputs).
- Slots stop appearing after June 30, 2027 (test boundary date).

---

### Task 1: Normalize supplied CSV into recurring schedule records

**Files:** `server/realSchedule.js`, `server/schema.sql`, `tests/real-schedule.test.js`

- [x] Parse both CSVs, map facilities/equipment, validate rows, and upsert stable schedule keys.
- [x] Add a recurring schedule table with weekday, minute range, source, and validity dates.
- [x] Verify idempotence and malformed-row handling with PGlite.

### Task 2: Integrate recurring slots into website availability

**Files:** `server/service.js`, `server/analytics.js`, `tests/real-schedule.test.js`

- [x] Include recurrence in free-room search and booking conflict validation.
- [x] Expand recurrence only for requested occupancy/calendar date ranges.
- [x] Verify search, occupancy, room-calendar, and expiration behavior.

### Task 3: Load data on application startup

**Files:** `api/index.js`, `server/server.js`, `README.md`

- [x] Provide an explicit idempotent import command for the configured database; loaded Supabase directly, avoiding imports on every Vercel cold start.
- [x] Document source files, validity dates, and repeatable import command.
- [x] Run targeted and full test suites (163 passed).
