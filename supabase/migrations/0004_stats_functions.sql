-- Stats come from these functions instead of raw rows.
-- Raw plays are now visible only to their owner. Public pages get summaries
-- (top lists, totals, last 50 plays) through these functions, never the full log.

-- 1. Tighten: raw plays are owner-only.
drop policy "see own or public plays" on public.plays;
create policy "see own plays" on public.plays
  for select using (user_id = auth.uid());
revoke select on public.plays from anon;

-- 2. Who may see someone's stats: themselves, or anyone if their page is public.
create function public.can_view(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = uid and (p.id = auth.uid() or p.is_public)
  );
$$;

-- Look up a page by its link id (or your own when slug is null).
create function public.stats_profile(page_slug text default null)
returns table (id uuid, display_name text, avatar_url text, slug text, is_public boolean, is_me boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.display_name, p.avatar_url, p.slug, p.is_public, p.id = auth.uid()
  from public.profiles p
  where (case when page_slug is null then p.id = auth.uid() else p.slug = page_slug end)
    and public.can_view(p.id);
$$;

-- Totals, optionally since a date.
create function public.stats_summary(uid uuid, since timestamptz default null)
returns table (plays bigint, minutes bigint, first_play timestamptz, last_play timestamptz,
               artists bigint, tracks bigint)
language sql stable security definer set search_path = '' as $$
  select count(*), coalesce(sum(ms_played), 0) / 60000, min(played_at), max(played_at),
         count(distinct artist), count(distinct track_uri)
  from public.plays
  where user_id = uid and public.can_view(uid) and (since is null or played_at >= since);
$$;

-- Top artists / tracks / albums.
create function public.stats_top(uid uuid, kind text, since timestamptz default null, lim int default 10)
returns table (name text, artist text, plays bigint, minutes bigint)
language sql stable security definer set search_path = '' as $$
  select case kind when 'artist' then artist when 'track' then track else album end,
         case when kind = 'artist' then null else artist end,
         count(*), sum(ms_played) / 60000
  from public.plays
  where user_id = uid and public.can_view(uid) and (since is null or played_at >= since)
    and kind in ('artist', 'track', 'album')
  group by 1, 2
  order by 3 desc, 4 desc
  limit least(lim, 50);
$$;

-- Plays per year (lifetime view).
create function public.stats_by_year(uid uuid)
returns table (year int, plays bigint, hours bigint, top_artist text)
language sql stable security definer set search_path = '' as $$
  with y as (
    select extract(year from played_at)::int yr, artist, count(*) n, sum(ms_played) ms
    from public.plays where user_id = uid and public.can_view(uid)
    group by 1, 2
  )
  select yr, sum(n)::bigint, (sum(ms) / 3600000)::bigint,
         (array_agg(artist order by n desc))[1]
  from y group by yr order by yr;
$$;

-- Most recent plays.
create function public.stats_recent(uid uuid, lim int default 50)
returns table (played_at timestamptz, track text, artist text, album text)
language sql stable security definer set search_path = '' as $$
  select played_at, track, artist, album from public.plays
  where user_id = uid and public.can_view(uid)
  order by played_at desc limit least(lim, 50);
$$;

revoke execute on function public.can_view, public.stats_profile, public.stats_summary,
  public.stats_top, public.stats_by_year, public.stats_recent from public;
grant execute on function public.stats_profile, public.stats_summary, public.stats_top,
  public.stats_by_year, public.stats_recent to anon, authenticated;
grant execute on function public.can_view to anon, authenticated;
