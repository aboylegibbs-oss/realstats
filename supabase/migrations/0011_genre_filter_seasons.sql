-- Genre filter ("show my stats minus rap") and a reworked seasons card.
--
-- Filter: every stats function takes `hide` (genres and artist names) and `keep` (artists).
--   - An artist is hidden when their MAIN genre (artists.genres[1], MusicBrainz's most-voted
--     tag) is in `hide`, unless they're listed in `keep`. Kanye (hip hop) goes, Frank Ocean
--     (r&b first, hip hop second) stays. Artists with no genres always stay.
--   - Hidden genre tags also drop out of genre lists, so "hip hop" doesn't reappear via
--     artists who only have it as a second genre.
--   - The saved all-time cache only covers the unfiltered view; filtered views compute live.
--
-- Seasons: "more than usual" now compares a season with the OTHER three seasons (not the
-- whole year), and a genre only counts if it's up in that season in at least two different
-- years, so one binge can't make it seasonal.

-- Artists to leave out for a filter. `hide` holds genres and/or artist names: an artist
-- named in it is hidden directly (for the ~1 in 5 with no genres, like JAY-Z), and an
-- artist whose main genre is in it is hidden unless they're in `keep`.
create function public.hidden_artists(hide text[], keep text[] default null)
returns setof text language sql stable set search_path = '' as $$
  select x from unnest(hide) x
  union
  select name from public.artists
  where cardinality(hide) > 0 and genres[1] = any(hide) and (keep is null or not name = any(keep));
$$;
-- Is this a filtered view? (null or empty `hide` = no filter)
create function public.filtered(hide text[]) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(cardinality(hide), 0) > 0;
$$;

drop function public.stats_fun(uuid, timestamptz), public.stats_genres(uuid, timestamptz),
  public.stats_more(uuid, timestamptz), public.stats_skips(uuid, timestamptz),
  public.stats_timeline(uuid, timestamptz, text), public.stats_seasons(uuid),
  public.stats_summary(uuid, timestamptz), public.stats_top(uuid, text, timestamptz, int, boolean),
  public.stats_by_year(uuid), public.stats_recent(uuid, int);
drop function public.calc_fun(uuid, timestamptz), public.calc_genres(uuid, timestamptz),
  public.calc_more(uuid, timestamptz), public.calc_skips(uuid, timestamptz),
  public.calc_timeline(uuid, timestamptz, text), public.calc_seasons(uuid);

-- ── calc_*: the real work. Called live, or by refresh_stats to fill the cache. ──

create function public.calc_fun(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.track, pl.artist, pl.skipped, pl.platform, pl.ms_played,
         pl.played_at at time zone ctx.z as lt
  from public.plays pl, ctx
  where pl.user_id = uid and ctx.ok and (since is null or pl.played_at >= since)
    and pl.artist not in (select public.hidden_artists(hide, keep))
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

create function public.calc_genres(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.ms_played, pl.played_at at time zone ctx.z as lt,
         array(select x from unnest(a.genres) x where hide is null or x <> all(hide)) genres
  from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
  where pl.user_id = uid and ctx.ok
    and pl.artist not in (select public.hidden_artists(hide, keep))
),
g as (select played_at, ms_played, lt, unnest(genres) genre from p),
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
  'months', (select coalesce(jsonb_agg(x order by x.month desc), '[]') from (
      select m as month, jsonb_agg(genre order by r) genres
      from month_rank where r <= 3 group by m) x)
);
$$;

create function public.calc_more(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
hid as materialized (select public.hidden_artists(hide, keep) name),
p as materialized (
  select pl.played_at, pl.played_at at time zone ctx.z as lt, pl.track, pl.artist, pl.album, pl.ms_played
  from public.plays pl, ctx
  where pl.user_id = uid and ctx.ok and (since is null or pl.played_at >= since)
    and pl.artist not in (select name from hid)),
-- Sessions: a new one starts when there's more than 20 minutes of silence before a song.
gaps as (
  select *, case when lag(played_at) over (order by played_at) is null
                   or played_at - (ms_played || ' milliseconds')::interval
                      - lag(played_at) over (order by played_at) > interval '20 minutes'
                 then 1 else 0 end as new_session
  from p),
sessions as (select *, sum(new_session) over (order by played_at) sid from gaps),
session_sums as (
  select sid, min(played_at - (ms_played || ' milliseconds')::interval) started, max(played_at) ended,
         count(*) songs, sum(ms_played) / 60000 minutes
  from sessions group by sid),
artist_tot as (select artist, count(*) n from p group by 1),
all_years as (                       -- all time, for loyalty and first-song-of-the-year
  select pl.played_at, pl.played_at at time zone ctx.z as lt, pl.track, pl.artist
  from public.plays pl, ctx where pl.user_id = uid and ctx.ok
    and pl.artist not in (select name from hid))
select jsonb_build_object(
  'top_song', (select to_jsonb(x) from (
      select track as name, artist, count(*) plays, sum(ms_played) / 60000 minutes
      from p group by 1, 2 order by 3 desc limit 1) x),
  'top_album', (select to_jsonb(x) from (
      select album as name, artist, count(*) plays from p where album is not null
      group by 1, 2 order by 3 desc limit 1) x),
  'longest_session', (select to_jsonb(x) from (
      select started, ended, songs, minutes from session_sums order by minutes desc limit 1) x),
  'sessions', (select count(*) from session_sums),
  'top10_share', (select round(100.0 * sum(n) filter (where r <= 10) / greatest(sum(n), 1))
                  from (select n, row_number() over (order by n desc) r from artist_tot) x),
  'one_song_wonder', (select to_jsonb(x) from (       -- artist you only really play for one song
      select artist as name, track, n as plays, round(100.0 * n / tot) share from (
        select artist, track, count(*) n, sum(count(*)) over (partition by artist) tot,
               row_number() over (partition by artist order by count(*) desc) r
        from p group by 1, 2) y
      where r = 1 and tot >= 25 order by n::numeric / tot desc, tot desc limit 1) x),
  'weekend', (select jsonb_build_object(
      'weekend', round(coalesce(sum(m) filter (where wk), 0) / greatest(count(*) filter (where wk), 1)),
      'weekday', round(coalesce(sum(m) filter (where not wk), 0) / greatest(count(*) filter (where not wk), 1)))
      from (select lt::date d, extract(isodow from lt) >= 6 wk, sum(ms_played) / 60000.0 m from p group by 1, 2) x),
  'day_parts', (select jsonb_build_object(
      'morning', round(100.0 * count(*) filter (where h between 5 and 11) / greatest(count(*), 1)),
      'afternoon', round(100.0 * count(*) filter (where h between 12 and 17) / greatest(count(*), 1)),
      'evening', round(100.0 * count(*) filter (where h between 18 and 23) / greatest(count(*), 1)),
      'night', round(100.0 * count(*) filter (where h between 0 and 4) / greatest(count(*), 1)))
      from (select extract(hour from lt)::int h from p) x),
  'avg_day', (select round(avg(m)) from (select lt::date, sum(ms_played) / 60000.0 m from p group by 1) x),
  'loyal', (select to_jsonb(x) from (                 -- in the most different years, all time
      select artist as name, count(distinct extract(year from lt)) years,
             min(extract(year from lt))::int first_year, max(extract(year from lt))::int last_year
      from all_years group by 1 order by 2 desc, count(*) desc limit 1) x),
  'first_songs', (select coalesce(jsonb_agg(x order by x.year desc), '[]') from (
      select distinct on (extract(year from lt)) extract(year from lt)::int as year,
             track as name, artist, lt as at
      from all_years order by extract(year from lt), lt) x)
);
$$;

create function public.calc_skips(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.can_view(uid) ok),
hid as materialized (select public.hidden_artists(hide, keep) name),
l as materialized (
  select track, artist, skipped sk from public.plays, ctx
  where user_id = uid and ctx.ok and skipped is not null and (since is null or played_at >= since)
    and artist not in (select name from hid)),
q as materialized (
  select track, artist from public.short_plays, ctx
  where user_id = uid and ctx.ok and (since is null or played_at >= since)
    and artist not in (select name from hid)),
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

create function public.calc_timeline(uid uuid, since timestamptz default null, grain text default 'month',
                                     hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok,
                            case when grain in ('day', 'week', 'month') then grain else 'month' end g),
hid as materialized (select public.hidden_artists(hide, keep) name),
p as materialized (
  select pl.played_at at time zone ctx.z as lt, pl.artist, pl.ms_played, pl.skipped,
         array(select x from unnest(a.genres) x where hide is null or x <> all(hide)) genres
  from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
  where pl.user_id = uid and ctx.ok and (since is null or pl.played_at >= since)
    and pl.artist not in (select name from hid)),
q as materialized (
  select sp.played_at at time zone ctx.z as lt from public.short_plays sp, ctx
  where sp.user_id = uid and ctx.ok and (since is null or sp.played_at >= since)
    and sp.artist not in (select name from hid)),
b as materialized (select date_trunc((select g from ctx), lt)::date t, * from p),
top_artists as (select artist from p group by 1 order by sum(ms_played) desc limit 6),
ab as (select artist, t, sum(ms_played) / 60000 m, count(*) n from b
       where artist in (select artist from top_artists) group by 1, 2),
g as materialized (select t, ms_played, unnest(genres) genre from b),
top_genres as (select genre from g group by 1 order by sum(ms_played) desc limit 6),
gb as (select genre, t, sum(ms_played) / 60000 m, count(*) n from g
       where genre in (select genre from top_genres) group by 1, 2),
quick as (select date_trunc((select g from ctx), lt)::date t, count(*) n from q group by 1)
select jsonb_build_object(
  'grain', (select g from ctx),
  'series', (select coalesce(jsonb_agg(x order by x.t), '[]') from (
      select b.t, count(*) plays, sum(ms_played) / 60000 minutes,
             count(*) filter (where skipped is not null) known,
             count(*) filter (where skipped) skipped,
             coalesce(max(quick.n), 0) quick
      from b left join quick on quick.t = b.t group by b.t) x),
  'heat', (select coalesce(jsonb_agg(x), '[]') from (
      select extract(isodow from lt)::int d, extract(hour from lt)::int h,
             count(*) plays, sum(ms_played) / 60000 minutes
      from p group by 1, 2) x),
  'artists', (select coalesce(jsonb_agg(x order by x.total desc), '[]') from (
      select artist as name, sum(m) total, sum(n) total_plays,
             jsonb_agg(jsonb_build_object('t', t, 'minutes', m, 'plays', n) order by t) series
      from ab group by artist) x),
  'genres', (select coalesce(jsonb_agg(x order by x.total desc), '[]') from (
      select genre as name, sum(m) total, sum(n) total_plays,
             jsonb_agg(jsonb_build_object('t', t, 'minutes', m, 'plays', n) order by t) series
      from gb group by genre) x)
);
$$;

-- Seasons (northern hemisphere). December counts toward the next year's winter, so a
-- "season year" runs Dec–Nov.
create function public.calc_seasons(uid uuid, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
s as materialized (
  select extract(year from sl)::int y, (extract(month from sl)::int - 1) / 3 q, artist, track, ms_played, genres
  from (select (pl.played_at at time zone ctx.z) + interval '1 month' as sl, pl.artist, pl.track, pl.ms_played,
               array(select x from unnest(a.genres) x where hide is null or x <> all(hide)) genres
        from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
        where pl.user_id = uid and ctx.ok
          and pl.artist not in (select public.hidden_artists(hide, keep))) x),
yq_tot as (select y, q, count(*) n, sum(ms_played) ms from s group by 1, 2),
ya as materialized (select y, q, artist, count(*) n, sum(ms_played) ms from s group by 1, 2, 3),
yt as (select y, q, track, artist, count(*) n, sum(ms_played) ms from s group by 1, 2, 3, 4),
-- genre tag counts per season of each year
yg as materialized (select y, q, genre, count(*) n, sum(ms_played) ms
                    from (select y, q, ms_played, unnest(genres) genre from s) x group by 1, 2, 3),
q_tot as (select q, sum(n) n, sum(ms) ms from yq_tot group by 1),
qa as (select q, artist, sum(n) n, sum(ms) ms, row_number() over (partition by q order by sum(n) desc) r from ya group by 1, 2),
qt as (select q, track, artist, sum(n) n, sum(ms) ms, row_number() over (partition by q order by sum(n) desc) r from yt group by 1, 2, 3),
qg as (select q, genre, sum(n) n, sum(ms) ms, row_number() over (partition by q order by sum(n) desc) r from yg group by 1, 2),
-- Season-specific genres. lift = share of this season's genre tags
--   ÷ share of the other three seasons' tags (pooled over all years).
g_all as (select genre, sum(n) n from yg group by 1),
g_tot as (select sum(n) n from yg),
qg_tot as (select q, sum(n) n from yg group by 1),
-- Years where the genre's share in this season beat its share in that year's other seasons.
y_g as (select y, genre, sum(n) n from yg group by 1, 2),
y_t as (select y, sum(n) n from yg group by 1),
yq_t as (select y, q, sum(n) n from yg group by 1, 2),
years_up as (
  select yg.q, yg.genre, count(*) years
  from yg join y_g on y_g.y = yg.y and y_g.genre = yg.genre
          join y_t on y_t.y = yg.y join yq_t on yq_t.y = yg.y and yq_t.q = yg.q
  where yg.n >= 5
    and yg.n::numeric / yq_t.n > coalesce((y_g.n - yg.n)::numeric / nullif(y_t.n - yq_t.n, 0), 0)
  group by 1, 2),
standout as (
  select qg.q, qg.genre, qg.n, u.years,
         round((qg.n::numeric / qt.n) / ((ga.n - qg.n + 1)::numeric / (gt.n - qt.n + 1)), 2) lift
  from qg join qg_tot qt on qt.q = qg.q join g_all ga on ga.genre = qg.genre cross join g_tot gt
       join years_up u on u.q = qg.q and u.genre = qg.genre
  where ga.n >= 150 and qg.n >= 40 and u.years >= 2),
standout_r as (select *, row_number() over (partition by q order by lift desc, n desc) r from standout where lift >= 1.2),
yg_r as (select *, row_number() over (partition by y, q order by n desc) r from yg),
ya_r as (select *, row_number() over (partition by y, q order by n desc) r from ya),
names as (select * from (values (0, 'Winter'), (1, 'Spring'), (2, 'Summer'), (3, 'Fall')) v(q, name))
select jsonb_build_object(
  'years', (select count(distinct y) from yq_tot),
  'combined', (select jsonb_agg(jsonb_build_object(
        'q', n.q, 'name', n.name,
        'plays', coalesce(t.n, 0), 'minutes', coalesce(t.ms, 0) / 60000,
        'genres', coalesce((select jsonb_agg(jsonb_build_object('name', genre, 'plays', qg.n, 'minutes', qg.ms / 60000) order by r)
                            from qg where qg.q = n.q and r <= 8), '[]'),
        'standout', coalesce((select jsonb_agg(jsonb_build_object('name', genre, 'plays', st.n, 'lift', lift, 'years', years) order by r)
                              from standout_r st where st.q = n.q and r <= 5), '[]'),
        'artists', coalesce((select jsonb_agg(jsonb_build_object('name', artist, 'plays', qa.n, 'minutes', qa.ms / 60000) order by r)
                             from qa where qa.q = n.q and r <= 5), '[]'),
        'tracks', coalesce((select jsonb_agg(jsonb_build_object('name', track, 'artist', artist, 'plays', qt.n, 'minutes', qt.ms / 60000) order by r)
                            from qt where qt.q = n.q and r <= 5), '[]')
      ) order by n.q)
      from names n left join q_tot t on t.q = n.q),
  'each', (select coalesce(jsonb_agg(jsonb_build_object(
        'y', t.y, 'q', t.q,
        'label', case when t.q = 0 then 'Winter ' || (t.y - 1) || '–' || right(t.y::text, 2)
                      else (array['Winter', 'Spring', 'Summer', 'Fall'])[t.q + 1] || ' ' || t.y end,
        'plays', t.n, 'minutes', t.ms / 60000,
        'genres', coalesce((select jsonb_agg(genre order by r) from yg_r g where g.y = t.y and g.q = t.q and r <= 3), '[]'),
        'top_artist', (select artist from ya_r a where a.y = t.y and a.q = t.q and r = 1)
      ) order by t.y desc, t.q desc), '[]') from yq_tot t)
);
$$;

-- ── stats_*: what the website calls. Unfiltered all-time views come from the cache. ──

create function public.stats_fun(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when since is null and not public.filtered(hide) then coalesce(public.cached(uid, 'fun'), public.calc_fun(uid))
              else public.calc_fun(uid, since, hide, keep) end;
$$;
create function public.stats_genres(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when since is null and not public.filtered(hide) then coalesce(public.cached(uid, 'genres'), public.calc_genres(uid))
              else public.calc_genres(uid, since, hide, keep) end;
$$;
create function public.stats_more(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when since is null and not public.filtered(hide) then coalesce(public.cached(uid, 'more'), public.calc_more(uid))
              else public.calc_more(uid, since, hide, keep) end;
$$;
create function public.stats_skips(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when since is null and not public.filtered(hide) then coalesce(public.cached(uid, 'skips'), public.calc_skips(uid))
              else public.calc_skips(uid, since, hide, keep) end;
$$;
create function public.stats_timeline(uid uuid, since timestamptz default null, grain text default 'month',
                                      hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when since is null and grain = 'month' and not public.filtered(hide)
              then coalesce(public.cached(uid, 'timeline'), public.calc_timeline(uid))
              else public.calc_timeline(uid, since, grain, hide, keep) end;
$$;
create function public.stats_seasons(uid uuid, hide text[] default null, keep text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not public.filtered(hide) then coalesce(public.cached(uid, 'seasons'), public.calc_seasons(uid))
              else public.calc_seasons(uid, hide, keep) end;
$$;

create function public.stats_summary(uid uuid, since timestamptz default null, hide text[] default null, keep text[] default null)
returns table (plays bigint, minutes bigint, first_play timestamptz, last_play timestamptz, artists bigint, tracks bigint)
language sql stable security definer set search_path = '' as $$
  select count(*), coalesce(sum(ms_played), 0) / 60000, min(played_at), max(played_at),
         count(distinct artist), count(distinct track_uri)
  from public.plays
  where user_id = uid and public.can_view(uid) and (since is null or played_at >= since)
    and artist not in (select public.hidden_artists(hide, keep));
$$;

create function public.stats_top(uid uuid, kind text, since timestamptz default null, lim int default 10,
                                 by_minutes boolean default false, hide text[] default null, keep text[] default null)
returns table (name text, artist text, plays bigint, minutes bigint)
language sql stable security definer set search_path = '' as $$
  select case kind when 'artist' then artist when 'track' then track else album end,
         case when kind = 'artist' then null else artist end,
         count(*), sum(ms_played) / 60000
  from public.plays
  where user_id = uid and public.can_view(uid) and (since is null or played_at >= since)
    and kind in ('artist', 'track', 'album')
    and artist not in (select public.hidden_artists(hide, keep))
  group by 1, 2
  order by case when by_minutes then sum(ms_played) else count(*) end desc, 3 desc
  limit least(lim, 50);
$$;

create function public.stats_by_year(uid uuid, hide text[] default null, keep text[] default null)
returns table (year int, plays bigint, hours bigint, minutes bigint, top_artist text, top_artist_min text)
language sql stable security definer set search_path = '' as $$
  with y as (
    select extract(year from played_at)::int yr, artist, count(*) n, sum(ms_played) ms
    from public.plays where user_id = uid and public.can_view(uid)
      and artist not in (select public.hidden_artists(hide, keep))
    group by 1, 2
  )
  select yr, sum(n)::bigint, (sum(ms) / 3600000)::bigint, (sum(ms) / 60000)::bigint,
         (array_agg(artist order by n desc))[1], (array_agg(artist order by ms desc))[1]
  from y group by yr order by yr;
$$;

create function public.stats_recent(uid uuid, lim int default 50, hide text[] default null, keep text[] default null)
returns table (played_at timestamptz, track text, artist text, album text)
language sql stable security definer set search_path = '' as $$
  select played_at, track, artist, album from public.plays
  where user_id = uid and public.can_view(uid)
    and artist not in (select public.hidden_artists(hide, keep))
  order by played_at desc limit least(lim, 50);
$$;

-- For the filter picker: someone's main genres (all time), each with its top artists.
create function public.stats_filter_options(uid uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
with
per_artist as (
  select pl.artist, a.genres[1] genre, count(*) n
  from public.plays pl join public.artists a on a.name = pl.artist
  where pl.user_id = uid and public.can_view(uid) and cardinality(a.genres) > 0
  group by 1, 2),
ranked as (select *, row_number() over (partition by genre order by n desc) r from per_artist)
select coalesce(jsonb_agg(x order by x.plays desc), '[]') from (
  select genre as name, sum(n) plays, count(*) artist_count,
         jsonb_agg(jsonb_build_object('name', artist, 'plays', n) order by n desc) filter (where r <= 12) artists
  from ranked group by genre having sum(n) >= 20) x;
$$;

-- Permissions: the website (anon/authenticated) only calls stats_*; the rest stay internal.
revoke execute on function public.hidden_artists, public.filtered, public.calc_fun, public.calc_genres,
  public.calc_more, public.calc_skips, public.calc_timeline, public.calc_seasons from public, anon, authenticated;
grant execute on function public.stats_fun, public.stats_genres, public.stats_more, public.stats_skips,
  public.stats_timeline, public.stats_seasons, public.stats_summary, public.stats_top, public.stats_by_year,
  public.stats_recent, public.stats_filter_options to anon, authenticated;
revoke execute on function public.stats_fun, public.stats_genres, public.stats_more, public.stats_skips,
  public.stats_timeline, public.stats_seasons, public.stats_summary, public.stats_top, public.stats_by_year,
  public.stats_recent, public.stats_filter_options from public;

-- Filtered all-time views compute live (~1–2 s each, several at once), which can push
-- other requests past the default 3 s limit for site visitors. Give them 10 s.
alter role anon set statement_timeout = '10s';
alter role authenticated set statement_timeout = '10s';
notify pgrst, 'reload config';
