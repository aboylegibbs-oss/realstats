# #RealStatsEnjoyer

It's like Wrapped if it was good. A personal Spotify stats tracker.

Spotify's API only remembers your last 50 plays, so a logger runs every 30 minutes,
saves new plays to a local SQLite database, and rebuilds a simple stats page.

## Setup

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard)
   with redirect URI `http://127.0.0.1:8888/callback` and the Web API.
2. `cp .env.example .env` and fill in your client ID and secret.
3. Sign in once: `uv run --no-project python connect.py`
4. Log plays and build the page: `uv run --no-project python logger.py`
5. Open `data/index.html`.

To run it automatically on macOS, add a launchd agent that runs `logger.py` every 1800 seconds.

## Files

- `connect.py`: Spotify sign-in (OAuth) and API helper
- `logger.py`: saves new plays to `data/plays.db`
- `page.py`: builds `data/index.html`

Your keys (`.env`), sign-in token and `data/` are git-ignored and never leave your machine.
