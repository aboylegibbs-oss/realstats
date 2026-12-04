-- Fun stats: skips, listening hours, streaks, discoveries, eras, genres.

-- Each person's time zone, so "what hour do you listen" is in their local time.
-- The stats page sets it from your browser when you view your own page.
alter table public.profiles add column timezone text not null default 'UTC';

-- Genres per artist name, filled from MusicBrainz by genres.py (Spotify no longer
-- gives genres to apps in development mode). Not private, so anyone can read it.
create table public.artists (
  name text primary key,
  genres text[] not null default '{}',
  mbid uuid,                                   -- MusicBrainz id, null if no match
  checked_at timestamptz not null default now()
);
alter table public.artists enable row level security;
create policy "anyone can read artists" on public.artists for select using (true);
grant select on public.artists to anon, authenticated;
grant all on public.artists to service_role;

-- A profile's time zone, falling back to UTC if it isn't a real one.
create function public.tz_of(uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select n.name from pg_catalog.pg_timezone_names n
                   join public.profiles p on p.timezone = n.name where p.id = uid), 'UTC');
$$;

-- Everything fun in one call (one JSON object), for a date range.
create function public.stats_fun(uid uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.track, pl.artist, pl.skipped, pl.platform, pl.ms_played,
         pl.played_at at time zone ctx.z as lt
  from public.plays pl, ctx
  where pl.user_id = uid and ctx.ok and (since is null or pl.played_at >= since)
),
days as (select lt::date d, count(*) n, sum(ms_played) ms from p group by 1),
streaks as (
  select min(d) as "from", max(d) as "to", count(*) as days
  from (select d, d - (row_number() over (order by d))::int grp from days) x group by grp
),
first_ever as (            -- when you first heard each artist (all time)
  select artist, min(played_at) first_at from public.plays, ctx
  where user_id = uid and ctx.ok group by 1
),
months as (
  select to_char(lt, 'YYYY-MM') m, artist, count(*) n,
         row_number() over (partition by to_char(lt, 'YYYY-MM') order by count(*) desc) r,
         sum(count(*)) over (partition by to_char(lt, 'YYYY-MM')) total
  from p group by 1, 2
)
select jsonb_build_object(
  'timezone', (select z from ctx),
  'skips', (select jsonb_build_object('skipped', count(*) filter (where skipped),
                                      'known', count(*) filter (where skipped is not null)) from p),
  'most_skipped', (select coalesce(jsonb_agg(x), '[]') from (
      select track as name, artist, count(*) plays,
             round(100.0 * count(*) filter (where skipped) / count(*)) rate
      from p where skipped is not null group by 1, 2 having count(*) >= 10
      order by 4 desc, 3 desc limit 10) x),
  'ride_or_die', (select coalesce(jsonb_agg(x), '[]') from (
      select track as name, artist, count(*) plays
      from p where skipped is not null group by 1, 2
      having count(*) filter (where skipped) = 0
      order by 3 desc limit 10) x),
  'hours', (select jsonb_agg(coalesce(h.n, 0) order by g) from generate_series(0, 23) g
            left join (select extract(hour from lt)::int hr, count(*) n from p group by 1) h on h.hr = g),
  'weekdays', (select jsonb_agg(coalesce(w.n, 0) order by g) from generate_series(1, 7) g
               left join (select extract(isodow from lt)::int dw, count(*) n from p group by 1) w on w.dw = g),
  'platforms', (select coalesce(jsonb_agg(x), '[]') from (
      select coalesce(platform, 'Unknown') as name, count(*) plays from p group by 1 order by 2 desc) x),
  'days_listened', (select count(*) from days),
  'longest_streak', (select to_jsonb(s) from streaks s order by days desc, "to" desc limit 1),
  'biggest_day', (select jsonb_build_object('day', d, 'plays', n, 'minutes', ms / 60000)
                  from days order by n desc limit 1),
  'on_repeat', (select to_jsonb(x) from (
      select lt::date as day, track as name, artist, count(*) plays
      from p group by 1, 2, 3 order by 4 desc limit 1) x),
  'discoveries', (select jsonb_build_object('count', count(*), 'top', coalesce(jsonb_agg(x) filter (where x.rn <= 10), '[]'))
      from (select f.artist as name, f.first_at, count(*) plays,
                   row_number() over (order by count(*) desc) rn
            from p join first_ever f on f.artist = p.artist
            where since is null or f.first_at >= since
            group by 1, 2) x),
  'firsts', (select coalesce(jsonb_agg(x), '[]') from (
      select t.artist as name, t.plays, f.played_at as first_at, f.track as first_track
      from (select artist, count(*) plays from p group by 1 order by 2 desc limit 10) t
      cross join lateral (select q.played_at, q.track from public.plays q
                          where q.user_id = uid and q.artist = t.artist
                          order by q.played_at limit 1) f
      order by t.plays desc) x),
  'eras', (select coalesce(jsonb_agg(x order by x.month desc), '[]') from (
      select m as month, artist, n as plays, total from months where r = 1) x)
);
$$;

-- Genres: top genres for the range, plus top genres for every season and month (all time).
create function public.stats_genres(uid uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.played_at at time zone ctx.z as lt, a.genres
  from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
  where pl.user_id = uid and ctx.ok
),
g as (select played_at, lt, unnest(genres) genre from p),
-- Seasons (northern hemisphere): December counts toward the next year's winter.
s as (
  select (lt + interval '1 month') sl, genre from g
),
season_rank as (
  select extract(year from sl)::int y, ((extract(month from sl)::int - 1) / 3) q, genre, count(*) n,
         row_number() over (partition by extract(year from sl)::int, ((extract(month from sl)::int - 1) / 3)
                            order by count(*) desc) r
  from s group by 1, 2, 3
),
month_rank as (
  select to_char(lt, 'YYYY-MM') m, genre, count(*) n,
         row_number() over (partition by to_char(lt, 'YYYY-MM') order by count(*) desc) r
  from g group by 1, 2
)
select jsonb_build_object(
  'coverage', (select round(100.0 * count(*) filter (where cardinality(genres) > 0) / greatest(count(*), 1))
               from p where since is null or played_at >= since),
  'top', (select coalesce(jsonb_agg(x), '[]') from (
      select genre as name, count(*) plays from g where since is null or played_at >= since
      group by 1 order by 2 desc limit 15) x),
  'seasons', (select coalesce(jsonb_agg(x order by x.y desc, x.q desc), '[]') from (
      select y, q, case when q = 0 then 'Winter ' || (y - 1) || '–' || right(y::text, 2)   -- Dec–Feb spans two years
                      else (array['Winter', 'Spring', 'Summer', 'Fall'])[q + 1] || ' ' || y end as label,
             jsonb_agg(genre order by r) genres
      from season_rank where r <= 3 group by y, q) x),
  'months', (select coalesce(jsonb_agg(x order by x.month desc), '[]') from (
      select m as month, jsonb_agg(genre order by r) genres
      from month_rank where r <= 3 group by m) x)
);
$$;

revoke execute on function public.tz_of, public.stats_fun, public.stats_genres from public;
grant execute on function public.stats_fun, public.stats_genres to anon, authenticated;
notify pgrst, 'reload schema';

-- For genres.py: artist names that have been played but not looked up yet, most played first.
create function public.artists_to_check(lim int default 50)
returns table (name text, plays bigint)
language sql stable security definer set search_path = '' as $$
  select pl.artist, count(*) from public.plays pl
  where pl.artist is not null
    and not exists (select 1 from public.artists a where a.name = pl.artist)
  group by 1 order by 2 desc limit lim;
$$;
revoke execute on function public.artists_to_check from public, anon, authenticated;
grant execute on function public.artists_to_check to service_role;
notify pgrst, 'reload schema';
