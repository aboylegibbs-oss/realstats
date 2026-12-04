-- All-time stats are slow to compute (every play since 2015), and logged-out visitors only get
-- 3 seconds per request. So all-time results are computed ahead of time and kept here.
-- They're refreshed after each upload and every hour by the logger. Shorter ranges are computed
-- live (they're small). If there's no saved copy yet, the live version is used.

create table public.stats_cache (
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);
alter table public.stats_cache enable row level security;      -- no policies: only the functions below read it
grant all on public.stats_cache to service_role;

-- The logger (service role) may compute anyone's stats in order to cache them.
create or replace function public.can_view(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = uid and (p.id = auth.uid() or p.is_public)
  ) or coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role';
$$;

-- The real calculations keep working as before, under new names...
alter function public.stats_fun(uuid, timestamptz) rename to calc_fun;
alter function public.stats_genres(uuid, timestamptz) rename to calc_genres;
alter function public.stats_skips(uuid, timestamptz) rename to calc_skips;
alter function public.stats_more(uuid, timestamptz) rename to calc_more;
alter function public.stats_timeline(uuid, timestamptz, text) rename to calc_timeline;
alter function public.stats_seasons(uuid) rename to calc_seasons;
revoke execute on function public.calc_fun, public.calc_genres, public.calc_skips, public.calc_more,
  public.calc_timeline, public.calc_seasons from public, anon, authenticated;

-- ...and the public names read the saved all-time copy when there is one.
create function public.cached(uid uuid, part text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select data from public.stats_cache where user_id = uid and name = part and public.can_view(uid);
$$;
revoke execute on function public.cached from public, anon, authenticated;

create function public.stats_fun(uid uuid, since timestamptz default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when since is null then coalesce(public.cached(uid, 'fun'), public.calc_fun(uid, null))
              else public.calc_fun(uid, since) end;
$$;
create function public.stats_genres(uid uuid, since timestamptz default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when since is null then coalesce(public.cached(uid, 'genres'), public.calc_genres(uid, null))
              else public.calc_genres(uid, since) end;
$$;
create function public.stats_skips(uid uuid, since timestamptz default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when since is null then coalesce(public.cached(uid, 'skips'), public.calc_skips(uid, null))
              else public.calc_skips(uid, since) end;
$$;
create function public.stats_more(uid uuid, since timestamptz default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when since is null then coalesce(public.cached(uid, 'more'), public.calc_more(uid, null))
              else public.calc_more(uid, since) end;
$$;
create function public.stats_timeline(uid uuid, since timestamptz default null, grain text default 'month') returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when since is null and grain = 'month' then coalesce(public.cached(uid, 'timeline'), public.calc_timeline(uid, null, 'month'))
              else public.calc_timeline(uid, since, grain) end;
$$;
create function public.stats_seasons(uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(public.cached(uid, 'seasons'), public.calc_seasons(uid));
$$;
grant execute on function public.stats_fun, public.stats_genres, public.stats_skips, public.stats_more,
  public.stats_timeline, public.stats_seasons to anon, authenticated;

-- Recompute one saved part. You can refresh your own; the logger can refresh anyone's.
-- One part per call so each request stays well under the time limit.
create function public.refresh_stats(uid uuid, part text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  j jsonb;
  role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
begin
  if not (uid = auth.uid() or role = 'service_role') then
    raise exception 'You can only refresh your own stats';
  end if;
  j := case part
    when 'fun' then public.calc_fun(uid, null)
    when 'genres' then public.calc_genres(uid, null)
    when 'skips' then public.calc_skips(uid, null)
    when 'more' then public.calc_more(uid, null)
    when 'timeline' then public.calc_timeline(uid, null, 'month')
    when 'seasons' then public.calc_seasons(uid)
  end;
  if j is null then raise exception 'Unknown part %', part; end if;
  insert into public.stats_cache (user_id, name, data) values (uid, part, j)
  on conflict (user_id, name) do update set data = excluded.data, updated_at = now();
end;
$$;
revoke execute on function public.refresh_stats from public, anon;
grant execute on function public.refresh_stats to authenticated, service_role;

-- Who to refresh: everyone with any plays.
create function public.users_with_plays() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from public.profiles p where exists (select 1 from public.plays where user_id = p.id);
$$;
revoke execute on function public.users_with_plays from public, anon, authenticated;
grant execute on function public.users_with_plays to service_role;

notify pgrst, 'reload schema';
