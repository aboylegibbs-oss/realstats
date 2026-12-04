-- realstats database: people, their plays, their uploads.
-- Every table has Row Level Security (RLS): the database itself enforces who sees what.

-- ── profiles: one row per person (created automatically when they first log in) ──
create table public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  display_name  text,
  spotify_id    text unique,
  avatar_url    text,
  slug          text unique,                 -- their page: realstats.../u/<slug>
  is_public     boolean not null default false, -- share my stats page?
  live_tracking boolean not null default false, -- one of the ≤5 Spotify-approved users
  created_at    timestamptz not null default now()
);

-- ── plays: one row per listen ──
create table public.plays (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  played_at   timestamptz not null,           -- when it finished playing (UTC)
  ms_played   integer not null,               -- how long they actually listened
  track       text,
  artist      text,
  album       text,
  track_uri   text,                           -- spotify:track:…
  skipped     boolean,                        -- history files say if it was skipped
  platform    text,                           -- iOS / desktop / web… (history only)
  source      text not null check (source in ('api', 'history')),
  unique (user_id, played_at, track_uri)      -- same play can't be stored twice
);
create index plays_user_time on public.plays (user_id, played_at desc);

-- ── uploads: a receipt for each Spotify data zip someone uploads ──
create table public.uploads (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  files       text[],
  plays_added integer,
  first_play  timestamptz,
  last_play   timestamptz
);

-- ── spotify_tokens: saved Spotify sign-ins for live tracking. Only the logger
--    (secret key) can touch this table; no website user can read it. ──
create table public.spotify_tokens (
  user_id       uuid primary key references public.profiles(id) on delete cascade,
  refresh_token text not null,
  updated_at    timestamptz not null default now()
);

alter table public.profiles       enable row level security;
alter table public.plays          enable row level security;
alter table public.uploads        enable row level security;
alter table public.spotify_tokens enable row level security;

-- Who can see a profile: yourself, or anyone if you made it public.
create policy "see own or public profiles" on public.profiles
  for select using (id = auth.uid() or is_public);
create policy "edit own profile" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Who can see plays: yourself, or anyone if that person's profile is public.
create policy "see own or public plays" on public.plays
  for select using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = plays.user_id and p.is_public)
  );
create policy "add own plays" on public.plays
  for insert with check (user_id = auth.uid());
create policy "delete own plays" on public.plays
  for delete using (user_id = auth.uid());

create policy "see own uploads" on public.uploads
  for select using (user_id = auth.uid());
create policy "add own uploads" on public.uploads
  for insert with check (user_id = auth.uid());
-- (spotify_tokens: no policies on purpose = no access from the website at all)

-- Table permissions for the website's two kinds of visitors. RLS above still
-- filters every row.
grant select on public.profiles, public.plays to anon;                 -- logged out
grant select, update on public.profiles to authenticated;              -- logged in
grant select, insert, delete on public.plays to authenticated;
grant select, insert on public.uploads to authenticated;

-- When someone logs in with Spotify for the first time, create their profile.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, spotify_id, avatar_url, slug)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    new.raw_user_meta_data->>'provider_id',
    new.raw_user_meta_data->>'avatar_url',
    new.raw_user_meta_data->>'provider_id'
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
