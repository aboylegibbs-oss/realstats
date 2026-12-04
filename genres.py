"""Look up genres for artists you've played, using MusicBrainz.

Spotify stopped giving genres to apps in development mode, so this asks MusicBrainz
(a free, open music database where people tag artists with genres) instead.
MusicBrainz allows about one request per second, so this goes slowly on purpose.

The hourly job runs a few dozen at a time. To fill everything by hand:
    uv run --no-project python genres.py 5000
"""
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import supa

UA = "RealStats/0.1 (personal listening-stats project)"
MB = "https://musicbrainz.org/ws/2"
_genres = None


def mb(path, tries=4):
    for i in range(tries):
        time.sleep(1.1 * (i + 1))                       # MusicBrainz allows ~1 request a second
        req = urllib.request.Request(f"{MB}/{path}", headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read().decode()
        except urllib.error.HTTPError as e:
            if e.code != 503 or i == tries - 1:         # 503 = "slow down", so wait and retry
                raise


def known_genres():
    """MusicBrainz's official genre list, used to drop non-genre tags like 'pennsylvania'."""
    global _genres
    if _genres is None:
        _genres = {g.strip() for g in mb("genre/all?fmt=txt").splitlines() if g.strip()}
    return _genres


def lookup(name):
    """Best exact-name match on MusicBrainz → (mbid, [up to 3 genres]) or (None, [])."""
    q = re.sub(r'([+\-&|!(){}\[\]^"~*?:\\/])', r"\\\1", name)
    data = json.loads(mb("artist?" + urllib.parse.urlencode({"query": f'artist:"{q}" OR alias:"{q}"', "limit": 5, "fmt": "json"})))
    for a in data.get("artists", []):
        names = {a["name"].casefold()} | {x["name"].casefold() for x in a.get("aliases", [])}
        if a.get("score", 0) >= 90 and name.casefold() in names:     # aliases: e.g. Kanye West → Ye
            tags = sorted((t for t in a.get("tags", []) if t["name"] in known_genres()),
                          key=lambda t: -t["count"])
            return a["id"], [t["name"] for t in tags[:3]]
    return None, []


def fill(limit=40):
    todo = supa.request("POST", "rpc/artists_to_check", {"lim": limit}) or []
    found = 0
    for row in todo:
        try:
            mbid, genres = lookup(row["name"])
        except Exception as e:                          # network hiccup: try again next run
            print(f"skipped one artist ({type(e).__name__})")
            continue
        found += bool(genres)
        supa.request("POST", "artists?on_conflict=name",
                     {"name": row["name"], "mbid": mbid, "genres": genres, "checked_at": "now()"},
                     prefer="resolution=merge-duplicates,return=minimal")
    print(f"genres: checked {len(todo)} artists, {found} had genres")
    return len(todo)


if __name__ == "__main__":
    fill(int(sys.argv[1]) if len(sys.argv) > 1 else 40)
