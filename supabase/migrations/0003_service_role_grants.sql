-- The logger uses the secret key (service_role). It skips row level security,
-- but still needs table permissions, since new tables don't get them automatically here.
grant select, insert, update, delete on public.profiles, public.plays, public.uploads, public.spotify_tokens to service_role;
grant usage, select on all sequences in schema public to service_role;
