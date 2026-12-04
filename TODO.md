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

## Next (asked for Dec 4, 2026): rework the seasons card

Lead with the genres most *specific* to each season ("you listen to more grunge in the fall"), not the top genres,
since hip hop tops every season. A first version exists: "More than usual" in each season card
(share of that season vs the rest of the year; needs 150+ plays overall and 40+ that season).
To do:
- Make that the main thing, maybe one sentence per season: "Fall: house, ambient, drum and bass".
- Check the math: compare against the *other three seasons*, not the whole year, and maybe require the genre
  to show up across several years (so one binge doesn't make it "seasonal").
- Current results: winter grunge 1.6×, spring yacht rock 1.7×, summer new wave 2.4×, fall house 1.9×.
  (Grunge shows up in winter, not fall, in your data.)
- Should work with the genre filter, so you can see seasonal taste minus rap.

- Real design: colors, type, branding (everything is grayscale; colors live in `web/basic.css` `:root`).
- Friends' live tracking (Spotify dev mode allows 5 users).
- Song and album pages, like the artist pages.
- Compare two people's stats.
- Self-serve "delete my data" button (the privacy page promises one).
