-- Development only. The user insert provisions both calendar pairs.
INSERT INTO mytime.users (email, display_name)
VALUES ('owner@example.test', 'Demo Owner'), ('witness@example.test', 'Demo Witness')
ON CONFLICT (email) DO NOTHING;

INSERT INTO mytime.schedule_events (
    event_id, calendar_id, title, starts_at, ends_at,
    private_notes, priority_score, visible_to_witnesses
)
SELECT
    demo.event_id::uuid, calendar.calendar_id, demo.title, demo.starts_at, demo.ends_at,
    demo.private_notes, demo.priority_score, demo.visible_to_witnesses
FROM mytime.users AS owner
JOIN mytime.schedules AS schedule ON schedule.owner_user_id = owner.user_id
JOIN mytime.schedule_calendars AS calendar ON calendar.schedule_id = schedule.schedule_id
JOIN (VALUES
    ('actual', '00000000-0000-4000-8000-000000000001', 'Class',
        TIMESTAMPTZ '2027-01-15 13:00:00-05', TIMESTAMPTZ '2027-01-15 14:00:00-05',
        NULL, 0, false),
    ('theoretical', '00000000-0000-4000-8000-000000000002', 'Study session',
        TIMESTAMPTZ '2027-01-15 14:00:00-05', TIMESTAMPTZ '2027-01-15 15:00:00-05',
        'Review chapter three', 3, true)
) AS demo (kind, event_id, title, starts_at, ends_at, private_notes, priority_score, visible_to_witnesses)
    ON demo.kind = calendar.kind
WHERE owner.email = 'owner@example.test'
ON CONFLICT (event_id) DO NOTHING;

INSERT INTO mytime.witness_access (session_id, witness_user_id)
SELECT schedule.session_id, witness.user_id
FROM mytime.schedules AS schedule
JOIN mytime.users AS owner ON owner.user_id = schedule.owner_user_id
CROSS JOIN mytime.users AS witness
WHERE owner.email = 'owner@example.test' AND witness.email = 'witness@example.test'
ON CONFLICT (session_id, witness_user_id) DO NOTHING;
