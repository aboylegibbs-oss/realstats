// Stats page. Which page to show comes from the address:
//   /            → the site owner's page
//   /u/<slug>    → someone's public page
//   /me          → your own page (log in first)
// All numbers come from database functions (stats_*), which only answer for
// public pages or your own, so this page can never show someone's private data.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, OWNER_SLUG } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const num = (n) => Number(n || 0).toLocaleString();

function table(headers, rows) {
  if (!rows.length) return '<p class="muted">Nothing here yet.</p>';
  return "<table><tr>" + headers.map((h) => `<th>${h}</th>`).join("") + "</tr>" +
    rows.map((r) => "<tr>" + r.map((c) => `<td>${esc(c)}</td>`).join("") + "</tr>").join("") + "</table>";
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

async function main() {
  const user = await renderAuth();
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
  const since = (d) => new Date(d).toLocaleDateString(undefined, { month: "short", year: "numeric" });
  $("summary").textContent = s.plays
    ? `${num(s.plays)} plays · ${num(Math.round(s.minutes / 60))} hours · ${num(s.artists)} artists · ` +
      `${num(s.tracks)} songs · since ${since(s.first_play)}`
    : "No plays yet.";

  if (profile.is_me) showOwnerControls();
  document.querySelectorAll("#ranges button").forEach((b) => (b.onclick = () => showRange(b)));
  showRange(document.querySelector('#ranges button[data-days="30"]'));
  showYears();
  showRecent();
}

async function showRange(button) {
  document.querySelectorAll("#ranges button").forEach((b) => (b.style.fontWeight = b === button ? "bold" : ""));
  const days = button.dataset.days;
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : null;
  const [s] = await rpc("stats_summary", { uid: profile.id, since });
  $("range-summary").textContent = `${num(s.plays)} plays · ${num(Math.round(s.minutes / 60))} hours`;
  for (const kind of ["artist", "track", "album"]) {
    const rows = await rpc("stats_top", { uid: profile.id, kind, since, lim: 10 });
    $("top-" + kind).innerHTML = kind === "artist"
      ? table(["#", "Artist", "Plays"], rows.map((r, i) => [i + 1, r.name, num(r.plays)]))
      : table(["#", kind === "track" ? "Track" : "Album", "Artist", "Plays"],
              rows.map((r, i) => [i + 1, r.name, r.artist, num(r.plays)]));
  }
}

async function showYears() {
  const rows = await rpc("stats_by_year", { uid: profile.id });
  $("years").innerHTML = table(["Year", "Plays", "Hours", "Top artist"],
    rows.map((r) => [r.year, num(r.plays), num(r.hours), r.top_artist]));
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
    $("share-link").textContent = profile.is_public ? `Share: ${location.origin}/u/${profile.slug}` : "";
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
