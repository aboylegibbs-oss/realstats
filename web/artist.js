// One artist, for one person: /artist?name=<artist>&u=<page link id>
// Same privacy as the stats page: it only answers for public pages or your own.
import { OWNER_SLUG } from "./config.js";
import { $, esc, num, pct, day, hourName, duration, table, bars, rpc, renderAuth, unitsFor } from "./common.js";
import { columns, line, buckets, bucketLabel } from "./charts.js";

const params = new URLSearchParams(location.search);
const artistName = params.get("name");
const slug = params.get("u") || OWNER_SLUG;
let MIN = false;
const UNIT = () => (MIN ? "Minutes" : "Plays");
const amount = (r) => Math.round(MIN ? r.minutes ?? 0 : r.plays ?? 0);
const both = (r) => `${num(r.minutes)} minutes · ${num(r.plays)} plays`;
const fullDate = (t) => new Date(t).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const time = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

async function main() {
  const user = await renderAuth(location.pathname + location.search);
  MIN = await unitsFor(user);
  if (!artistName) { $("message").innerHTML = "<p>No artist picked. Click an artist on a stats page.</p>"; return; }
  const [profile] = await rpc("stats_profile", { page_slug: slug });
  if (!profile) { $("message").innerHTML = "<p>This page is private or doesn't exist.</p>"; return; }
  const a = await rpc("stats_artist", { uid: profile.id, artist_name: artistName });
  if (!a) { $("message").innerHTML = `<p>No plays of ${esc(artistName)} yet.</p>`; return; }

  document.title = `${a.name} · #RealStatsEnjoyer`;
  $("page").hidden = false;
  $("back").href = profile.slug === OWNER_SLUG ? "/" : `/u/${profile.slug}`;
  $("back").textContent = `← ${profile.is_me ? "Your" : (profile.display_name || "Their") + "'s"} stats`;
  $("name").textContent = a.name;
  document.querySelector(".artist-avatar").textContent = [...(a.name.trim() || "?")][0].toUpperCase();
  const rank = MIN ? a.rank_minutes : a.rank_plays;
  $("rank").textContent = `#${num(rank)} of ${num(a.artists_total)} artists by ${MIN ? "minutes" : "plays"} · ${a.share}% of all plays`;
  $("genres").innerHTML = (a.genres || []).map((g) => `<span class="chip">${esc(g)}</span>`).join("");

  $("summary").innerHTML = (MIN
    ? [["Minutes", num(a.minutes)], ["Plays", num(a.plays)], ["Songs", num(a.songs)], ["Days listened", num(a.days_listened)]]
    : [["Plays", num(a.plays)], ["Minutes", num(a.minutes)], ["Songs", num(a.songs)], ["Days listened", num(a.days_listened)]])
    .map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join("");

  // How you met
  const f = a.first;
  $("met").innerHTML = `You first played <b>${esc(f.track)}</b>${f.album ? ` from <i>${esc(f.album)}</i>` : ""} on ` +
    `${fullDate(f.at)} at ${time(f.at)}. Most recently: ${esc(a.last.track)} on ${day(a.last.at)}.`;
  $("first-songs").innerHTML = table(["#", "Song", "First heard"], a.first_songs.map((r, i) => [i + 1, r.name, day(r.at)]));
  $("years").innerHTML = table(["Year", UNIT(), "First song"], [...a.by_year].reverse().map((r) => [r.year, num(amount(r)), r.first_song]));

  // Over time: every month from the first listen to now, gaps as zero.
  const pts = buckets(a.by_month, "month", a.by_month[0].t, new Date().toISOString().slice(0, 10));
  $("timeline-note").textContent = `${UNIT()} per month since you first heard them. Hover for details.`;
  const monthly = pts.map((r) => ({ label: bucketLabel(r.t, "month"), value: amount(r),
    tip: `<b>${bucketLabel(r.t, "month", true)}</b><br>${both({ minutes: r.minutes || 0, plays: r.plays || 0 })}` }));
  (monthly.length <= 30 ? columns : line)($("timeline"), monthly, { height: 220 });
  columns($("years-chart"), a.by_year.map((r) => ({ label: String(r.year), value: amount(r),
    tip: `<b>${r.year}</b><br>${both(r)}<br>First song: ${esc(r.first_song)}` })), { height: 180 });

  // Favorites
  $("top-tracks").innerHTML = table(["#", "Song", UNIT()], a.top_tracks.map((r, i) => [i + 1, r.name, num(amount(r))]));
  $("top-albums").innerHTML = table(["#", "Album", "Songs", UNIT()], a.top_albums.map((r, i) => [i + 1, r.name, num(r.songs), num(amount(r))]));

  // Fun facts
  const k = a.skips, starts = k.full_plays + k.quick, skips = k.full_skips + k.quick;
  const hours = a.hours.map(amount), weekdays = a.weekdays.map(amount);
  const peak = hours.indexOf(Math.max(...hours));
  const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const s = a.longest_streak, b = a.biggest_day;
  const facts = [
    ["Top song", a.top_tracks[0] && `${a.top_tracks[0].name}, ${num(amount(a.top_tracks[0]))} ${UNIT().toLowerCase()}`],
    ["Top album", a.top_albums[0] && a.top_albums[0].name],
    ["Biggest day", b && `${num(b.plays)} songs, ${duration(b.minutes)} on ${day(b.day)}`],
    ["Longest streak", s && `${num(s.days)} day${s.days > 1 ? "s" : ""} in a row (${day(s.from)} – ${day(s.to)})`],
    ["Peak hour", hourName(peak)],
    ["Favorite day", dayNames[weekdays.indexOf(Math.max(...weekdays))]],
    ["Skip rate", starts ? `${pct(skips, starts)}% of ${num(starts)} starts` : null],
    ["Fan for", `${a.by_year.length} year${a.by_year.length > 1 ? "s" : ""} (${a.by_year[0].year}–${a.by_year.at(-1).year})`],
  ];
  $("facts").innerHTML = facts.map(([k2, v]) => `<div><div class="muted">${esc(k2)}</div><b>${esc(v ?? "–")}</b></div>`).join("");

  // When
  $("hours").innerHTML = bars(hours.map((n, h) => [hourName(h), n]));
  $("weekdays").innerHTML = bars(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => [d, weekdays[i]]));
}

main().catch((err) => {
  console.error(err);
  $("message").innerHTML = `<p>Something went wrong: ${esc(err.message || err)}</p>`;
});
