# #RealStatsEnjoyer

It's like Wrapped if it was good. A personal Spotify stats tracker.

Spotify's API only remembers your last 50 plays, so a logger runs every hour on GitHub Actions
(in a separate private repo that holds the play history) and appends new plays to `plays.jsonl`.
The Mac pulls that history and builds a simple stats page.

## Setup

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard)
   with redirect URI `http://127.0.0.1:8888/callback` and the Web API.
2. `cp .env.example .env` and fill in your client ID and secret.
3. Sign in once: `uv run --no-project python connect.py`
4. Log plays and build the page: `uv run --no-project python logger.py`
5. Open `data/index.html`.

To run it in the cloud, make `data/` its own private repo with `plays.jsonl` and `token.json`,
add `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` as Actions secrets, and add a scheduled
workflow that checks out both repos and runs `python code/logger.py` with `REALSTATS_DATA` set.

## Files

- `connect.py`: Spotify sign-in (OAuth) and API helper
- `logger.py`: appends new plays to `data/plays.jsonl`
- `page.py`: builds `data/index.html` (run on its own to rebuild without logging)

Your keys (`.env`), sign-in token and `data/` are git-ignored and never leave your machine.
