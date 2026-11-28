-- Development only. Run after schema.sql.
INSERT INTO mytime.calendars (slug, name)
VALUES ('demo-coursework', 'Demo Coursework')
ON CONFLICT (slug) DO NOTHING;

-- Look up the calendar by slug so we can use its generated ID.
INSERT INTO mytime.events (calendar_id, event_key, title, starts_at, ends_at)
SELECT
    id,
    'demo-study-session',
    'Study session',
    TIMESTAMPTZ '2027-01-15 14:00:00-05',
    TIMESTAMPTZ '2027-01-15 15:00:00-05'
FROM mytime.calendars
WHERE slug = 'demo-coursework'
ON CONFLICT (calendar_id, event_key) DO NOTHING;
