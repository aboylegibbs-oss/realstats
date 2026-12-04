# #RealStatsEnjoyer

It's like Wrapped if it was good. A Spotify stats site you can share with friends.

## How it fits together

- **Database (Supabase)** holds everything: profiles, every play, and Spotify sign-ins for live tracking.
  Row level security keeps raw plays private; the site reads stats through `stats_*` database functions
  that only answer for public pages or your own.
- **Website (`web/`, hosted on Vercel)**: stats pages (`/`, `/u/<slug>`, `/me`) and `/upload`,
  where people log in with Google and upload Spotify's "Extended streaming history" zip. The zip is
  read in the browser; only song plays over 30 seconds are saved.
- **Hourly logger (`logger.py`, GitHub Actions in a private repo)**: Spotify's API only remembers the
  last 50 plays, so every hour it saves new plays for everyone with live tracking on.

## Setup

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard)
   with redirect URI `http://127.0.0.1:8888/callback` and the Web API.
2. Create a Supabase project and run `supabase/migrations/*.sql` in order.
3. `cp .env.example .env` and fill in the Spotify and Supabase values.
4. Turn on live tracking for yourself: `uv run --no-project python connect.py`
   (signs in to Spotify and saves the sign-in to the database).
5. Test the logger: `uv run --no-project python logger.py`

For the hourly cloud run, add `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SUPABASE_URL` and
`SUPABASE_SECRET_KEY` as Actions secrets and schedule a workflow that checks out this repo and runs
`python logger.py`.

## Files

- `connect.py`: Spotify sign-in and API helper
- `supa.py`: tiny database client (uses the secret key, so only runs in trusted places)
- `logger.py`: saves new plays for every live-tracked user
- `genres.py`: looks up artist genres on MusicBrainz (Spotify no longer shares genres with dev apps)
- `web/`: the website
- `supabase/migrations/`: database tables, privacy rules and stats functions

Your keys live in `.env`, which is git-ignored.
