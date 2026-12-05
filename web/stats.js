// Stats page. Which page to show comes from the address:
//   /            → the site owner's page
//   /u/<slug>    → someone's public page
//   /me          → your own page (log in first)
// All numbers come from database functions (stats_*), which only answer for
// public pages or your own, so this page can never show someone's private data.
import { OWNER_SLUG } from "./config.js";
import { sb, $, esc, num, pct, day, monthName, hourName, duration, raw, artistLink, table, bars, folded, rpc,
         renderAuth, unitsFor } from "./common.js";
import { columns, line, heatmap, multiples, buckets, bucketLabel, fmt } from "./charts.js";
import { setupFilter, filterArgs } from "./filter.js";

// Arguments for a stats function: who, plus the genre filter if one is on.
const F = (args = {}) => ({ uid: profile.id, ...args, ...filterArgs() });

// ── Which page? ────────────────────────────────────────────────────────
const path = location.pathname.replace(/\/+$/, "");
const wantsMe = path === "/me";
const slug = wantsMe ? null : (path.match(/^\/u\/([\w-]+)/)?.[1] || OWNER_SLUG);

let profile;
let MIN = false;                                   // measure in minutes? (Preferences)
const UNIT = () => (MIN ? "Minutes" : "Plays");
const unit = () => (MIN ? "minutes" : "plays");
const amount = (r) => Math.round(MIN ? r.minutes ?? 0 : r.plays ?? 0);
const both = (r) => `${num(r.minutes)} minutes · ${num(r.plays)} plays`;
const A = (name) => artistLink(name, profile.slug);
let rangeToken = 0;                                // ignore slow answers from a range you've left
let firstPlay = null;
const latest = {};                                 // same, for the all-time cards: latest.seasons etc.
const fresh = (key) => { const t = (latest[key] = (latest[key] || 0) + 1); return () => latest[key] === t; };                              // for the "May 2015 – now" label

async function main() {
  const user = await renderAuth("/me");
  MIN = await unitsFor(user);
  $("units-link").textContent = MIN ? "Measured in minutes" : "Measured in plays";
  if (wantsMe && !user) {
    $("message").innerHTML = "<p>Log in to see your own stats.</p>";
    return;
  }
  [profile] = await rpc("stats_profile", { page_slug: slug });
  if (!profile) {
    $("message").innerHTML = wantsMe
      ? '<p>No stats yet. <a href="/upload">Upload your Spotify data</a> to get started.</p>'
      : "<p>This page is private or doesn't exist.</p>";
    return;
  }
  $("page").hidden = false;
  $("name").textContent = profile.display_name || "Someone";

  const [s] = await rpc("stats_summary", { uid: profile.id });
  const since = (d) => new Date(d).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  $("since").textContent = s.plays ? `Listening since ${since(s.first_play)}` : "No plays yet.";
  firstPlay = s.first_play;

  if (profile.is_me) {
    showOwnerControls();
    // Remember your time zone so "what hour you listen" is in your local time for everyone.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) await sb.from("profiles").update({ timezone: tz }).eq("id", profile.id);
  }
  document.querySelectorAll("#ranges button").forEach((b) => (b.onclick = () => showRange(b)));
  // Changing the genre filter reloads everything it touches.
  await setupFilter(profile.id, () => {
    showRange(document.querySelector("#ranges .active"));
    showSeasons();
    showYears();
    showRecent();
  });
  showRange(document.querySelector('#ranges button[data-days="30"]'));
  showSeasons();
  showYears();
  showRecent();
}

// ── Everything that follows the range buttons ──────────────────────────
async function showRange(button) {
  const token = ++rangeToken;
  document.querySelectorAll("#ranges button").forEach((b) => b.classList.toggle("active", b === button));
  const days = button.dataset.days ? +button.dataset.days : null;
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : null;
  const grain = !days ? "month" : days <= 31 ? "day" : "week";

  const [s] = await rpc("stats_summary", F({ since }));
  if (token !== rangeToken) return;
  showSummary(s, since);

  const tops = await Promise.all(["artist", "track", "album"].map((kind) =>
    rpc("stats_top", F({ kind, since, lim: 10, by_minutes: MIN }))));
  if (token !== rangeToken) return;
  const [ta, tt, tal] = tops;
  $("top-artist").innerHTML = table(["#", "Artist", UNIT()], ta.map((r, i) => [i + 1, A(r.name), num(amount(r))]));
  $("top-track").innerHTML = table(["#", "Track", "Artist", UNIT()], tt.map((r, i) => [i + 1, r.name, A(r.artist), num(amount(r))]));
  $("top-album").innerHTML = table(["#", "Album", "Artist", UNIT()], tal.map((r, i) => [i + 1, r.name, A(r.artist), num(amount(r))]));

  const [f, g, k, m, t] = await Promise.all([
    rpc("stats_fun", F({ since })),
    rpc("stats_genres", F({ since })),
    rpc("stats_skips", F({ since })),
    rpc("stats_more", F({ since })),
    rpc("stats_timeline", F({ since, grain })),
  ]);
  if (token !== rangeToken) return;
  showTimeline(t, since);
  showFacts(f, k, m);
  showWhen(f, t);
  showGenres(g, t, since);
  showSkips(k);
  showDiscoveries(f);
  $("first-songs").innerHTML = table(["Year", "Song", "Artist"], m.first_songs.map((r) => [r.year, r.name, A(r.artist)]));
}

// ── Big numbers at the top: totals for the chosen range ──
function showSummary(s, since) {
  $("summary").innerHTML = (MIN
    ? [["Minutes", num(s.minutes)], ["Plays", num(s.plays)], ["Artists", num(s.artists)], ["Songs", num(s.tracks)]]
    : [["Plays", num(s.plays)], ["Minutes", num(s.minutes)], ["Artists", num(s.artists)], ["Songs", num(s.tracks)]])
    .map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join("");
  $("range-summary").textContent = since
    ? `${new Date(since).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} – today`
    : firstPlay ? `${new Date(firstPlay).toLocaleDateString(undefined, { month: "long", year: "numeric" })} – today` : "";
}

// ── Over time ──
function timePoints(series, grain, since) {
  const today = new Date().toISOString().slice(0, 10);
  return buckets(series, grain, since ? since.slice(0, 10) : null, since ? today : null);
}
function showTimeline(t, since) {
  const pts = timePoints(t.series, t.grain, since);
  const per = { day: "day", week: "week", month: "month" }[t.grain];
  $("timeline-note").textContent = `${MIN ? "Minutes" : "Plays"} per ${per}. Hover for details.`;
  const points = pts.map((r) => ({
    label: bucketLabel(r.t, t.grain), value: amount(r),
    tip: `<b>${bucketLabel(r.t, t.grain, true)}</b><br>${both({ minutes: r.minutes || 0, plays: r.plays || 0 })}`,
  }));
  (points.length <= 40 ? columns : line)($("timeline"), points, { height: 220 });

  // Skip rate per bucket: skipped full plays + quick plays, out of all starts. Live plays don't say.
  const skipPts = pts.map((r) => {
    const starts = (r.known || 0) + (r.quick || 0), skips = (r.skipped || 0) + (r.quick || 0);
    return {
      label: bucketLabel(r.t, t.grain), value: starts >= 5 ? (100 * skips) / starts : null,
      tip: `<b>${bucketLabel(r.t, t.grain, true)}</b><br>` + (starts >= 5 ? `${Math.round((100 * skips) / starts)}% skipped (${num(skips)} of ${num(starts)})` : "No skip data"),
    };
  });
  if (skipPts.some((p) => p.value != null)) line($("skip-timeline"), skipPts, { height: 160, max: 100, area: false, fmtTick: (v) => Math.round(v) + "%" });
  else $("skip-timeline").innerHTML = '<p class="muted">Skips only come from uploaded Spotify history.</p>';
}

// ── Fun facts ──
function showFacts(f, k, m) {
  const hours = MIN ? f.hours_min : f.hours;
  const total = hours.reduce((a, b) => a + b, 0);
  const peak = hours.indexOf(Math.max(...hours));
  const s = f.longest_streak;
  const starts = k.full_plays + k.quick, skips = k.full_skips + k.quick;
  const parts = m.day_parts || {};
  const [partName, partPct] = Object.entries({ "morning person": parts.morning, "afternoon person": parts.afternoon,
    "evening person": parts.evening, "night owl": parts.night }).sort((a, b) => b[1] - a[1])[0] || ["–", 0];
  const partRange = { "morning person": "5am–noon", "afternoon person": "noon–6pm", "evening person": "6pm–midnight", "night owl": "midnight–5am" }[partName];
  const L = m.longest_session, W = m.weekend;
  const facts = [
    ["Most played song", m.top_song && `${esc(m.top_song.name)} · ${cell(A(m.top_song.artist))}, ${num(amount(m.top_song))} ${unit()}`],
    ["Most played album", m.top_album && `${esc(m.top_album.name)} · ${cell(A(m.top_album.artist))}, ${num(m.top_album.plays)} plays`],
    ["You're a…", total ? `${partName}: ${partPct}% of plays ${partRange}` : null],
    ["Peak hour", total ? hourName(peak) : null],
    ["Longest session", L && `${duration(L.minutes)} straight, ${num(L.songs)} songs on ${day(L.started)}`],
    ["Average day", m.avg_day != null ? `${num(m.avg_day)} minutes on days you listen` : null],
    ["Weekends vs weekdays", W && `${W.weekend > W.weekday ? "Weekend" : "Weekday"} listener: ${num(W.weekend)} vs ${num(W.weekday)} min a day`],
    ["Longest streak", s && `${num(s.days)} days in a row (${day(s.from)} – ${day(s.to)})`],
    ["Biggest day", f.biggest_day && `${num(f.biggest_day.plays)} songs, ${duration(f.biggest_day.minutes)} on ${day(f.biggest_day.day)}`],
    ["On repeat", f.on_repeat && `${esc(f.on_repeat.name)} · ${cell(A(f.on_repeat.artist))}, ${f.on_repeat.plays}× on ${day(f.on_repeat.day)}`],
    ["Ride or die", m.loyal && `${cell(A(m.loyal.name))}: played in ${m.loyal.years} different years (${m.loyal.first_year}–${m.loyal.last_year})`],
    ["One-song wonder", m.one_song_wonder && `${cell(A(m.one_song_wonder.name))}: ${m.one_song_wonder.share}% of plays are ${esc(m.one_song_wonder.track)}`],
    ["Top 10 loyalty", m.top10_share != null ? `${m.top10_share}% of plays are your top 10 artists` : null],
    ["Skip rate", starts ? `${pct(skips, starts)}% of songs you started` : null],
    ["Days with music", num(f.days_listened)],
    ["Listening sessions", num(m.sessions)],
    ["New artists", num(f.discoveries.count)],
  ];
  $("facts").innerHTML = facts.map(([k2, v]) =>
    `<div><div class="muted">${esc(k2)}</div><b>${v ?? "–"}</b></div>`).join("");
}
const cell = (c) => (c && typeof c === "object" ? c.html : esc(c));

// ── When & where ──
function showWhen(f, t) {
  $("tz").textContent = f.timezone.replace(/_/g, " ");
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const c of t.heat) grid[c.d - 1][c.h] = amount(c);
  heatmap($("heat"), grid, { unit: unit() });
  const hours = MIN ? f.hours_min : f.hours, weekdays = MIN ? f.weekdays_min : f.weekdays;
  $("hours").innerHTML = bars(hours.map((n, h) => [hourName(h), n]));
  $("weekdays").innerHTML = bars(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => [d, weekdays[i]]));
  $("platforms").innerHTML = bars(f.platforms.map((p) => [p.name, amount(p)]).sort((a, b) => b[1] - a[1]));
}

// Turn [{name, series:[{t, minutes, plays}]}] into small multiples on the same time buckets.
function toMultiples(list, grain, since, link) {
  const all = list.flatMap((a) => a.series);
  if (!all.length) return [];
  const sorted = all.map((r) => r.t).sort();
  const frame = since ? timePoints([], grain, since) : buckets([{ t: sorted[0] }, { t: sorted.at(-1) }], grain);
  const frameAll = since ? buckets([{ t: since.slice(0, 10) }, { t: new Date().toISOString().slice(0, 10) }], grain) : frame;
  return list.map((a) => {
    const by = new Map(a.series.map((r) => [String(r.t).slice(0, 10), r]));
    return {
      name: a.name, href: link ? `/artist?name=${encodeURIComponent(a.name)}&u=${encodeURIComponent(profile.slug)}` : null,
      total: MIN ? a.total : a.total_plays,
      points: frameAll.map((b) => {
        const r = by.get(b.t) || {};
        return { value: amount(r), tip: `${bucketLabel(b.t, grain, true)}<br>${both({ minutes: r.minutes || 0, plays: r.plays || 0 })}` };
      }),
    };
  });
}

// ── Genres ──
function showGenres(g, t, since) {
  $("genre-note").textContent = `Genres come from MusicBrainz and cover ${g.coverage}% of these plays. Songs can count toward a few genres.`;
  $("genres").innerHTML = bars(g.top.map((r) => [r.name, amount(r)]).sort((a, b) => b[1] - a[1]));
  multiples($("genre-lines"), toMultiples(t.genres, t.grain, since, false), { unit: unit() });
  multiples($("artist-lines"), toMultiples(t.artists, t.grain, since, true), { unit: unit() });
  $("genre-months").innerHTML = folded(["Month", "Top genres"], g.months.map((r) => [monthName(r.month), r.genres.join(", ")]));
}

// ── Seasons: all years together, or each season of each year ──
async function showSeasons() {
  const current = fresh("showSeasons");
  const s = await rpc("stats_seasons", F());
  if (!current()) return;
  const comb = s.combined;
  const totalAll = comb.reduce((a, r) => a + amount(r), 0);
  const list = (xs) => xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs.at(-1);
  $("seasons-combined").innerHTML =
    '<div class="seasons">' + comb.map((r) => {
      const so = r.standout.slice(0, 3);
      return `
      <div class="season">
        <h3>${esc(r.name)}</h3>
        <p class="season-lead">${so.length
          ? `More ${list(so.map((x) => `<b title="${x.lift}× as much as the rest of the year, in ${x.years} different years">${esc(x.name)}</b>`))}`
          : '<span class="muted">Nothing stands out yet.</span>'}</p>
        <div class="season-total"><b>${num(amount(r))}</b> ${unit()} · ${pct(amount(r), totalAll)}% of the year</div>
        <details>
          <summary>Top genres, artists and songs</summary>
          ${r.standout.length ? `<div class="season-label">Played more than the rest of the year</div>
            <ol>${r.standout.map((x) => `<li>${esc(x.name)} <span class="muted">${x.lift}× · ${x.years} years</span></li>`).join("")}</ol>` : ""}
          <div class="season-label">Top genres</div>${bars(r.genres.slice(0, 5).map((x) => [x.name, amount(x)]))}
          <div class="season-label">Top artists</div>
          <ol>${r.artists.slice(0, 3).map((x) => `<li>${cell(A(x.name))}</li>`).join("")}</ol>
          <div class="season-label">Top songs</div>
          <ol>${r.tracks.slice(0, 3).map((x) => `<li>${esc(x.name)} <span class="muted">· ${esc(x.artist)}</span></li>`).join("")}</ol>
        </details>
      </div>`; }).join("") + "</div>" +
    '<div id="season-chart" class="chart season-chart"></div>';
  columns($("season-chart"), comb.map((r) => ({ label: r.name, value: amount(r), tip: `<b>Every ${r.name.toLowerCase()}</b><br>${both(r)}` })), { height: 160, maxBar: 80 });

  const each = s.each;
  $("seasons-each").innerHTML = '<div id="season-each-chart" class="chart"></div><div id="season-each-table"></div>';
  columns($("season-each-chart"), [...each].reverse().map((r) => ({
    label: r.q === 0 ? String(r.y).slice(2) : "", value: amount(r),
    tip: `<b>${esc(r.label)}</b><br>${both(r)}<br>${esc(r.genres.join(", "))}`,
  })), { height: 180 });
  $("season-each-table").innerHTML = folded(["Season", UNIT(), "Top artist", "Top genres"],
    each.map((r) => [r.label, num(amount(r)), A(r.top_artist), r.genres.join(", ")]), 8);

  document.querySelectorAll("#season-mode button").forEach((b) => (b.onclick = () => {
    document.querySelectorAll("#season-mode button").forEach((x) => x.classList.toggle("active", x === b));
    $("seasons-combined").hidden = b.dataset.mode !== "combined";
    $("seasons-each").hidden = b.dataset.mode !== "each";
    window.dispatchEvent(new Event("resize"));     // charts that were hidden draw at the right width
  }));
}

// ── Skips & discoveries ──
function showSkips(k) {
  const starts = k.full_plays + k.quick, skips = k.full_skips + k.quick;
  $("skip-rate").textContent = starts
    ? `You skipped ${num(skips)} of ${num(starts)} songs you started (${pct(skips, starts)}%): ` +
      `${num(k.quick)} in the first 30 seconds and ${num(k.full_skips)} later on. Skips only come from uploaded history.`
    : "Skips only come from uploaded Spotify history.";
  $("most-skipped").innerHTML = table(["Track", "Artist", "Skipped"], k.most_skipped.map((r) => [r.name, A(r.artist), `${r.rate}% of ${num(r.plays)}`]));
  $("ride-or-die").innerHTML = table(["Track", "Artist", "Plays"], k.ride_or_die.map((r) => [r.name, A(r.artist), num(r.plays)]));
}
function showDiscoveries(f) {
  const since = document.querySelector("#ranges .active")?.dataset.days;
  $("discovery-count").textContent = since
    ? `${num(f.discoveries.count)} artists you'd never played before.`
    : `${num(f.discoveries.count)} artists in total.`;
  $("discoveries").innerHTML = table(["Artist", "First played", UNIT()], f.discoveries.top.map((r) => [A(r.name), day(r.first_at), num(amount(r))]));
  $("firsts").innerHTML = table(["Artist", "First song", "When"], f.firsts.map((r) => [A(r.name), r.first_track, day(r.first_at)]));
  $("eras").innerHTML = folded(["Month", "Artist", UNIT()], f.eras.map((r) => [monthName(r.month), A(r.artist),
    MIN ? `${num(r.minutes)} of ${num(r.total_min)}` : `${num(r.plays)} of ${num(r.total)}`]));
}

// ── All time ──
async function showYears() {
  const current = fresh("showYears");
  const rows = await rpc("stats_by_year", F());
  if (!current()) return;
  columns($("years-chart"), rows.map((r) => ({ label: String(r.year), value: amount(r),
    tip: `<b>${r.year}</b><br>${both(r)}<br>Top artist: ${esc(MIN ? r.top_artist_min : r.top_artist)}` })), { height: 200 });
  $("years").innerHTML = MIN
    ? table(["Year", "Minutes", "Plays", "Top artist"], rows.map((r) => [r.year, num(r.minutes), num(r.plays), A(r.top_artist_min)]))
    : table(["Year", "Plays", "Minutes", "Top artist"], rows.map((r) => [r.year, num(r.plays), num(r.minutes), A(r.top_artist)]));
}

async function showRecent() {
  const current = fresh("showRecent");
  const rows = await rpc("stats_recent", F({ lim: 50 }));
  if (!current()) return;
  const when = (t) => new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  $("recent").innerHTML = table(["When", "Track", "Artist", "Album"],
    rows.map((r) => [when(r.played_at), r.track, A(r.artist), r.album]));
}

// Your own page: make it public/private and get the share link.
function showOwnerControls() {
  $("owner-controls").hidden = false;
  const render = () => {
    $("visibility").textContent = profile.is_public ? "public" : "private";
    $("toggle-public").textContent = profile.is_public ? "Make private" : "Make public";
    $("share-link").innerHTML = profile.is_public ? `<a href="/u/${esc(profile.slug)}">Share link</a>` : "";
  };
  render();
  $("toggle-public").onclick = async () => {
    const { error } = await sb.from("profiles").update({ is_public: !profile.is_public }).eq("id", profile.id);
    if (error) return alert("Couldn't change it: " + error.message);
    profile.is_public = !profile.is_public;
    render();
  };
}

main().catch((err) => {
  console.error(err);
  $("message").innerHTML = `<p>Something went wrong loading stats: ${esc(err.message || err)}</p>`;
});
