begin;
set local search_path = public;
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
commit;
