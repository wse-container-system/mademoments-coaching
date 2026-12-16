-- Made Moments Coaching: database setup.
-- Run this once in Supabase: SQL Editor > New query > paste > Run.

-- Who is a coach. Add yourself with the line at the bottom of this file.
create table if not exists public.coaches (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- One row per rider: intake, plan start, completed sessions and rides.
create table if not exists public.riders (
  id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- What the coach sets for each rider: FTP override, load, approval, feedback.
create table if not exists public.coach_notes (
  rider_id uuid primary key references public.riders (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.is_coach()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.coaches where user_id = auth.uid());
$$;

-- Let signed-in users reach these tables through the API (RLS below still limits rows).
grant usage on schema public to authenticated;
grant select on public.coaches to authenticated;
grant select, insert, update, delete on public.riders to authenticated;
grant select, insert, update, delete on public.coach_notes to authenticated;
grant execute on function public.is_coach() to authenticated;

alter table public.coaches enable row level security;
alter table public.riders enable row level security;
alter table public.coach_notes enable row level security;

-- Coaches: a signed-in person can only check whether they are a coach.
drop policy if exists "read own coach row" on public.coaches;
create policy "read own coach row" on public.coaches
  for select to authenticated using (user_id = auth.uid());

-- Riders: each rider reads and writes only their own row. Coaches read and write all.
drop policy if exists "rider or coach reads" on public.riders;
create policy "rider or coach reads" on public.riders
  for select to authenticated using (id = auth.uid() or public.is_coach());
drop policy if exists "rider or coach inserts" on public.riders;
create policy "rider or coach inserts" on public.riders
  for insert to authenticated with check (id = auth.uid() or public.is_coach());
drop policy if exists "rider or coach updates" on public.riders;
create policy "rider or coach updates" on public.riders
  for update to authenticated using (id = auth.uid() or public.is_coach())
  with check (id = auth.uid() or public.is_coach());
drop policy if exists "coach deletes riders" on public.riders;
create policy "coach deletes riders" on public.riders
  for delete to authenticated using (public.is_coach());

-- Coach notes: the rider can read their own. Only coaches write.
drop policy if exists "rider or coach reads notes" on public.coach_notes;
create policy "rider or coach reads notes" on public.coach_notes
  for select to authenticated using (rider_id = auth.uid() or public.is_coach());
drop policy if exists "coach writes notes" on public.coach_notes;
create policy "coach writes notes" on public.coach_notes
  for all to authenticated using (public.is_coach()) with check (public.is_coach());

-- AFTER you have signed in to the website once with your own email,
-- make yourself the coach (change the email, then run just this line):
-- insert into public.coaches (user_id) select id from auth.users where email = 'you@example.com';

-- ---------- Strava and Intervals.icu connections (run once) ----------
-- Holds each rider's access keys for the services they connect. No policies: only the
-- rides-sync function (which uses the server key) can read or write this table.
create table if not exists public.connections (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('strava', 'icu')),
  access_token text not null,
  refresh_token text,
  expires_at bigint,
  athlete_id text,
  last_sync timestamptz,
  primary key (user_id, provider)
);
alter table public.connections enable row level security;
revoke all on public.connections from anon, authenticated;
