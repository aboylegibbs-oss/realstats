# Ideas for later

Done Dec 3, 2026: graphs, seasons (all years together or each year), more fun facts, artist pages.

## Next (asked for Dec 4, 2026): filter out genres

"Show my stats minus rap." Rap is mostly workout music, so hide it (and close genres) to see your real taste.
- A genre filter on the stats page, e.g. "Hide: hip hop, trap, pop rap…", with quick picks like "All rap".
  Maybe save favorite filters in Preferences.
- Every stat follows it: top lists, graphs, fun facts, seasons, eras.
- Decide how an artist counts: hide them if their *main* genre is filtered (Kanye: hip hop), or if
  *any* of their genres is (would also hide e.g. Frank Ocean, tagged r&b + hip hop). Probably main genre,
  with a way to keep specific artists in.
- About 10–20% of artists have no genres from MusicBrainz; they'd stay in unless you hide them by hand.
- All-time stats are cached; filtered views will need to compute live (or cache common filters).

- Real design: colors, type, branding (everything is grayscale; colors live in `web/basic.css` `:root`).
- Friends' live tracking (Spotify dev mode allows 5 users).
- Song and album pages, like the artist pages.
- Compare two people's stats.
- Self-serve "delete my data" button (the privacy page promises one).
