-- MTunez Music Distribution schema
-- Run this in the SQL Editor of a NEW Supabase project dedicated to distribution.
create extension if not exists pgcrypto;

create table if not exists public.artist_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  artist_name text not null default '',
  country text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.releases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  primary_artist text not null,
  release_type text not null check (release_type in ('Single','EP','Album')),
  genre text not null,
  release_date date not null,
  language text,
  explicit boolean not null default false,
  status text not null default 'submitted'
    check (status in ('submitted','under_review','needs_changes','approved','delivered','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table if not exists public.release_tracks (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  isrc text,
  audio_path text not null,
  cover_art_path text not null,
  explicit boolean not null default false,
  track_number integer not null default 1 check (track_number > 0),
  created_at timestamptz not null default now(),
  constraint release_tracks_release_owner_fk
    foreign key (release_id, user_id) references public.releases(id, user_id) on delete cascade
);

create table if not exists public.release_platforms (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null,
  created_at timestamptz not null default now(),
  unique(release_id, platform),
  constraint release_platforms_release_owner_fk
    foreign key (release_id, user_id) references public.releases(id, user_id) on delete cascade
);

create table if not exists public.distribution_events (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.releases(id) on delete cascade,
  event_type text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.artist_profiles enable row level security;
alter table public.releases enable row level security;
alter table public.release_tracks enable row level security;
alter table public.release_platforms enable row level security;
alter table public.distribution_events enable row level security;

drop policy if exists "Artists manage their profile" on public.artist_profiles;
create policy "Artists manage their profile" on public.artist_profiles
for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "Artists read own releases" on public.releases;
create policy "Artists read own releases" on public.releases
for select to authenticated using (user_id = auth.uid());
drop policy if exists "Artists submit own releases" on public.releases;
create policy "Artists submit own releases" on public.releases
for insert to authenticated with check (user_id = auth.uid() and status = 'submitted');
drop policy if exists "Artists update own unprocessed releases" on public.releases;
create policy "Artists update own unprocessed releases" on public.releases
for update to authenticated using (user_id = auth.uid() and status = 'submitted')
with check (user_id = auth.uid() and status = 'submitted');

drop policy if exists "Artists read own tracks" on public.release_tracks;
create policy "Artists read own tracks" on public.release_tracks
for select to authenticated using (user_id = auth.uid());
drop policy if exists "Artists add own tracks" on public.release_tracks;
create policy "Artists add own tracks" on public.release_tracks
for insert to authenticated with check (user_id = auth.uid() and exists (
  select 1 from public.releases r where r.id = release_id and r.user_id = auth.uid()
));

drop policy if exists "Artists read own platform choices" on public.release_platforms;
create policy "Artists read own platform choices" on public.release_platforms
for select to authenticated using (user_id = auth.uid());
drop policy if exists "Artists add own platform choices" on public.release_platforms;
create policy "Artists add own platform choices" on public.release_platforms
for insert to authenticated with check (user_id = auth.uid() and exists (
  select 1 from public.releases r where r.id = release_id and r.user_id = auth.uid()
));

-- Event records are intentionally read-only to artists; only trusted server/admin
-- processes should write verified review and delivery events.
drop policy if exists "Artists read events for own releases" on public.distribution_events;
create policy "Artists read events for own releases" on public.distribution_events
for select to authenticated using (exists (
  select 1 from public.releases r where r.id = release_id and r.user_id = auth.uid()
));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('release-assets','release-assets',false,104857600,array['image/jpeg','image/png','audio/wav','audio/x-wav','audio/mpeg'])
on conflict (id) do nothing;

drop policy if exists "Artists upload into own release folder" on storage.objects;
create policy "Artists upload into own release folder" on storage.objects
for insert to authenticated with check (
  bucket_id = 'release-assets'
  and (storage.foldername(name))[1] = auth.uid()::text
  and (storage.foldername(name))[2] is not null
  and exists (
    select 1 from public.releases r
    where r.id::text = (storage.foldername(name))[2]
      and r.user_id = auth.uid()
  )
);
drop policy if exists "Artists read own release assets" on storage.objects;
create policy "Artists read own release assets" on storage.objects
for select to authenticated using (
  bucket_id = 'release-assets'
  and (storage.foldername(name))[1] = auth.uid()::text
  and (storage.foldername(name))[2] is not null
  and exists (
    select 1 from public.releases r
    where r.id::text = (storage.foldername(name))[2]
      and r.user_id = auth.uid()
  )
);
drop policy if exists "Artists delete own release assets" on storage.objects;
create policy "Artists delete own release assets" on storage.objects
for delete to authenticated using (
  bucket_id = 'release-assets'
  and (storage.foldername(name))[1] = auth.uid()::text
  and (storage.foldername(name))[2] is not null
  and exists (
    select 1 from public.releases r
    where r.id::text = (storage.foldername(name))[2]
      and r.user_id = auth.uid()
  )
);


-- Restrict artist-created releases to the initial submitted state. Only admins may
-- advance workflow state; the release UPDATE RLS policies below enforce this.

-- Protected administrator access. Rows must be created manually by the project owner
-- in the Supabase SQL Editor after the administrator has registered.
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admin_users enable row level security;

drop policy if exists "Admins can read own admin grant" on public.admin_users;
create policy "Admins can read own admin grant" on public.admin_users
for select to authenticated using (user_id = auth.uid());

-- Administrators can review every release and update its workflow status.
drop policy if exists "Admins read all releases" on public.releases;
create policy "Admins read all releases" on public.releases
for select to authenticated using (
  exists (select 1 from public.admin_users a where a.user_id = auth.uid())
);
drop policy if exists "Admins update all releases" on public.releases;
create policy "Admins update all releases" on public.releases
for update to authenticated using (
  exists (select 1 from public.admin_users a where a.user_id = auth.uid())
) with check (
  exists (select 1 from public.admin_users a where a.user_id = auth.uid())
);

drop policy if exists "Admins add distribution events" on public.distribution_events;
create policy "Admins add distribution events" on public.distribution_events
for insert to authenticated with check (
  exists (select 1 from public.admin_users a where a.user_id = auth.uid())
);

-- Add this separate statement after your admin account has signed up:
-- insert into public.admin_users (user_id)
-- select id from auth.users where email = 'YOUR_ADMIN_EMAIL'
-- on conflict (user_id) do nothing;


-- MTunez-issued API credentials. Plaintext keys are never stored in this table.
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  key_prefix text not null,
  key_hash text not null unique,
  scopes text[] not null default array['releases:read']::text[],
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
alter table public.api_keys enable row level security;
-- No direct client policies: all key management goes through the admin-only Edge Function.
