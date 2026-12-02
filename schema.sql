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
