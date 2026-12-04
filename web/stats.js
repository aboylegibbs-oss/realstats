// Stats page. Which page to show comes from the address:
//   /            → the site owner's page
//   /u/<slug>    → someone's public page
//   /me          → your own page (log in first)
// All numbers come from database functions (stats_*), which only answer for
// public pages or your own, so this page can never show someone's private data.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, OWNER_SLUG } from "./config.js";
import { getUnits } from "./units.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const num = (n) => Number(n || 0).toLocaleString();

function table(headers, rows) {
  if (!rows.length) return '<p class="muted">Nothing here yet.</p>';
  const isNum = (c) => /^[\d,.]+%?( of [\d,]+)?$|^\d+% of/.test(String(c));
  const kind = headers.map((h, i) => (h === "#" ? "rank" : rows.every((r) => isNum(r[i])) ? "num" : ""));
  return "<table><tr>" + headers.map((h, i) => `<th class="${kind[i]}">${h === "#" ? "" : h}</th>`).join("") + "</tr>" +
    rows.map((r) => "<tr>" + r.map((c, i) => `<td class="${kind[i]}">${esc(c)}</td>`).join("") + "</tr>").join("") + "</table>";
}

async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data || [];
}

// ── Which page? ────────────────────────────────────────────────────────
const path = location.pathname.replace(/\/+$/, "");
const wantsMe = path === "/me";
const slug = wantsMe ? null : (path.match(/^\/u\/([\w-]+)/)?.[1] || OWNER_SLUG);

// ── Login link in the header ───────────────────────────────────────────
async function renderAuth() {
  const { data: { user } } = await sb.auth.getUser();
  $("auth").innerHTML = user
    ? `${esc(user.user_metadata.full_name || user.email)} · <a href="#" id="logout">Log out</a>`
    : `<a href="#" id="login">Log in</a>`;
  if (user) $("logout").onclick = async (e) => { e.preventDefault(); await sb.auth.signOut(); location.reload(); };
  else $("login").onclick = (e) => {
    e.preventDefault();
    sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + "/me" } });
  };
  return user;
}

// ── Main ───────────────────────────────────────────────────────────────
let profile;
// Plays or minutes (set in Preferences). MIN picks the minutes number wherever there's a choice.
let MIN = false;
const UNIT = () => (MIN ? "Minutes" : "Plays");
const amount = (r) => (MIN ? Math.round(r.minutes) : r.plays);

async function main() {
  const user = await renderAuth();
  MIN = (await getUnits(sb, user)) === "minutes";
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
  if (profile.avatar_url) $("avatar").outerHTML = `<img class="avatar" id="avatar" alt="" src="${esc(profile.avatar_url)}">`;

  const [s] = await rpc("stats_summary", { uid: profile.id });
  const since = (d) => new Date(d).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  $("since").textContent = s.plays ? `Listening since ${since(s.first_play)}` : "No plays yet.";
  $("summary").innerHTML = (MIN
    ? [["Minutes", num(s.minutes)], ["Plays", num(s.plays)], ["Artists", num(s.artists)], ["Songs", num(s.tracks)]]
    : [["Plays", num(s.plays)], ["Hours", num(Math.round(s.minutes / 60))], ["Artists", num(s.artists)], ["Songs", num(s.tracks)]])
    .map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join("");

  if (profile.is_me) {
    showOwnerControls();
    // Remember your time zone so "what hour you listen" is in your local time for everyone.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) await sb.from("profiles").update({ timezone: tz }).eq("id", profile.id);
  }
  document.querySelectorAll("#ranges button").forEach((b) => (b.onclick = () => showRange(b)));
  showRange(document.querySelector('#ranges button[data-days="30"]'));
  showYears();
  showRecent();
}

async function showRange(button) {
  document.querySelectorAll("#ranges button").forEach((b) => b.classList.toggle("active", b === button));
  const days = button.dataset.days;
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : null;
  const [s] = await rpc("stats_summary", { uid: profile.id, since });
  $("range-summary").textContent = MIN
    ? `${num(s.minutes)} minutes · ${num(s.plays)} plays`
    : `${num(s.plays)} plays · ${num(Math.round(s.minutes / 60))} hours`;
  for (const kind of ["artist", "track", "album"]) {
    const rows = await rpc("stats_top", { uid: profile.id, kind, since, lim: 10, by_minutes: MIN });
    $("top-" + kind).innerHTML = kind === "artist"
      ? table(["#", "Artist", UNIT()], rows.map((r, i) => [i + 1, r.name, num(amount(r))]))
      : table(["#", kind === "track" ? "Track" : "Album", "Artist", UNIT()],
              rows.map((r, i) => [i + 1, r.name, r.artist, num(amount(r))]));
  }
  showFun(since);
}

// ── Fun stuff ──────────────────────────────────────────────────────────
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const day = (d) => new Date(d + (String(d).length === 10 ? "T12:00:00" : "")).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const monthName = (m) => new Date(m + "-15T12:00:00").toLocaleDateString(undefined, { month: "short", year: "numeric" });
const hourName = (h) => (h % 12 || 12) + (h < 12 ? "am" : "pm");

// Simple horizontal bars: [[label, value], ...]
function bars(rows, fmt = num) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return '<table class="bars">' + rows.map(([label, v]) =>
    `<tr><td>${esc(label)}</td><td><div class="track"><div class="bar" style="width:${(100 * v) / max}%"></div></div></td><td>${esc(fmt(v))}</td></tr>`).join("") + "</table>";
}
// Long month-by-month lists: show the latest 12, the rest behind "show all".
function folded(headers, rows, keep = 12) {
  if (rows.length <= keep) return table(headers, rows);
  return table(headers, rows.slice(0, keep)) +
    `<details><summary class="muted">Show all ${rows.length}</summary>${table(headers, rows.slice(keep))}</details>`;
}

async function showFun(since) {
  const [f, g, k] = await Promise.all([rpc("stats_fun", { uid: profile.id, since }),
    rpc("stats_genres", { uid: profile.id, since }), rpc("stats_skips", { uid: profile.id, since })]);
  const starts = k.full_plays + k.quick, skips = k.full_skips + k.quick;
  const hours = MIN ? f.hours_min : f.hours, weekdays = MIN ? f.weekdays_min : f.weekdays;
  const total = hours.reduce((a, b) => a + b, 0);
  const night = hours.slice(0, 5).reduce((a, b) => a + b, 0);
  const peak = hours.indexOf(Math.max(...hours));
  const s = f.longest_streak;

  const facts = [
    ["Peak hour", total ? hourName(peak) : "–"],
    ["Night owl", `${pct(night, total)}% between midnight and 5am`],
    ["Days with music", `${num(f.days_listened)}`],
    ["Longest streak", s ? `${num(s.days)} days in a row (${day(s.from)} – ${day(s.to)})` : "–"],
    ["Biggest day", f.biggest_day ? `${num(f.biggest_day.plays)} songs, ${num(Math.round(f.biggest_day.minutes / 60))} hours on ${day(f.biggest_day.day)}` : "–"],
    ["On repeat", f.on_repeat ? `${f.on_repeat.name} by ${f.on_repeat.artist}, ${f.on_repeat.plays}× on ${day(f.on_repeat.day)}` : "–"],
    ["Skip rate", starts ? `${pct(skips, starts)}%` : "–"],
    ["New artists", num(f.discoveries.count)],
  ];
  $("facts").innerHTML = facts.map(([k, v]) => `<div><div class="muted">${k}</div><b>${esc(v)}</b></div>`).join("");

  $("tz").textContent = f.timezone.replace(/_/g, " ");
  $("hours").innerHTML = bars(hours.map((n, h) => [hourName(h), n]));
  $("weekdays").innerHTML = bars(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => [d, weekdays[i]]));
  $("platforms").innerHTML = bars(f.platforms.map((p) => [p.name, amount(p)]).sort((a, b) => b[1] - a[1]));

  $("genre-note").textContent = `Genres come from MusicBrainz and cover ${g.coverage}% of these plays. Songs can count toward a few genres.`;
  $("genres").innerHTML = g.top.length ? bars(g.top.map((r) => [r.name, amount(r)]).sort((a, b) => b[1] - a[1])) : '<p class="muted">Nothing here yet.</p>';
  $("seasons").innerHTML = folded(["Season", "Top genres"], g.seasons.map((r) => [r.label, r.genres.join(", ")]), 8);
  $("genre-months").innerHTML = folded(["Month", "Top genres"], g.months.map((r) => [monthName(r.month), r.genres.join(", ")]));

  $("skip-rate").textContent = starts
    ? `You skipped ${num(skips)} of ${num(starts)} songs you started (${pct(skips, starts)}%): ` +
      `${num(k.quick)} quick skips under 30 seconds and ${num(k.full_skips)} later on. ` +
      (k.quick ? "" : "Re-upload your Spotify zip to count quick skips. ") +
      "Skips only come from uploaded history."
    : "Skips only come from uploaded Spotify history.";
  $("most-skipped").innerHTML = table(["Track", "Artist", "Skipped"], k.most_skipped.map((r) => [r.name, r.artist, `${r.rate}% of ${num(r.plays)}`]));
  $("ride-or-die").innerHTML = table(["Track", "Artist", "Plays"], k.ride_or_die.map((r) => [r.name, r.artist, num(r.plays)]));

  $("discovery-count").textContent = since
    ? `${num(f.discoveries.count)} artists you'd never played before.`
    : `${num(f.discoveries.count)} artists in total.`;
  $("discoveries").innerHTML = table(["Artist", "First played", UNIT()], f.discoveries.top.map((r) => [r.name, day(r.first_at), num(amount(r))]));
  $("firsts").innerHTML = table(["Artist", "First song", "When"], f.firsts.map((r) => [r.name, r.first_track, day(r.first_at)]));
  $("eras").innerHTML = folded(["Month", "Artist", UNIT()], f.eras.map((r) => [monthName(r.month), r.artist,
    MIN ? `${num(r.minutes)} of ${num(Math.round(r.total_min))}` : `${num(r.plays)} of ${num(r.total)}`]));
}

async function showYears() {
  const rows = await rpc("stats_by_year", { uid: profile.id });
  $("years").innerHTML = MIN
    ? table(["Year", "Minutes", "Plays", "Top artist"], rows.map((r) => [r.year, num(r.minutes), num(r.plays), r.top_artist_min]))
    : table(["Year", "Plays", "Hours", "Top artist"], rows.map((r) => [r.year, num(r.plays), num(r.hours), r.top_artist]));
}

async function showRecent() {
  const rows = await rpc("stats_recent", { uid: profile.id, lim: 50 });
  const when = (t) => new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  $("recent").innerHTML = table(["When", "Track", "Artist", "Album"],
    rows.map((r) => [when(r.played_at), r.track, r.artist, r.album]));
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
