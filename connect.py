"""Spotify helpers, plus a one-time sign-in for the site owner.

Running this file signs you in to Spotify in the browser, saves the sign-in to the
database (spotify_tokens, which only the logger can read), turns on live tracking
for your profile, and prints a quick test. Rerun it if Spotify's sign-in expires
(every ~180 days).

Run:  uv run --no-project python connect.py
"""
import base64
import os
import json
import re
import secrets
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
SCOPES = "user-read-recently-played user-top-read user-read-currently-playing user-library-read"


def load_env():
    """Keys come from .env locally, or from environment variables (GitHub secrets) in the cloud."""
    env = {k: os.environ[k] for k in ("SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "SPOTIFY_REDIRECT_URI")
           if os.environ.get(k)}
    if (ROOT / ".env").exists():
        for line in (ROOT / ".env").read_text().splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env.setdefault(k.strip(), v.strip())
    env.setdefault("SPOTIFY_REDIRECT_URI", "http://127.0.0.1:8888/callback")
    if not env.get("SPOTIFY_CLIENT_SECRET"):
        raise SystemExit("Paste your client secret into .env (SPOTIFY_CLIENT_SECRET=...) first.")
    return env


def token_request(env, data):
    auth = base64.b64encode(f"{env['SPOTIFY_CLIENT_ID']}:{env['SPOTIFY_CLIENT_SECRET']}".encode()).decode()
    req = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=urllib.parse.urlencode(data).encode(),
        headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req) as r:
        tok = json.load(r)
    tok["expires_at"] = time.time() + tok["expires_in"] - 60
    return tok


def sign_in(env):
    state = secrets.token_urlsafe(16)
    redirect = urllib.parse.urlparse(env["SPOTIFY_REDIRECT_URI"])
    result = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if q.get("state", [""])[0] == state:
                result.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            msg = "Connected! You can close this tab." if "code" in result else "Something went wrong, check the terminal."
            self.wfile.write(f"<h2 style='font-family:sans-serif'>{msg}</h2>".encode())

        def log_message(self, *a):
            pass

    url = "https://accounts.spotify.com/authorize?" + urllib.parse.urlencode({
        "client_id": env["SPOTIFY_CLIENT_ID"], "response_type": "code",
        "redirect_uri": env["SPOTIFY_REDIRECT_URI"], "scope": SCOPES, "state": state,
    })
    print("Opening Spotify to approve access...\nIf nothing opens, visit:\n" + url)
    webbrowser.open(url)
    server = HTTPServer((redirect.hostname, redirect.port), Handler)
    while not result:
        server.handle_request()
    if "code" not in result:
        raise SystemExit(f"Spotify said: {result.get('error')}")
    tok = token_request(env, {"grant_type": "authorization_code", "code": result["code"],
                              "redirect_uri": env["SPOTIFY_REDIRECT_URI"]})
    return tok


def refresh(env, refresh_token):
    """Trade a saved refresh token for a fresh access token (Spotify may also rotate the refresh token)."""
    tok = token_request(env, {"grant_type": "refresh_token", "refresh_token": refresh_token})
    tok.setdefault("refresh_token", refresh_token)
    return tok


def api(tok, path):
    req = urllib.request.Request("https://api.spotify.com/v1" + path,
                                 headers={"Authorization": f"Bearer {tok['access_token']}"})
    with urllib.request.urlopen(req) as r:
        return json.load(r) if r.status != 204 else {}


def spotify_name(me):
    """The name to show for someone with the Spotify sign-in: their username, unless Spotify
    made it up (a long random string like 31abc...), then their Spotify display name."""
    uid = me.get("id") or ""
    if uid and not re.fullmatch(r"[a-z0-9]{20,}", uid):
        return uid
    return me.get("display_name") or uid or None


if __name__ == "__main__":
    import supa
    env = load_env()
    tok = sign_in(env)
    owner = supa.settings()["REALSTATS_OWNER_ID"]
    supa.save_token(owner, tok["refresh_token"])
    supa.request("PATCH", f"profiles?id=eq.{owner}", {"live_tracking": True})
    me = api(tok, "/me")
    supa.save_spotify_name(owner, spotify_name(me))
    print(f"\nConnected as {me.get('display_name') or me.get('id')}; sign-in saved to the database.\n")
    print("Last 5 plays:")
    for item in api(tok, "/me/player/recently-played?limit=5")["items"]:
        t = item["track"]
        print(f"  {item['played_at'][:16].replace('T', ' ')}  {t['name']} - {t['artists'][0]['name']}")
