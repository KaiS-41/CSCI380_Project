-- MyTime database setup and upgrades. Run this entire file in Supabase SQL Editor.
-- Requires Supabase Auth (auth.users) and the anon and authenticated roles.
-- Back up existing projects first. Legacy statuses are converted below.
-- For events with multiple labels only the lowest label ID is retained.
begin;
set local search_path = public;

-- Imported calendars and events
create table if not exists imported_calendar_sources (
  calendar_id  uuid primary key default gen_random_uuid(),
  user_id      uuid references auth.users(id) on delete cascade,
  name         text not null,
  ics_url      text not null,
  created_at   timestamptz not null default now()
);

alter table imported_calendar_sources
  add column if not exists user_id uuid references auth.users(id) on delete cascade;

create index if not exists imported_calendar_sources_user_id_idx
  on imported_calendar_sources(user_id);

create table if not exists imported_events (
  event_id     uuid primary key default gen_random_uuid(),
  source_id    uuid not null references imported_calendar_sources(calendar_id) on delete cascade,
  uid          text not null,
  title        text not null,
  start_utc    timestamptz not null,
  end_utc      timestamptz not null,
  all_day      boolean not null default false,
  location     text,
  trashed_at timestamptz,
  unique (source_id, uid, start_utc)
);

alter table imported_calendar_sources enable row level security;
alter table imported_events enable row level security;

-- Application-owned schedules and events use Supabase Auth user IDs.
create table if not exists calendars (
  calendar_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  kind text not null default 'personal' check (kind in ('personal', 'theoretical')),
  created_at timestamptz not null default now(),
  unique (user_id, calendar_id)
);

create table if not exists calendar_events (
  event_id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  calendar_id uuid not null,
  title text not null check (btrim(title) <> ''),
  start_utc timestamptz not null,
  end_utc timestamptz not null check (end_utc >= start_utc),
  all_day boolean not null default false,
  location text,
  trashed_at timestamptz,
  foreign key (user_id, calendar_id)
    references calendars(user_id, calendar_id) on delete cascade,
  unique (user_id, event_id)
);

create index if not exists calendar_events_owner_calendar_start_idx
  on calendar_events (user_id, calendar_id, start_utc);

-- Add event fields on both new and older installations.
alter table imported_events
  add column if not exists priority_score integer check (priority_score >= 0),
  add column if not exists trashed_at timestamptz,
  add column if not exists reminder_minutes integer
    check (reminder_minutes in (0, 10, 15, 30, 60, 120, 1440)),
  add column if not exists completion_status text not null default 'pending',
  drop constraint if exists imported_events_completion_status_check;
alter table calendar_events
  add column if not exists priority_score integer check (priority_score >= 0),
  add column if not exists trashed_at timestamptz,
  add column if not exists reminder_minutes integer
    check (reminder_minutes in (0, 10, 15, 30, 60, 120, 1440)),
  add column if not exists completion_status text not null default 'pending',
  drop constraint if exists calendar_events_completion_status_check;

-- Convert the old two-state values before enforcing the new status checks.
update imported_events
  set completion_status = case completion_status
    when 'done' then 'completed'
    when 'not done' then 'pending'
    else completion_status
  end
  where completion_status in ('not done', 'done');
update calendar_events
  set completion_status = case completion_status
    when 'done' then 'completed'
    when 'not done' then 'pending'
    else completion_status
  end
  where completion_status in ('not done', 'done');
alter table imported_events alter column completion_status set default 'pending';
alter table calendar_events alter column completion_status set default 'pending';
alter table imported_events
  add constraint imported_events_completion_status_check
  check (completion_status in ('pending', 'in_progress', 'completed'));
alter table calendar_events
  add constraint calendar_events_completion_status_check
  check (completion_status in ('pending', 'in_progress', 'completed'));

create table if not exists witness_access (
  owner_id uuid not null references auth.users(id) on delete cascade,
  witness_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'revoked')),
  invited_at timestamptz not null default now(),
  primary key (owner_id, witness_id),
  check (owner_id <> witness_id)
);

create index if not exists witness_access_recipient_idx
  on witness_access (witness_id, status);

create table if not exists witness_nudges (
  nudge_id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  witness_id uuid not null,
  event_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (owner_id, witness_id)
    references witness_access(owner_id, witness_id) on delete cascade,
  foreign key (owner_id, event_id)
    references calendar_events(user_id, event_id) on delete cascade
);

alter table calendars enable row level security;
alter table calendar_events enable row level security;
alter table witness_access enable row level security;
alter table witness_nudges enable row level security;

-- The backend supplies the authenticated witness ID as a query parameter.
-- Keep the projection limited to the three fields allowed by FR-08.
create or replace view witness_task_progress with (security_invoker = true) as
select access.owner_id, access.witness_id, event.event_id,
       event.priority_score, event.completion_status
from witness_access access
join calendars calendar on calendar.user_id = access.owner_id
join calendar_events event
  on event.user_id = calendar.user_id and event.calendar_id = calendar.calendar_id
where access.status = 'accepted'
  and calendar.kind = 'personal'
  and event.trashed_at is null
  and event.priority_score is not null;

revoke all on witness_task_progress from public, anon, authenticated;

-- Goals and scheduling preferences are private inputs for the AI planner.
create table if not exists user_goals (
  goal_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (btrim(title) <> ''),
  notes text,
  target_date date,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists user_goals_owner_idx on user_goals (user_id);

create table if not exists user_scheduling_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  time_zone text not null check (btrim(time_zone) <> '')
);

alter table user_scheduling_preferences
  add column if not exists email_enabled boolean not null default false,
  add column if not exists default_reminder_minutes integer not null default 30
    check (default_reminder_minutes in (0, 10, 15, 30, 60, 120, 1440));

alter table calendar_events
  add column if not exists reminder_disabled boolean not null default false,
  add column if not exists emailed_for_start timestamptz;
alter table imported_events
  add column if not exists reminder_disabled boolean not null default false,
  add column if not exists emailed_for_start timestamptz;

-- ISO weekdays run from Monday (1) to Sunday (7).
-- Split a window that crosses midnight into one row per day.
create table if not exists user_scheduling_windows (
  user_id uuid not null references user_scheduling_preferences(user_id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 7),
  start_local time not null,
  end_local time not null check (end_local > start_local),
  primary key (user_id, weekday, start_local, end_local)
);

create table if not exists calendar_labels (
  label_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 64),
  notes text,
  is_hidden boolean not null default false,
  unique (user_id, label_id)
);

create unique index if not exists calendar_labels_owner_name_idx
  on calendar_labels (user_id, lower(name));

create table if not exists calendar_event_labels (
  user_id uuid not null,
  event_id uuid not null,
  label_id uuid not null,
  primary key (user_id, event_id, label_id),
  foreign key (user_id, event_id)
    references calendar_events(user_id, event_id) on delete cascade,
  foreign key (user_id, label_id)
    references calendar_labels(user_id, label_id) on delete cascade
);

create index if not exists calendar_event_labels_owner_label_idx
  on calendar_event_labels (user_id, label_id);

alter table user_goals enable row level security;
alter table user_scheduling_preferences enable row level security;
alter table user_scheduling_windows enable row level security;
alter table calendar_labels enable row level security;
alter table calendar_event_labels enable row level security;

alter table user_goals
  add column if not exists hours double precision check (hours >= 0 and hours < 'Infinity'::double precision),
  add column if not exists priority text check (priority in ('low', 'medium', 'high'));

-- Imported events retain their own label assignments across trash and restore.
create unique index if not exists imported_events_id_source_idx
  on imported_events (event_id, source_id);
create unique index if not exists imported_calendar_sources_id_owner_idx
  on imported_calendar_sources (calendar_id, user_id);

create table if not exists imported_event_labels (
  event_id uuid not null,
  source_id uuid not null,
  user_id uuid not null,
  label_id uuid not null,
  primary key (event_id, label_id),
  foreign key (event_id, source_id)
    references imported_events(event_id, source_id) on delete cascade,
  foreign key (source_id, user_id)
    references imported_calendar_sources(calendar_id, user_id) on delete cascade,
  foreign key (user_id, label_id)
    references calendar_labels(user_id, label_id) on delete cascade
);

create index if not exists imported_event_labels_owner_label_idx
  on imported_event_labels (user_id, label_id);

alter table imported_event_labels enable row level security;

-- Each account gets one default MyTime calendar on its first calendar load or Apply.
create unique index if not exists calendars_mytime_owner_idx
  on calendars (user_id) where kind = 'personal' and name = 'MyTime';

alter table calendar_labels
  add column if not exists color text not null default '#5145BD'
  check (color ~ '^#([0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$');

-- Retain the lowest label ID for events with multiple legacy assignments.
lock table calendar_event_labels, imported_event_labels in share row exclusive mode;

delete from calendar_event_labels assignment using calendar_event_labels earlier
where assignment.user_id = earlier.user_id and assignment.event_id = earlier.event_id
  and assignment.label_id > earlier.label_id;

delete from imported_event_labels assignment using imported_event_labels earlier
where assignment.event_id = earlier.event_id and assignment.label_id > earlier.label_id;

create unique index if not exists calendar_event_labels_single_idx
  on calendar_event_labels (user_id, event_id);

create unique index if not exists imported_event_labels_single_idx
  on imported_event_labels (event_id);

-- Email verification for password sign-in. Only the backend accesses this schema.
create schema if not exists mytime_private;
revoke all on schema mytime_private from public, anon, authenticated;

create table if not exists mytime_private.email_mfa_challenges (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  email text not null,
  digest bytea,
  created_at timestamptz not null default now(),
  failed_attempts integer not null default 0,
  verified_at timestamptz
);

create index if not exists email_mfa_user_created_idx
  on mytime_private.email_mfa_challenges(user_id, created_at desc);

create index if not exists email_mfa_session_idx
  on mytime_private.email_mfa_challenges(session_id);

commit;
