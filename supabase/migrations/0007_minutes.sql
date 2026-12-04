-- Minutes as a unit: a per-person preference, and minutes alongside play counts in the stats.

-- "plays" or "minutes": how you like your stats measured. Saved on your profile.
alter table public.profiles add column units text not null default 'plays'
  check (units in ('plays', 'minutes'));

-- Top lists can now be ranked by minutes instead of plays.
drop function public.stats_top(uuid, text, timestamptz, int);
create function public.stats_top(uid uuid, kind text, since timestamptz default null, lim int default 10,
                                 by_minutes boolean default false)
returns table (name text, artist text, plays bigint, minutes bigint)
language sql stable security definer set search_path = '' as $$
  select case kind when 'artist' then artist when 'track' then track else album end,
         case when kind = 'artist' then null else artist end,
         count(*), sum(ms_played) / 60000
  from public.plays
  where user_id = uid and public.can_view(uid) and (since is null or played_at >= since)
    and kind in ('artist', 'track', 'album')
  group by 1, 2
  order by case when by_minutes then sum(ms_played) else count(*) end desc, 3 desc
  limit least(lim, 50);
$$;
revoke execute on function public.stats_top from public;
grant execute on function public.stats_top to anon, authenticated;

-- Same as before, plus minutes next to each count.
create or replace function public.stats_fun(uid uuid, since timestamptz default null)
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
  select to_char(lt, 'YYYY-MM') m, artist, count(*) n, sum(ms_played) / 60000 mins,
         row_number() over (partition by to_char(lt, 'YYYY-MM') order by count(*) desc) r,
         sum(count(*)) over (partition by to_char(lt, 'YYYY-MM')) total,
         sum(sum(ms_played)) over (partition by to_char(lt, 'YYYY-MM')) / 60000 total_min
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
  'hours_min', (select jsonb_agg(coalesce(h.m, 0) order by g) from generate_series(0, 23) g
            left join (select extract(hour from lt)::int hr, sum(ms_played) / 60000 m from p group by 1) h on h.hr = g),
  'weekdays', (select jsonb_agg(coalesce(w.n, 0) order by g) from generate_series(1, 7) g
               left join (select extract(isodow from lt)::int dw, count(*) n from p group by 1) w on w.dw = g),
  'weekdays_min', (select jsonb_agg(coalesce(w.m, 0) order by g) from generate_series(1, 7) g
               left join (select extract(isodow from lt)::int dw, sum(ms_played) / 60000 m from p group by 1) w on w.dw = g),
  'platforms', (select coalesce(jsonb_agg(x), '[]') from (
      select coalesce(platform, 'Unknown') as name, count(*) plays, sum(ms_played) / 60000 minutes from p group by 1 order by 2 desc) x),
  'days_listened', (select count(*) from days),
  'longest_streak', (select to_jsonb(s) from streaks s order by days desc, "to" desc limit 1),
  'biggest_day', (select jsonb_build_object('day', d, 'plays', n, 'minutes', ms / 60000)
                  from days order by n desc limit 1),
  'on_repeat', (select to_jsonb(x) from (
      select lt::date as day, track as name, artist, count(*) plays
      from p group by 1, 2, 3 order by 4 desc limit 1) x),
  'discoveries', (select jsonb_build_object('count', count(*), 'top', coalesce(jsonb_agg(x) filter (where x.rn <= 10), '[]'))
      from (select f.artist as name, f.first_at, count(*) plays, sum(p.ms_played) / 60000 minutes,
                   row_number() over (order by count(*) desc) rn
            from p join first_ever f on f.artist = p.artist
            where since is null or f.first_at >= since
            group by 1, 2) x),
  'firsts', (select coalesce(jsonb_agg(x), '[]') from (
      select t.artist as name, t.plays, t.minutes, f.played_at as first_at, f.track as first_track
      from (select artist, count(*) plays, sum(ms_played) / 60000 minutes from p group by 1 order by 2 desc limit 10) t
      cross join lateral (select q.played_at, q.track from public.plays q
                          where q.user_id = uid and q.artist = t.artist
                          order by q.played_at limit 1) f
      order by t.plays desc) x),
  'eras', (select coalesce(jsonb_agg(x order by x.month desc), '[]') from (
      select m as month, artist, n as plays, mins as minutes, total, total_min from months where r = 1) x)
);
$$;

create or replace function public.stats_genres(uid uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.ms_played, pl.played_at at time zone ctx.z as lt, a.genres
  from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
  where pl.user_id = uid and ctx.ok
),
g as (select played_at, ms_played, lt, unnest(genres) genre from p),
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
      select genre as name, count(*) plays, sum(ms_played) / 60000 minutes from g where since is null or played_at >= since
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

-- Plays per year, now with minutes and a top artist by minutes too.
drop function public.stats_by_year(uuid);
create function public.stats_by_year(uid uuid)
returns table (year int, plays bigint, hours bigint, minutes bigint, top_artist text, top_artist_min text)
language sql stable security definer set search_path = '' as $$
  with y as (
    select extract(year from played_at)::int yr, artist, count(*) n, sum(ms_played) ms
    from public.plays where user_id = uid and public.can_view(uid)
    group by 1, 2
  )
  select yr, sum(n)::bigint, (sum(ms) / 3600000)::bigint, (sum(ms) / 60000)::bigint,
         (array_agg(artist order by n desc))[1], (array_agg(artist order by ms desc))[1]
  from y group by yr order by yr;
$$;
revoke execute on function public.stats_by_year from public;
grant execute on function public.stats_by_year to anon, authenticated;
notify pgrst, 'reload schema';
