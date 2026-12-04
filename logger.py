"""Save new Spotify plays to data/plays.db, then rebuild data/index.html.

Spotify only remembers your last 50 plays, so this runs every 30 minutes (via launchd)
to catch everything before it drops off.

Run by hand:  uv run --no-project python logger.py
"""
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from connect import api, get_token, load_env
import page

ROOT = Path(__file__).parent
DATA = ROOT / "data"
DB = DATA / "plays.db"


def db():
    DATA.mkdir(exist_ok=True)
    con = sqlite3.connect(DB)
    con.execute("""
        CREATE TABLE IF NOT EXISTS plays (
            played_at   TEXT PRIMARY KEY,   -- UTC ISO time, unique per play
            track_id    TEXT,
            track       TEXT,
            artist      TEXT,               -- main artist
            artists     TEXT,               -- all artists, JSON list
            artist_id   TEXT,
            album       TEXT,
            album_id    TEXT,
            duration_ms INTEGER,
            context     TEXT,               -- playlist/album it was played from, if any
            source      TEXT DEFAULT 'api'  -- 'api' (logger) or 'history' (Spotify export import)
        )""")
    return con


def log_new_plays():
    tok = get_token(load_env())
    con = db()
    last = con.execute("SELECT MAX(played_at) FROM plays WHERE source='api'").fetchone()[0]
    path = "/me/player/recently-played?limit=50"
    if last:
        after_ms = int(datetime.fromisoformat(last.replace("Z", "+00:00")).timestamp() * 1000)
        path += f"&after={after_ms}"

    items = api(tok, path).get("items", [])
    rows = []
    for it in items:
        t = it["track"]
        rows.append((
            it["played_at"], t["id"], t["name"], t["artists"][0]["name"],
            json.dumps([a["name"] for a in t["artists"]]), t["artists"][0]["id"],
            t["album"]["name"], t["album"]["id"], t["duration_ms"],
            (it.get("context") or {}).get("uri"),
        ))
    before = con.total_changes
    con.executemany("""INSERT OR IGNORE INTO plays
        (played_at, track_id, track, artist, artists, artist_id, album, album_id, duration_ms, context)
        VALUES (?,?,?,?,?,?,?,?,?,?)""", rows)
    con.commit()
    added = con.total_changes - before
    total = con.execute("SELECT COUNT(*) FROM plays").fetchone()[0]
    con.close()
    return added, total


if __name__ == "__main__":
    added, total = log_new_plays()
    page.build(DB, DATA / "index.html")
    stamp = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")
    print(f"{stamp}  +{added} new plays  ({total} total)")
