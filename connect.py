"""Sign in to Spotify once, save a refresh token, and print a quick test of your data.

Run:  uv run --no-project python connect.py
"""
import base64
import os
import json
import secrets
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
# Where plays + the saved sign-in live. Locally: ./data (a clone of the private data repo).
DATA = Path(os.environ.get("REALSTATS_DATA", ROOT / "data"))
TOKEN_FILE = DATA / "token.json"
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


def get_token(env):
    """Return a fresh access token. Only the long-lived refresh token is saved to disk,
    so token.json changes only when Spotify rotates it."""
    if TOKEN_FILE.exists():
        saved = json.loads(TOKEN_FILE.read_text())
        tok = token_request(env, {"grant_type": "refresh_token", "refresh_token": saved["refresh_token"]})
        tok.setdefault("refresh_token", saved["refresh_token"])
    else:
        tok = sign_in(env)
    DATA.mkdir(parents=True, exist_ok=True)
    keep = {"refresh_token": tok["refresh_token"]}
    if not TOKEN_FILE.exists() or json.loads(TOKEN_FILE.read_text()) != keep:
        TOKEN_FILE.write_text(json.dumps(keep, indent=2) + "\n")
        TOKEN_FILE.chmod(0o600)
    return tok


def api(tok, path):
    req = urllib.request.Request("https://api.spotify.com/v1" + path,
                                 headers={"Authorization": f"Bearer {tok['access_token']}"})
    with urllib.request.urlopen(req) as r:
        return json.load(r) if r.status != 204 else {}


if __name__ == "__main__":
    env = load_env()
    tok = get_token(env)
    me = api(tok, "/me")
    print(f"\nConnected as {me.get('display_name') or me.get('id')}\n")

    print("Last 10 plays:")
    for item in api(tok, "/me/player/recently-played?limit=10")["items"]:
        t = item["track"]
        print(f"  {item['played_at'][:16].replace('T', ' ')}  {t['name']} - {t['artists'][0]['name']}")

    print("\nTop 5 artists (last ~4 weeks):")
    for i, a in enumerate(api(tok, "/me/top/artists?limit=5&time_range=short_term")["items"], 1):
        print(f"  {i}. {a['name']}")
