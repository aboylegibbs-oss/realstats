-- Names on stats pages. Which name shows, first one set wins:
--   1. custom_name   typed by the person in Preferences
--   2. spotify_name  their Spotify username, saved by connect.py / the hourly logger
--                    for people with the Spotify sign-in (live tracking)
--   3. display_name  their Google name from first login
alter table public.profiles
  add column spotify_name text,
  add column custom_name text check (custom_name is null or char_length(custom_name) between 1 and 40);

create or replace function public.stats_profile(page_slug text default null)
returns table (id uuid, display_name text, avatar_url text, slug text, is_public boolean, is_me boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, coalesce(nullif(btrim(p.custom_name), ''), p.spotify_name, p.display_name),
         p.avatar_url, p.slug, p.is_public, p.id = auth.uid()
  from public.profiles p
  where (case when page_slug is null then p.id = auth.uid() else p.slug = page_slug end)
    and public.can_view(p.id);
$$;
