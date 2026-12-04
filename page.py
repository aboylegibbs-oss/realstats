"""Build a plain white stats page (data/index.html) from plays.jsonl. Design comes later.

Run by hand:  uv run --no-project python page.py
"""
import html
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

RANGES = [("Last 7 days", 7), ("Last 30 days", 30), ("All time", None)]


def local(ts):
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone()


def top(con, col, since, n=10):
    where = "WHERE played_at >= ?" if since else ""
    args = (since,) if since else ()
    extra = ", artist" if col in ("track", "album") else ""
    group = f"{col}{extra}"
    return con.execute(f"""
        SELECT {group}, COUNT(*) AS n, ROUND(SUM(duration_ms)/60000.0) AS mins
        FROM plays {where} GROUP BY {group} ORDER BY n DESC, mins DESC LIMIT {n}""", args).fetchall()


def table(headers, rows):
    e = html.escape
    head = "".join(f"<th>{e(h)}</th>" for h in headers)
    body = "".join("<tr>" + "".join(f"<td>{e(str(c))}</td>" for c in r) + "</tr>" for r in rows)
    return f"<table><tr>{head}</tr>{body or '<tr><td>No plays yet</td></tr>'}</table>"


def load(plays):
    """Put the plays in an in-memory SQLite table so the stats are simple SQL."""
    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE plays (played_at TEXT, track TEXT, artist TEXT, album TEXT, duration_ms INTEGER)")
    con.executemany("INSERT INTO plays VALUES (?,?,?,?,?)",
                    [(p["played_at"], p["track"], p["artist"], p["album"], p.get("duration_ms") or 0) for p in plays])
    return con


def build(plays, out_path):
    con = load(plays)
    total, mins, first = con.execute(
        "SELECT COUNT(*), COALESCE(SUM(duration_ms),0)/60000, MIN(played_at) FROM plays").fetchone()
    today_start = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    today = con.execute("SELECT COUNT(*) FROM plays WHERE played_at >= ?",
                        (today_start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S"),)).fetchone()[0]

    parts = [f"""<p>{total:,} plays logged &middot; {int(mins):,} minutes &middot; {today} today
        {f'&middot; since {local(first):%b %d, %Y}' if first else ''}</p>"""]

    for label, days in RANGES:
        since = None
        if days:
            since = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S")
        parts.append(f"<h2>{label}</h2><div class='row'>")
        parts.append("<div><h3>Artists</h3>" + table(["#", "Artist", "Plays", "Min"],
                     [(i, a, n, int(m or 0)) for i, (a, n, m) in enumerate(top(con, "artist", since), 1)]) + "</div>")
        parts.append("<div><h3>Tracks</h3>" + table(["#", "Track", "Artist", "Plays"],
                     [(i, t, a, n) for i, (t, a, n, _) in enumerate(top(con, "track", since), 1)]) + "</div>")
        parts.append("<div><h3>Albums</h3>" + table(["#", "Album", "Artist", "Plays"],
                     [(i, al, a, n) for i, (al, a, n, _) in enumerate(top(con, "album", since), 1)]) + "</div>")
        parts.append("</div>")

    recent = con.execute("SELECT played_at, track, artist, album FROM plays ORDER BY played_at DESC LIMIT 50").fetchall()
    parts.append("<h2>Recent plays</h2>" + table(["When", "Track", "Artist", "Album"],
                 [(f"{local(p):%a %b %d, %I:%M %p}", t, a, al) for p, t, a, al in recent]))
    con.close()

    updated = datetime.now().astimezone().strftime("%b %d, %I:%M %p")
    Path(out_path).write_text(f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>#RealStatsEnjoyer</title>
<style>
  body {{ background:#fff; color:#111; font:14px/1.45 -apple-system, system-ui, sans-serif; max-width:1100px; margin:32px auto; padding:0 16px; }}
  h1 {{ margin:0 0 4px; }} h2 {{ margin-top:36px; border-bottom:1px solid #ddd; padding-bottom:4px; }}
  h3 {{ margin:12px 0 6px; font-size:14px; color:#555; }}
  .row {{ display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:20px; }}
  table {{ border-collapse:collapse; width:100%; }}
  th, td {{ text-align:left; padding:3px 6px; border-bottom:1px solid #eee; vertical-align:top; }}
  th {{ color:#777; font-weight:500; }} .muted {{ color:#888; }}
</style></head><body>
<h1>#RealStatsEnjoyer</h1><div class="muted">Updated {updated} · <a href="/upload">Upload your Spotify data</a> · <a href="/privacy">Privacy</a></div>
{''.join(parts)}
</body></html>""")


if __name__ == "__main__":
    from logger import DATA, read_plays
    build(read_plays(), DATA / "index.html")
    print(f"Built {DATA / 'index.html'}")
