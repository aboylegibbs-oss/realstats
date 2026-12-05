"""Save new Spotify plays for everyone with live tracking on.

Spotify only remembers each person's last 50 plays, so this runs every hour
(GitHub Actions) to catch everything before it drops off. Plays and sign-ins live
in the database; nothing is stored in files.

Run by hand:  uv run --no-project python logger.py
"""
import sys
import urllib.error
from datetime import datetime, timezone

import genres
import supa
from connect import api, load_env, refresh, spotify_name


def to_ms(ts):
    """'2026-12-04T02:00:13.34+00:00' or '...Z' → milliseconds (works on older Pythons too)."""
    base, _, frac = ts.replace("Z", "+00:00")[:-6].partition(".")
    dt = datetime.fromisoformat(base).replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000) + int((frac + "000")[:3] if frac else 0)


def log_user(env, user_id, refresh_token):
    tok = refresh(env, refresh_token)
    if tok["refresh_token"] != refresh_token:          # Spotify rotated it: keep the new one
        supa.save_token(user_id, tok["refresh_token"])

    try:                                               # keep their page name in step with Spotify
        supa.save_spotify_name(user_id, spotify_name(api(tok, "/me")))
    except urllib.error.HTTPError:
        pass                                           # nice to have; plays matter more

    path = "/me/player/recently-played?limit=50"
    last = supa.latest_live_play(user_id)
    if last:
        path += f"&after={to_ms(last)}"

    rows = []
    for it in api(tok, path).get("items", []):
        t = it.get("track") or {}
        if not t.get("id"):
            continue                                   # local files / unavailable tracks
        rows.append({
            "user_id": user_id,
            "played_at": it["played_at"],
            "ms_played": t["duration_ms"],             # the API gives track length, not time listened
            "track": t["name"],
            "artist": t["artists"][0]["name"],
            "album": t["album"]["name"],
            "track_uri": t["uri"],
            "source": "api",
        })
    return supa.save_plays(rows)


if __name__ == "__main__":
    env = load_env()
    users = supa.live_users()
    failed = 0
    for n, u in enumerate(users, 1):
        try:
            added = log_user(env, u["user_id"], u["refresh_token"])
            print(f"user {n}: +{added} new plays")      # no names: Actions logs can be visible
        except urllib.error.HTTPError as e:
            failed += 1
            print(f"user {n}: failed ({e.code}). If 400/401, their Spotify sign-in expired.")
    try:
        genres.fill(40)                                 # genres for newly played artists (~1 min max)
    except Exception as e:                              # nice to have; never fail the job over it
        print(f"genres: skipped this hour ({type(e).__name__})")
    # Recompute everyone's saved all-time stats so pages load fast with the new plays and genres.
    for u in supa.users_with_plays():
        try:
            supa.refresh_stats(u)
        except urllib.error.HTTPError as e:
            print(f"stats refresh failed for one user ({e.code})")
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    print(f"{stamp}: {len(users)} live users, {failed} failed")
    sys.exit(1 if failed else 0)
