-- Shared by development and production. Creates missing tables.
CREATE SCHEMA IF NOT EXISTS mytime;

CREATE TABLE IF NOT EXISTS mytime.users (
    user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    display_name text NOT NULL
);

CREATE TABLE IF NOT EXISTS mytime.schedules (
    schedule_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL UNIQUE REFERENCES mytime.users (user_id),
    session_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);

-- These tables can coexist with the original prototype calendars and events.
CREATE TABLE IF NOT EXISTS mytime.schedule_calendars (
    calendar_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    schedule_id uuid NOT NULL REFERENCES mytime.schedules (schedule_id),
    kind text NOT NULL CHECK (kind IN ('actual', 'theoretical')),
    UNIQUE (schedule_id, kind)
);

CREATE TABLE IF NOT EXISTS mytime.schedule_events (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    calendar_id uuid NOT NULL REFERENCES mytime.schedule_calendars (calendar_id),
    title text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    private_notes text,
    priority_score integer NOT NULL DEFAULT 0,
    completion_status text NOT NULL DEFAULT 'pending',
    visible_to_witnesses boolean NOT NULL DEFAULT false,
    CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS schedule_events_calendar_start_idx
    ON mytime.schedule_events (calendar_id, starts_at);

CREATE TABLE IF NOT EXISTS mytime.witness_access (
    session_id uuid NOT NULL REFERENCES mytime.schedules (session_id),
    witness_user_id uuid NOT NULL REFERENCES mytime.users (user_id),
    PRIMARY KEY (session_id, witness_user_id)
);

-- Provision the schedule and both calendars in the user's insert transaction.
CREATE OR REPLACE FUNCTION mytime.provision_schedule()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    new_schedule_id uuid;
BEGIN
    INSERT INTO mytime.schedules (owner_user_id)
    VALUES (NEW.user_id)
    RETURNING schedule_id INTO new_schedule_id;

    INSERT INTO mytime.schedule_calendars (schedule_id, kind)
    VALUES (new_schedule_id, 'actual'), (new_schedule_id, 'theoretical');

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER provision_schedule_after_user_insert
AFTER INSERT ON mytime.users
FOR EACH ROW EXECUTE FUNCTION mytime.provision_schedule();
