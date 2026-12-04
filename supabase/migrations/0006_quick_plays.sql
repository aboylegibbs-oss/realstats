-- Quick plays: songs played for under 30 seconds, kept apart from `plays` so they never
-- count toward plays, hours or top lists. They're only used for skip stats.

create table public.short_plays (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  played_at timestamptz not null,
  ms_played integer not null,
  track text, artist text, track_uri text,
  unique (user_id, played_at, track_uri)
);
create index short_plays_user_time on public.short_plays (user_id, played_at desc);

alter table public.short_plays enable row level security;
create policy "see own quick plays" on public.short_plays for select using (user_id = auth.uid());
create policy "add own quick plays" on public.short_plays for insert with check (user_id = auth.uid());
create policy "delete own quick plays" on public.short_plays for delete using (user_id = auth.uid());
grant select, insert, delete on public.short_plays to authenticated;
grant select, insert, update, delete on public.short_plays to service_role;

-- Skip stats. Every time a song starts is either a full play (which Spotify marks skipped
-- or not) or a quick play, which always counts as a skip.
create function public.stats_skips(uid uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.can_view(uid) ok),
l as materialized (
  select track, artist, skipped sk from public.plays, ctx
  where user_id = uid and ctx.ok and skipped is not null and (since is null or played_at >= since)),
q as materialized (
  select track, artist from public.short_plays, ctx
  where user_id = uid and ctx.ok and (since is null or played_at >= since)),
a as (select track, artist, sk from l union all select track, artist, true from q),
per as (select track, artist, count(*) starts, count(*) filter (where sk) skips from a group by 1, 2)
select jsonb_build_object(
  'full_plays', (select count(*) from l),
  'full_skips', (select count(*) filter (where sk) from l),
  'quick', (select count(*) from q),
  'most_skipped', (select coalesce(jsonb_agg(x), '[]') from (
      select track as name, artist, starts as plays, round(100.0 * skips / starts) rate
      from per where starts >= 10 order by 4 desc, 3 desc limit 10) x),
  'ride_or_die', (select coalesce(jsonb_agg(x), '[]') from (
      select track as name, artist, starts as plays
      from per where skips = 0 order by 3 desc limit 10) x)
);
$$;
revoke execute on function public.stats_skips from public;
grant execute on function public.stats_skips to anon, authenticated;
notify pgrst, 'reload schema';
