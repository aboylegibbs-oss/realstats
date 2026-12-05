"""Tiny Supabase client for the logger (no extra packages needed).

Uses the SECRET key, which bypasses row level security, so this only ever runs in
trusted places: your Mac and the private GitHub Actions job. Never in the website.
"""
import json
import os
import urllib.request
from pathlib import Path

ROOT = Path(__file__).parent


def settings():
    env = {k: os.environ[k] for k in ("SUPABASE_URL", "SUPABASE_SECRET_KEY", "REALSTATS_OWNER_ID")
           if os.environ.get(k)}
    if (ROOT / ".env").exists():
        for line in (ROOT / ".env").read_text().splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env.setdefault(k.strip(), v.strip())
    return env


def request(method, path, body=None, prefer=None):
    """Call the database's REST API, e.g. request("GET", "plays?select=id&limit=1")."""
    s = settings()
    headers = {"apikey": s["SUPABASE_SECRET_KEY"], "Content-Type": "application/json"}
    if prefer:
        headers["Prefer"] = prefer
    req = urllib.request.Request(f"{s['SUPABASE_URL']}/rest/v1/{path}", method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(req) as r:
        text = r.read().decode()
        return json.loads(text) if text else None


def live_users():
    """Everyone with live tracking on and a saved Spotify sign-in."""
    return request("GET", "spotify_tokens?select=user_id,refresh_token,profiles!inner(live_tracking)"
                          "&profiles.live_tracking=eq.true")


def save_spotify_name(user_id, name):
    request("PATCH", f"profiles?id=eq.{user_id}", {"spotify_name": name}, prefer="return=minimal")


def latest_live_play(user_id):
    rows = request("GET", f"plays?select=played_at&user_id=eq.{user_id}&source=eq.api"
                          "&order=played_at.desc&limit=1")
    return rows[0]["played_at"] if rows else None


def save_token(user_id, refresh_token):
    request("POST", "spotify_tokens?on_conflict=user_id",
            {"user_id": user_id, "refresh_token": refresh_token, "updated_at": "now()"},
            prefer="resolution=merge-duplicates,return=minimal")


def save_plays(rows, batch=500):
    """Insert plays, skipping any already stored (same user + time + track). Returns how many were new."""
    added = 0
    for i in range(0, len(rows), batch):
        saved = request("POST", "plays?on_conflict=user_id,played_at,track_uri&select=id", rows[i:i + batch],
                        prefer="resolution=ignore-duplicates,return=representation")
        added += len(saved or [])
    return added


STATS_PARTS = ("fun", "genres", "skips", "more", "timeline", "seasons")


def refresh_stats(user_id):
    """Recompute someone's saved all-time stats (one part per request, each a second or two)."""
    for part in STATS_PARTS:
        request("POST", "rpc/refresh_stats", {"uid": user_id, "part": part})


def users_with_plays():
    return request("POST", "rpc/users_with_plays", {}) or []
