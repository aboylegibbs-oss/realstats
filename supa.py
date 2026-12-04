"""Tiny Supabase client for the logger (no extra packages needed).

Uses the SECRET key, which bypasses row level security, so this only ever runs in
trusted places: your Mac and the private GitHub Actions job. Never in the website.
"""
import json
import os
import urllib.request

from connect import ROOT


def settings():
    env = {k: os.environ[k] for k in ("SUPABASE_URL", "SUPABASE_SECRET_KEY", "REALSTATS_OWNER_ID")
           if os.environ.get(k)}
    if (ROOT / ".env").exists():
        for line in (ROOT / ".env").read_text().splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env.setdefault(k.strip(), v.strip())
    return env


def enabled():
    s = settings()
    return all(s.get(k) for k in ("SUPABASE_URL", "SUPABASE_SECRET_KEY", "REALSTATS_OWNER_ID"))


def to_row(p, user_id):
    """A logged play (plays.jsonl format) → a row for the plays table."""
    return {
        "user_id": user_id,
        "played_at": p["played_at"],
        "ms_played": p.get("duration_ms") or 0,   # the API gives track length, not time listened
        "track": p["track"],
        "artist": p["artist"],
        "album": p["album"],
        "track_uri": f"spotify:track:{p['track_id']}",
        "source": "api",
    }


def save_plays(plays, user_id=None, batch=500):
    """Insert plays, skipping any already stored (same user + time + track)."""
    s = settings()
    user_id = user_id or s["REALSTATS_OWNER_ID"]
    rows = [to_row(p, user_id) for p in plays]
    for i in range(0, len(rows), batch):
        req = urllib.request.Request(
            f"{s['SUPABASE_URL']}/rest/v1/plays?on_conflict=user_id,played_at,track_uri",
            data=json.dumps(rows[i:i + batch]).encode(), method="POST",
            headers={
                "apikey": s["SUPABASE_SECRET_KEY"],
                "Content-Type": "application/json",
                "Prefer": "resolution=ignore-duplicates,return=minimal",
            })
        urllib.request.urlopen(req).read()
    return len(rows)
