// Upload page: log in with Google, read a Spotify "Extended streaming history" export
// in the browser, and save the plays to Supabase under the logged-in user.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import JSZip from "https://esm.sh/jszip@3";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
const log = (msg) => { $("log").textContent += msg + "\n"; };

const MIN_MS = 30_000;   // Spotify counts a "stream" after 30 seconds; shorter plays are dropped
const BATCH = 1000;

// ── Login ──────────────────────────────────────────────────────────────
async function showUser() {
  const { data: { user } } = await sb.auth.getUser();
  $("signed-out").hidden = !!user;
  $("signed-in").hidden = !user;
  if (user) $("who").textContent = user.user_metadata.full_name || user.email;
  return user;
}
$("login").onclick = () =>
  sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + "/upload" } });
$("logout").onclick = async (e) => { e.preventDefault(); await sb.auth.signOut(); showUser(); };
sb.auth.onAuthStateChange(() => showUser());
showUser();

// ── Reading the export ─────────────────────────────────────────────────
// Spotify's zip contains files like "Spotify Extended Streaming History/Streaming_History_Audio_2021-2023_0.json".
// Zips re-made on a Mac contain hidden "__MACOSX/._name.json" files that aren't JSON; skip them.
const isHistoryFile = (path) => {
  const name = path.split("/").pop();
  return /^Streaming_History_Audio.*\.json$/i.test(name) && !path.includes("__MACOSX");
};
function parse(name, text) {
  try {
    const rows = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (Array.isArray(rows)) return rows;
    log(`Skipped ${name}: not a list of plays`);
  } catch {
    log(`Skipped ${name}: couldn't read it`);
  }
  return [];
}
async function readFiles(fileList) {
  const rows = [];
  for (const f of fileList) {
    if (f.name.toLowerCase().endsWith(".zip")) {
      const zip = await JSZip.loadAsync(f);
      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir || !isHistoryFile(path)) continue;
        const name = path.split("/").pop();
        log(`Reading ${name}`);
        for (const r of parse(name, await entry.async("string"))) rows.push(r);
      }
    } else if (isHistoryFile(f.name)) {
      log(`Reading ${f.name}`);
      for (const r of parse(f.name, await f.text())) rows.push(r);
    }
  }
  return rows;
}

// One raw export record → one row for the plays table (or null to skip it).
function toPlay(r, userId) {
  if (!r.master_metadata_track_name || !r.spotify_track_uri) return null; // podcasts/audiobooks/unknown
  if ((r.ms_played ?? 0) < MIN_MS) return null;
  return {
    user_id: userId,
    played_at: r.ts,                       // when it stopped playing, UTC
    ms_played: r.ms_played,
    track: r.master_metadata_track_name,
    artist: r.master_metadata_album_artist_name,
    album: r.master_metadata_album_album_name,
    track_uri: r.spotify_track_uri,
    skipped: !!r.skipped,
    platform: simplifyPlatform(r.platform),
    source: "history",
    // deliberately NOT kept: ip_addr, conn_country, user_agent, offline flags
  };
}
// Songs played for under 30 seconds go to a separate table, only used for skip stats.
function toQuickPlay(r, userId) {
  if (!r.master_metadata_track_name || !r.spotify_track_uri) return null;
  const ms = r.ms_played ?? 0;
  if (ms >= MIN_MS || ms <= 0) return null;   // 0 ms = never actually started
  return {
    user_id: userId, played_at: r.ts, ms_played: ms,
    track: r.master_metadata_track_name, artist: r.master_metadata_album_artist_name,
    track_uri: r.spotify_track_uri,
  };
}
const dedupe = (rows) => [...new Map(rows.map((p) => [p.played_at + p.track_uri, p])).values()];

function simplifyPlatform(p = "") {
  p = p.toLowerCase();
  if (p.includes("ios")) return "iOS";
  if (p.includes("android")) return "Android";
  if (p.includes("os x") || p.includes("osx") || p.includes("mac")) return "Mac";
  if (p.includes("windows")) return "Windows";
  if (p.includes("web")) return "Web";
  if (p.includes("cast") || p.includes("speaker") || p.includes("tv")) return "Speaker/TV";
  return p ? "Other" : null;
}

// ── Saving ─────────────────────────────────────────────────────────────
// An upload replaces your saved history for the dates it covers. Spotify's exports can list the
// same play a second apart in different downloads, so adding on top would count it twice.
// Deletes go a year at a time so no single request is too big. Returns how many rows went.
async function clearRange(table, userId, from, to) {
  let removed = 0;
  for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) {
    const start = from > `${y}` ? from : `${y}-01-01T00:00:00Z`;
    const end = to < `${y + 1}` ? to : `${y + 1}-01-01T00:00:00Z`;
    let q = sb.from(table).delete({ count: "exact" }).eq("user_id", userId).gte("played_at", start);
    q = end === to ? q.lte("played_at", end) : q.lt("played_at", end);
    if (table === "plays") q = q.eq("source", "history");
    const { error, count } = await q;
    if (error) throw error;
    removed += count || 0;
  }
  return removed;
}

$("file").onchange = async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  $("log").textContent = ""; $("summary").innerHTML = "";
  const user = await showUser();
  if (!user) return log("Please log in first.");

  try {
    const raw = await readFiles(files);
    const plays = raw.map((r) => toPlay(r, user.id)).filter(Boolean);
    // Same play can appear twice across files; keep one.
    const unique = dedupe(plays).sort((a, b) => a.played_at.localeCompare(b.played_at));
    const quick = dedupe(raw.map((r) => toQuickPlay(r, user.id)).filter(Boolean));
    log(`${raw.length.toLocaleString()} records → ${unique.length.toLocaleString()} song plays over 30s` +
        ` + ${quick.length.toLocaleString()} quick plays (for skip stats)`);
    if (!unique.length) return log("No song plays found. Is this the Extended streaming history zip?");

    const times = [...unique, ...quick].map((p) => p.played_at).sort();
    const first = times[0], last = times.at(-1);
    log(`Replacing your saved history from ${first.slice(0, 10)} to ${last.slice(0, 10)}…`);
    const removed = await clearRange("plays", user.id, first, last);
    await clearRange("short_plays", user.id, first, last);

    let saved = 0, added = 0;
    for (let i = 0; i < unique.length; i += BATCH) {
      const chunk = unique.slice(i, i + BATCH);
      // ignoreDuplicates + select: only plays that weren't already stored come back
      const { data, error } = await sb.from("plays")
        .upsert(chunk, { onConflict: "user_id,played_at,track_uri", ignoreDuplicates: true })
        .select("id");
      if (error) throw error;
      saved += chunk.length;
      added += data.length;
      $("log").textContent = $("log").textContent.replace(/Saving.*\n?$/, "") + `Saving… ${saved.toLocaleString()} / ${unique.length.toLocaleString()}\n`;
    }

    for (let i = 0; i < quick.length; i += BATCH) {
      const { error } = await sb.from("short_plays")
        .upsert(quick.slice(i, i + BATCH), { onConflict: "user_id,played_at,track_uri", ignoreDuplicates: true });
      if (error) throw error;
      $("log").textContent = $("log").textContent.replace(/Saving.*\n?$/, "") +
        `Saving quick plays… ${Math.min(i + BATCH, quick.length).toLocaleString()} / ${quick.length.toLocaleString()}\n`;
    }

    // History now covers up to `last`, so drop live-logged plays from that period (they'd double count).
    await sb.from("plays").delete().eq("user_id", user.id).eq("source", "api").lte("played_at", last);
    await sb.from("uploads").insert({
      user_id: user.id, files: files.map((f) => f.name), plays_added: added,
      first_play: first, last_play: last,
    });
    const net = added - removed;
    log(`Done! Saved ${added.toLocaleString()} plays in place of the ${removed.toLocaleString()} you had for those dates ` +
        `(${net >= 0 ? "+" : ""}${net.toLocaleString()}).`);
    // Recompute your saved all-time stats (one part at a time; each takes a second or two).
    for (const part of ["fun", "genres", "skips", "more", "timeline", "seasons"]) {
      log(`Updating your all-time stats: ${part}…`);
      const { error } = await sb.rpc("refresh_stats", { uid: user.id, part });
      if (error) log(`Couldn't update ${part} yet; it will update within the hour.`);
    }
    log("See everything on your stats page: " + location.origin + "/me");
    showSummary(unique, first, last);
  } catch (err) {
    console.error(err);
    log("Something went wrong: " + (err.message || err));
  }
};

function showSummary(plays, first, last) {
  const hours = Math.round(plays.reduce((s, p) => s + p.ms_played, 0) / 3_600_000);
  const top = (key) => Object.entries(plays.reduce((m, p) => (m[p[key]] = (m[p[key]] || 0) + 1, m), {}))
    .sort((a, b) => b[1] - a[1]).slice(0, 10);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const list = (rows) => "<table>" + rows.map(([k, n], i) => `<tr><td>${i + 1}</td><td>${esc(k)}</td><td>${n.toLocaleString()}</td></tr>`).join("") + "</table>";
  const d = (s) => new Date(s).toLocaleDateString(undefined, { month: "short", year: "numeric" });
  $("summary").innerHTML = `
    <h2>Your lifetime</h2>
    <p>${plays.length.toLocaleString()} plays · ${hours.toLocaleString()} hours · ${d(first)} – ${d(last)}</p>
    <div class="row"><div><h3>Top artists</h3>${list(top("artist"))}</div>
    <div><h3>Top tracks</h3>${list(top("track"))}</div></div>`;
}
