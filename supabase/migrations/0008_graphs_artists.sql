-- Graphs, seasons, more fun facts, and artist pages.
-- Same rules as the other stats functions: only answer for public pages or your own.

-- Over time, in buckets of a day, week or month (the page picks one to suit the range).
-- Gaps (buckets with no listening) are filled in by the page.
create function public.stats_timeline(uid uuid, since timestamptz default null, grain text default 'month')
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok,
                            case when grain in ('day', 'week', 'month') then grain else 'month' end g),
p as materialized (
  select pl.played_at at time zone ctx.z as lt, pl.artist, pl.ms_played, pl.skipped, a.genres
  from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
  where pl.user_id = uid and ctx.ok and (since is null or pl.played_at >= since)),
q as materialized (
  select sp.played_at at time zone ctx.z as lt from public.short_plays sp, ctx
  where sp.user_id = uid and ctx.ok and (since is null or sp.played_at >= since)),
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

-- Seasons (northern hemisphere). December counts toward the next year's winter.
-- "combined" = every winter together, etc. "each" = every season of every year.
create function public.stats_seasons(uid uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
s as materialized (
  select extract(year from sl)::int y, (extract(month from sl)::int - 1) / 3 q, artist, track, ms_played, genres
  from (select (pl.played_at at time zone ctx.z) + interval '1 month' as sl, pl.artist, pl.track, pl.ms_played, a.genres
        from public.plays pl cross join ctx left join public.artists a on a.name = pl.artist
        where pl.user_id = uid and ctx.ok) x),
-- per season of each year, then rolled up into every-winter-together etc.
yq_tot as (select y, q, count(*) n, sum(ms_played) ms from s group by 1, 2),
ya as materialized (select y, q, artist, count(*) n, sum(ms_played) ms from s group by 1, 2, 3),
yt as (select y, q, track, artist, count(*) n, sum(ms_played) ms from s group by 1, 2, 3, 4),
yg as materialized (select y, q, genre, count(*) n, sum(ms_played) ms
                    from (select y, q, ms_played, unnest(genres) genre from s) x group by 1, 2, 3),
q_tot as (select q, sum(n) n, sum(ms) ms from yq_tot group by 1),
qa as (select q, artist, sum(n) n, sum(ms) ms, row_number() over (partition by q order by sum(n) desc) r from ya group by 1, 2),
qt as (select q, track, artist, sum(n) n, sum(ms) ms, row_number() over (partition by q order by sum(n) desc) r from yt group by 1, 2, 3),
qg as (select q, genre, sum(n) n, sum(ms) ms, row_number() over (partition by q order by sum(n) desc) r from yg group by 1, 2),
-- "More than usual": a genre's share of this season vs its share of the whole year.
g_all as (select genre, sum(n) n from yg group by 1),
g_tot as (select sum(n) n from yg),
qg_tot as (select q, sum(n) n from yg group by 1),
standout as (
  select qg.q, qg.genre, qg.n,
         round((qg.n::numeric / qt.n) / (ga.n::numeric / gt.n), 2) lift,
         row_number() over (partition by qg.q order by (qg.n::numeric / qt.n) / (ga.n::numeric / gt.n) desc) r
  from qg join qg_tot qt on qt.q = qg.q join g_all ga on ga.genre = qg.genre cross join g_tot gt
  where ga.n >= 150 and qg.n >= 40),
yg_r as (select *, row_number() over (partition by y, q order by n desc) r from yg),
ya_r as (select *, row_number() over (partition by y, q order by n desc) r from ya),
names as (select * from (values (0, 'Winter'), (1, 'Spring'), (2, 'Summer'), (3, 'Fall')) v(q, name))
select jsonb_build_object(
  'combined', (select jsonb_agg(jsonb_build_object(
        'q', n.q, 'name', n.name,
        'plays', coalesce(t.n, 0), 'minutes', coalesce(t.ms, 0) / 60000,
        'genres', coalesce((select jsonb_agg(jsonb_build_object('name', genre, 'plays', qg.n, 'minutes', qg.ms / 60000) order by r)
                            from qg where qg.q = n.q and r <= 8), '[]'),
        'standout', coalesce((select jsonb_agg(jsonb_build_object('name', genre, 'plays', st.n, 'lift', lift) order by r)
                              from standout st where st.q = n.q and r <= 5 and lift > 1), '[]'),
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

-- More fun facts for the squares.
create function public.stats_more(uid uuid, since timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.played_at at time zone ctx.z as lt, pl.track, pl.artist, pl.album, pl.ms_played
  from public.plays pl, ctx
  where pl.user_id = uid and ctx.ok and (since is null or pl.played_at >= since)),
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
  from public.plays pl, ctx where pl.user_id = uid and ctx.ok)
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

-- Everything about one artist, for their page.
create function public.stats_artist(uid uuid, artist_name text)
returns jsonb language sql stable security definer set search_path = '' as $$
with
ctx as materialized (select public.tz_of(uid) z, public.can_view(uid) ok),
p as materialized (
  select pl.played_at, pl.played_at at time zone ctx.z as lt, pl.track, pl.album, pl.ms_played, pl.skipped
  from public.plays pl, ctx
  where pl.user_id = uid and ctx.ok and pl.artist = artist_name),
q as materialized (
  select sp.played_at from public.short_plays sp, ctx
  where sp.user_id = uid and ctx.ok and sp.artist = artist_name),
ranks as (
  select artist, row_number() over (order by count(*) desc) r_plays,
         row_number() over (order by sum(ms_played) desc) r_minutes
  from public.plays, ctx where user_id = uid and ctx.ok group by artist),
days as (select lt::date d, count(*) n, sum(ms_played) ms from p group by 1),
streaks as (
  select min(d) as "from", max(d) as "to", count(*) as days
  from (select d, d - (row_number() over (order by d))::int grp from days) x group by grp)
select case when not exists (select 1 from p) then null else jsonb_build_object(
  'name', artist_name,
  'genres', (select genres from public.artists where name = artist_name),
  'plays', (select count(*) from p),
  'minutes', (select sum(ms_played) / 60000 from p),
  'songs', (select count(distinct track) from p),
  'rank_plays', (select r_plays from ranks where artist = artist_name),
  'rank_minutes', (select r_minutes from ranks where artist = artist_name),
  'artists_total', (select count(*) from ranks),
  'share', (select round(100.0 * (select count(*) from p) / greatest(count(*), 1), 1)
            from public.plays, ctx where user_id = uid and ctx.ok),
  'first', (select to_jsonb(x) from (select lt as at, track, album from p order by played_at limit 1) x),
  'last', (select to_jsonb(x) from (select lt as at, track from p order by played_at desc limit 1) x),
  'first_songs', (select coalesce(jsonb_agg(x order by x.at), '[]') from (
      select track as name, min(lt) as at from p group by 1 order by 2 limit 5) x),
  'top_tracks', (select coalesce(jsonb_agg(x), '[]') from (
      select track as name, album, count(*) plays, sum(ms_played) / 60000 minutes
      from p group by 1, 2 order by 3 desc limit 10) x),
  'top_albums', (select coalesce(jsonb_agg(x), '[]') from (
      select album as name, count(*) plays, sum(ms_played) / 60000 minutes, count(distinct track) songs
      from p where album is not null group by 1 order by 2 desc limit 6) x),
  'by_month', (select coalesce(jsonb_agg(x order by x.t), '[]') from (
      select date_trunc('month', lt)::date t, count(*) plays, sum(ms_played) / 60000 minutes from p group by 1) x),
  'by_year', (select coalesce(jsonb_agg(x order by x.year), '[]') from (
      select extract(year from lt)::int as year, count(*) plays, sum(ms_played) / 60000 minutes,
             (array_agg(track order by played_at))[1] as first_song
      from p group by 1) x),
  'hours', (select jsonb_agg(jsonb_build_object('plays', coalesce(h.n, 0), 'minutes', coalesce(h.m, 0)) order by g)
            from generate_series(0, 23) g
            left join (select extract(hour from lt)::int hr, count(*) n, sum(ms_played) / 60000 m from p group by 1) h on h.hr = g),
  'weekdays', (select jsonb_agg(jsonb_build_object('plays', coalesce(w.n, 0), 'minutes', coalesce(w.m, 0)) order by g)
               from generate_series(1, 7) g
               left join (select extract(isodow from lt)::int dw, count(*) n, sum(ms_played) / 60000 m from p group by 1) w on w.dw = g),
  'skips', jsonb_build_object(
      'full_plays', (select count(*) from p where skipped is not null),
      'full_skips', (select count(*) from p where skipped),
      'quick', (select count(*) from q)),
  'days_listened', (select count(*) from days),
  'longest_streak', (select to_jsonb(s) from streaks s order by days desc, "to" desc limit 1),
  'biggest_day', (select jsonb_build_object('day', d, 'plays', n, 'minutes', ms / 60000)
                  from days order by n desc limit 1)
) end;
$$;

create index if not exists plays_user_artist on public.plays (user_id, artist);
create index if not exists short_plays_user_artist on public.short_plays (user_id, artist);

revoke execute on function public.stats_timeline, public.stats_seasons, public.stats_more, public.stats_artist from public;
grant execute on function public.stats_timeline, public.stats_seasons, public.stats_more, public.stats_artist
  to anon, authenticated;
notify pgrst, 'reload schema';
