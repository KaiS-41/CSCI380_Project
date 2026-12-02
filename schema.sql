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

-- Below commands and reasons:
-- Blocks Supabase's REST API from reading tables for privacy concerns
-- Python backend connects directly, so isn't unaffected.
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
  priority_score integer check (priority_score >= 0),
  completion_status text not null default 'pending'
    check (completion_status in ('pending', 'in_progress', 'completed')),
  trashed_at timestamptz,
  foreign key (user_id, calendar_id)
    references calendars(user_id, calendar_id) on delete cascade,
  unique (user_id, event_id)
);

create index if not exists calendar_events_owner_calendar_start_idx
  on calendar_events (user_id, calendar_id, start_utc);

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
