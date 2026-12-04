-- Profiles are created on first login from Google (uploads) or Spotify (live tracking).
-- Only store spotify_id when the login was actually Spotify; slug is a short random id.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, spotify_id, avatar_url, slug)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    case when new.raw_app_meta_data->>'provider' = 'spotify'
         then new.raw_user_meta_data->>'provider_id' end,
    coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'),
    substr(replace(new.id::text, '-', ''), 1, 10)
  );
  return new;
end $$;
