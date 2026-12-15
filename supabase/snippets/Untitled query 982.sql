begin;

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
