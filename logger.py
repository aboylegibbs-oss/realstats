"""Save new Spotify plays to plays.jsonl (one play per line), then rebuild index.html.

Spotify only remembers your last 50 plays, so this runs on a schedule (hourly on GitHub
Actions) to catch everything before it drops off.

Run by hand:  uv run --no-project python logger.py
"""
import json
from datetime import datetime, timezone

from connect import DATA, api, get_token, load_env

PLAYS = DATA / "plays.jsonl"


def read_plays():
    if not PLAYS.exists():
        return []
    return [json.loads(line) for line in PLAYS.read_text().splitlines() if line.strip()]


def log_new_plays():
    tok = get_token(load_env())
    plays = read_plays()
    seen = {p["played_at"] for p in plays}
    api_plays = [p["played_at"] for p in plays if p.get("source", "api") == "api"]

    path = "/me/player/recently-played?limit=50"
    if api_plays:
        last = max(api_plays)
        after_ms = int(datetime.fromisoformat(last.replace("Z", "+00:00")).timestamp() * 1000)
        path += f"&after={after_ms}"

    new = []
    for it in api(tok, path).get("items", []):
        if it["played_at"] in seen:
            continue
        t = it["track"]
        new.append({
            "played_at": it["played_at"],
            "track_id": t["id"],
            "track": t["name"],
            "artist": t["artists"][0]["name"],
            "artists": [a["name"] for a in t["artists"]],
            "artist_id": t["artists"][0]["id"],
            "album": t["album"]["name"],
            "album_id": t["album"]["id"],
            "duration_ms": t["duration_ms"],
            "context": (it.get("context") or {}).get("uri"),
            "source": "api",
        })

    # Save to the database (Supabase). Duplicates are ignored, so re-runs are safe.
    import supa
    if new and supa.enabled():
        supa.save_plays(new)

    if new:
        plays.extend(new)
        plays.sort(key=lambda p: p["played_at"])
        DATA.mkdir(parents=True, exist_ok=True)
        PLAYS.write_text("".join(json.dumps(p, ensure_ascii=False) + "\n" for p in plays))
    return len(new), len(plays)


if __name__ == "__main__":
    import page
    added, total = log_new_plays()
    page.build(read_plays(), DATA / "index.html")
    stamp = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")
    print(f"{stamp}  +{added} new plays  ({total} total)")
