-- Campus Facility Allocation System: PostgreSQL schema for user stories 1-6.
-- Safe to run more than once. The server runs it on start-up; you can also paste it into the Supabase SQL editor.

-- US2: the four roles and their booking policy (limits are configurable here, not in code).
CREATE TABLE IF NOT EXISTS roles (
  name          text PRIMARY KEY,
  max_active    int  NOT NULL CHECK (max_active > 0),     -- concurrent Pending/Approved future bookings
  max_minutes   int  NOT NULL CHECK (max_minutes > 0),    -- longest single booking
  sort_order    int  NOT NULL
);

-- US1/US2: users table with ONE role column and NO password column (passwords stay in the university SSO).
CREATE TABLE IF NOT EXISTS users (
  username      text PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL,
  role          text NOT NULL REFERENCES roles(name),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- US1: session tokens. Only a SHA-256 hash of the token is stored. The role is fixed at login (US2: changes apply on next login).
CREATE TABLE IF NOT EXISTS sessions (
  token_hash    text PRIMARY KEY,
  username      text NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  role          text NOT NULL,
  created_at    timestamptz NOT NULL,
  last_seen     timestamptz NOT NULL
);

-- US1: failed sign-in rate limiting and the sign-in log.
CREATE TABLE IF NOT EXISTS login_locks (
  username      text PRIMARY KEY,
  fails         int NOT NULL DEFAULT 0,
  locked_until  timestamptz
);
CREATE TABLE IF NOT EXISTS login_log (
  id            bigserial PRIMARY KEY,
  ts            timestamptz NOT NULL,
  username      text NOT NULL,
  ok            boolean NOT NULL,
  detail        text NOT NULL
);

-- US3: facility catalogue with a structured equipment list.
CREATE SEQUENCE IF NOT EXISTS facility_seq;
CREATE TABLE IF NOT EXISTS facilities (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  type          text NOT NULL CHECK (type IN ('Classroom', 'Laboratory', 'Conference Room', 'Other')),
  capacity      int  NOT NULL CHECK (capacity > 0),
  building      text NOT NULL,
  floor         int  NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Under Maintenance', 'Inactive')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS facilities_name_uq ON facilities (lower(name));
CREATE INDEX IF NOT EXISTS facilities_search_idx ON facilities (status, type, building, capacity);

-- Real university timetable rows repeat weekly; keep them compact rather than materializing a booking per date.
CREATE TABLE IF NOT EXISTS recurring_room_schedule (
  schedule_key text PRIMARY KEY,
  facility_id text NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  weekday int NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_minute int NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute int NOT NULL CHECK (end_minute BETWEEN 1 AND 1440 AND end_minute > start_minute),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  source text NOT NULL
);
CREATE INDEX IF NOT EXISTS recurring_room_schedule_room_idx ON recurring_room_schedule (facility_id, weekday, start_date, end_date);

-- US14: structured equipment catalogue (id + name), linked many-to-many to facilities.
CREATE TABLE IF NOT EXISTS equipment (
  id            serial PRIMARY KEY,
  name          text NOT NULL,
  sort_order    int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS facility_equipment (
  facility_id   text NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  equipment_id  int  NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  PRIMARY KEY (facility_id, equipment_id)
);
-- US14 migration for databases created before the catalogue had ids: equipment was keyed by its name and
-- facility_equipment stored that name. Existing links are kept. Runs once; the lock makes concurrent start-ups safe.
DO $$
DECLARE pk text;
BEGIN
  PERFORM pg_advisory_xact_lock(20261114);
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'facility_equipment' AND column_name = 'equipment') THEN
    ALTER TABLE equipment ADD COLUMN IF NOT EXISTS id serial;
    ALTER TABLE facility_equipment ADD COLUMN IF NOT EXISTS equipment_id int;
    UPDATE facility_equipment fe SET equipment_id = e.id FROM equipment e WHERE e.name = fe.equipment;
    ALTER TABLE facility_equipment DROP COLUMN equipment;  -- also drops the old primary key, foreign key and index
    SELECT conname INTO pk FROM pg_constraint WHERE conrelid = 'equipment'::regclass AND contype = 'p';
    IF pk IS NOT NULL THEN EXECUTE format('ALTER TABLE equipment DROP CONSTRAINT %I', pk); END IF;
    ALTER TABLE equipment ADD PRIMARY KEY (id);
    ALTER TABLE equipment ALTER COLUMN sort_order SET DEFAULT 0;
    DELETE FROM facility_equipment WHERE equipment_id IS NULL;
    ALTER TABLE facility_equipment ALTER COLUMN equipment_id SET NOT NULL;
    ALTER TABLE facility_equipment ADD PRIMARY KEY (facility_id, equipment_id);
    ALTER TABLE facility_equipment ADD CONSTRAINT facility_equipment_equipment_id_fkey FOREIGN KEY (equipment_id) REFERENCES equipment(id) ON DELETE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS equipment_name_uq ON equipment (lower(name));
CREATE INDEX IF NOT EXISTS facility_equipment_eq_idx ON facility_equipment (equipment_id);

-- US5: booking requests. facility_name is a snapshot so history survives a (forced) facility delete.
CREATE SEQUENCE IF NOT EXISTS booking_seq;
CREATE TABLE IF NOT EXISTS bookings (
  id            text PRIMARY KEY,
  facility_id   text REFERENCES facilities(id) ON DELETE SET NULL,
  facility_name text NOT NULL,
  username      text NOT NULL REFERENCES users(username),
  start_ts      timestamptz NOT NULL,
  end_ts        timestamptz NOT NULL,
  purpose       text NOT NULL,
  attendees     int  NOT NULL CHECK (attendees > 0),
  status        text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled', 'Changes Requested')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ts > start_ts)
);
CREATE INDEX IF NOT EXISTS bookings_facility_time_idx ON bookings (facility_id, start_ts, end_ts);
CREATE INDEX IF NOT EXISTS bookings_user_idx ON bookings (username, end_ts);

-- Approval: who approved or rejected a request, when, and the reason given (required for a rejection).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS decided_by    text REFERENCES users(username);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS decided_at    timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS decision_note text;
CREATE INDEX IF NOT EXISTS bookings_status_idx ON bookings (status, start_ts);
-- US8: staff can send a request back to the requester ("Changes Requested"). Re-created so older databases get the new status.
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_status_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_status_check CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled', 'Changes Requested'));

-- Conflict detection in the database itself: a Pending/Approved booking may not overlap another Pending/Approved
-- booking of the same room, even if a row is written outside the app (e.g. in the Supabase table editor).
-- Locking the room row serialises concurrent inserts for the same room.
CREATE OR REPLACE FUNCTION bookings_no_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE other text;
BEGIN
  IF NEW.status NOT IN ('Pending', 'Approved') OR NEW.facility_id IS NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM facilities WHERE id = NEW.facility_id FOR UPDATE;
  SELECT id INTO other FROM bookings
    WHERE facility_id = NEW.facility_id AND id <> NEW.id AND status IN ('Pending', 'Approved')
      AND start_ts < NEW.end_ts AND end_ts > NEW.start_ts
    LIMIT 1;
  IF other IS NOT NULL THEN
    RAISE EXCEPTION 'Booking % overlaps booking % for the same room.', NEW.id, other USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bookings_no_overlap ON bookings;
CREATE TRIGGER bookings_no_overlap BEFORE INSERT OR UPDATE OF facility_id, start_ts, end_ts, status ON bookings
  FOR EACH ROW EXECUTE FUNCTION bookings_no_overlap();

-- US13: notifications. One row per notification of a booking event to a user; in_app says whether it is shown in the
-- app (the user's in-app preference at that moment) and email_status what happened to the e-mail (off = e-mail was
-- switched off, logged = no SMTP server configured so it was written to the server log, sent / failed = SMTP result).
CREATE TABLE IF NOT EXISTS notifications (
  id            bigserial PRIMARY KEY,
  user_id       text NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  booking_id    text REFERENCES bookings(id) ON DELETE CASCADE,
  type          text NOT NULL CHECK (type IN ('Submitted', 'Approved', 'Rejected', 'Changes Requested', 'Modified', 'Reminder', 'Cancelled')),
  title         text NOT NULL,
  message       text NOT NULL,
  data          jsonb NOT NULL DEFAULT '{}',
  in_app        boolean NOT NULL DEFAULT true,
  email_status  text NOT NULL DEFAULT 'off' CHECK (email_status IN ('off', 'queued', 'sent', 'logged', 'failed')),
  is_read       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, is_read, id DESC);
CREATE INDEX IF NOT EXISTS notifications_booking_idx ON notifications (booking_id);
-- Per-user preferences, each channel switched independently. No row = everything on.
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id           text PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE,
  email_enabled     boolean NOT NULL DEFAULT true,
  inapp_enabled     boolean NOT NULL DEFAULT true,
  reminders_enabled boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
-- The 24-hour reminder job stamps a booking when it has handled it, so the same reminder is never sent twice.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS bookings_reminder_idx ON bookings (start_ts) WHERE status = 'Approved' AND reminder_sent_at IS NULL;

-- US3: audit log of every change.
CREATE TABLE IF NOT EXISTS audit_log (
  id            bigserial PRIMARY KEY,
  ts            timestamptz NOT NULL,
  username      text NOT NULL,
  action        text NOT NULL,
  detail        text NOT NULL
);

-- US9: inputs for demand forecasting besides the booking history.
-- Academic calendar: teaching weeks, exam weeks and breaks change how much rooms are needed.
CREATE TABLE IF NOT EXISTS academic_calendar (
  id            serial PRIMARY KEY,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('Teaching', 'Exams', 'Break')),
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  CHECK (end_date >= start_date)
);
-- Enrollment per term (from the registrar): demand is scaled by the number of students.
CREATE TABLE IF NOT EXISTS enrollment (
  term          text PRIMARY KEY,
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  students      int  NOT NULL CHECK (students >= 0),
  CHECK (end_date >= start_date)
);

-- US10: maintenance periods. A room's hours inside a period are not "available" for occupancy analysis.
-- end_ts NULL = still under maintenance. Opened/closed automatically when a facility's status changes (service.js).
CREATE TABLE IF NOT EXISTS maintenance_periods (
  id            serial PRIMARY KEY,
  facility_id   text NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  start_ts      timestamptz NOT NULL,
  end_ts        timestamptz,
  reason        text NOT NULL DEFAULT '',
  CHECK (end_ts IS NULL OR end_ts > start_ts)
);
CREATE INDEX IF NOT EXISTS maintenance_periods_facility_idx ON maintenance_periods (facility_id, start_ts);

-- US11: optimization runs (who ran what, when, with which parameters, and the proposed plan) and the changes that were accepted.
CREATE TABLE IF NOT EXISTS optimization_runs (
  id            serial PRIMARY KEY,
  ts            timestamptz NOT NULL,
  username      text NOT NULL REFERENCES users(username),
  horizon       text NOT NULL CHECK (horizon IN ('day', 'week', 'semester')),
  params        jsonb NOT NULL,
  range_start   timestamptz NOT NULL,
  range_end     timestamptz NOT NULL,
  suggestions   jsonb NOT NULL,
  summary       jsonb NOT NULL,
  status        text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Applied', 'Partially applied', 'Discarded')),
  decided_by    text,
  decided_at    timestamptz
);
CREATE TABLE IF NOT EXISTS optimization_changes (
  id            serial PRIMARY KEY,
  run_id        int  NOT NULL REFERENCES optimization_runs(id) ON DELETE CASCADE,
  suggestion_id text NOT NULL,
  booking_id    text NOT NULL,
  from_facility text,
  to_facility   text,
  from_name     text,
  to_name       text,
  accepted_by   text NOT NULL,
  accepted_at   timestamptz NOT NULL,
  result        text NOT NULL
);
CREATE INDEX IF NOT EXISTS optimization_changes_run_idx ON optimization_changes (run_id);

-- US16: bookings imported from the university timetable. source = 'timetable' marks a class session: it is Confirmed
-- (Approved) from the start, ordinary users can neither cancel nor change it, and timetable_key (the session id in the
-- feed) makes the import idempotent: running the same feed again finds the row instead of creating a second one.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS source        text NOT NULL DEFAULT 'user';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS timetable_key text;
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_source_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_source_check CHECK (source IN ('user', 'timetable'));
CREATE UNIQUE INDEX IF NOT EXISTS bookings_timetable_key_uq ON bookings (timetable_key) WHERE timetable_key IS NOT NULL;
-- One row per import run: when, who or what started it, where the feed came from, the record counts and any errors.
CREATE TABLE IF NOT EXISTS timetable_imports (
  id            serial PRIMARY KEY,
  ts            timestamptz NOT NULL,
  username      text NOT NULL,                 -- the staff member, or 'system' for the scheduled job
  feed          text NOT NULL,                 -- 'upload', 'demo feed' or the host of TIMETABLE_FEED_URL
  status        text NOT NULL CHECK (status IN ('Completed', 'Completed with errors', 'Failed')),
  total         int  NOT NULL DEFAULT 0,
  created       int  NOT NULL DEFAULT 0,
  updated       int  NOT NULL DEFAULT 0,
  unchanged     int  NOT NULL DEFAULT 0,
  cancelled     int  NOT NULL DEFAULT 0,
  skipped       int  NOT NULL DEFAULT 0,
  conflicts     int  NOT NULL DEFAULT 0,
  errors        jsonb NOT NULL DEFAULT '[]',
  duration_ms   int  NOT NULL DEFAULT 0
);
-- The admin conflict report: an ad-hoc booking that held a slot the timetable claimed. The class takes precedence
-- (the ad-hoc booking is cancelled and its requester notified); the row stays Open until staff have looked at it.
CREATE TABLE IF NOT EXISTS timetable_conflicts (
  id             serial PRIMARY KEY,
  import_id      int  NOT NULL REFERENCES timetable_imports(id) ON DELETE CASCADE,
  timetable_key  text NOT NULL,
  class_booking  text,
  class_purpose  text NOT NULL,
  facility_id    text,
  facility_name  text NOT NULL,
  start_ts       timestamptz NOT NULL,
  end_ts         timestamptz NOT NULL,
  booking_id     text NOT NULL,                -- the ad-hoc booking
  booking_user   text NOT NULL,
  booking_purpose text NOT NULL,
  booking_start  timestamptz NOT NULL,
  booking_end    timestamptz NOT NULL,
  booking_status text NOT NULL,                -- its status before the import
  resolution     text NOT NULL,
  status         text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Resolved')),
  resolved_by    text,
  resolved_at    timestamptz,
  created_at     timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS timetable_conflicts_status_idx ON timetable_conflicts (status, id DESC);

-- US17: how long before the start the requester may still cancel or change a CONFIRMED booking, per role (0 = until it
-- starts). Staff are not held to it. Added with the default for older databases; staff roles get 0 once.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'roles' AND column_name = 'cancel_min_hours') THEN
    ALTER TABLE roles ADD COLUMN cancel_min_hours int NOT NULL DEFAULT 24 CHECK (cancel_min_hours >= 0);
    UPDATE roles SET cancel_min_hours = 0 WHERE name IN ('Admin', 'Facility Manager');
  END IF;
END $$;

-- US18: feedback. A recommendation list that was shown to a user is stored so that it can be rated; a feedback row
-- belongs to exactly one booking or one recommendation, and a user can leave only one per item.
CREATE TABLE IF NOT EXISTS recommendations (
  id            serial PRIMARY KEY,
  user_id       text NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL,
  params        jsonb NOT NULL,
  results       jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS recommendations_user_idx ON recommendations (user_id, id DESC);
CREATE TABLE IF NOT EXISTS feedback (
  id                bigserial PRIMARY KEY,
  user_id           text NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  booking_id        text REFERENCES bookings(id) ON DELETE CASCADE,
  recommendation_id int  REFERENCES recommendations(id) ON DELETE CASCADE,
  rating            int  NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment           text NOT NULL DEFAULT '',
  created_at        timestamptz NOT NULL,
  CHECK ((booking_id IS NULL) <> (recommendation_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_booking_uq ON feedback (user_id, booking_id) WHERE booking_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS feedback_recommendation_uq ON feedback (user_id, recommendation_id) WHERE recommendation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_created_idx ON feedback (created_at);
