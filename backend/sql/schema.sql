-- Shared by development and production. Creates missing tables.
CREATE SCHEMA IF NOT EXISTS mytime;

CREATE TABLE IF NOT EXISTS mytime.calendars (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug text NOT NULL UNIQUE,
    name text NOT NULL
);

-- Example timed events. PostgreSQL stores these timestamps as instants.
CREATE TABLE IF NOT EXISTS mytime.events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    calendar_id bigint NOT NULL REFERENCES mytime.calendars (id),
    event_key text NOT NULL,
    title text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    UNIQUE (calendar_id, event_key),
    CHECK (ends_at > starts_at)
);
