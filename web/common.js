// Shared bits for the stats page and artist pages.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";
import { getUnits } from "./units.js";

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const num = (n) => Math.round(Number(n) || 0).toLocaleString();
export const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
export const day = (d) => new Date(d + (String(d).length === 10 ? "T12:00:00" : "")).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
export const monthName = (m) => new Date(m.slice(0, 7) + "-15T12:00:00").toLocaleDateString(undefined, { month: "short", year: "numeric" });
export const hourName = (h) => (h % 12 || 12) + (h < 12 ? "am" : "pm");
export const duration = (min) => (min >= 60 ? `${Math.floor(min / 60)}h ${Math.round(min % 60)}m` : `${Math.round(min)}m`);

// Pre-built HTML for a table cell (anything else gets escaped).
export const raw = (html) => ({ html });

// Link to an artist's page. `slug` is whose stats we're looking at.
export function artistLink(name, slug) {
  if (!name) return "";
  return raw(`<a class="artist" href="/artist?name=${encodeURIComponent(name)}&u=${encodeURIComponent(slug)}">${esc(name)}</a>`);
}
export const cellHtml = (c) => (c && typeof c === "object" && "html" in c ? c.html : esc(c));

export function table(headers, rows) {
  if (!rows.length) return '<p class="muted">Nothing here yet.</p>';
  const isNum = (c) => typeof c !== "object" && /^[\d,.]+%?( of [\d,]+)?$|^\d+% of/.test(String(c));
  const kind = headers.map((h, i) => (h === "#" ? "rank" : rows.every((r) => isNum(r[i])) ? "num" : ""));
  return "<table><tr>" + headers.map((h, i) => `<th class="${kind[i]}">${h === "#" ? "" : esc(h)}</th>`).join("") + "</tr>" +
    rows.map((r) => "<tr>" + r.map((c, i) => `<td class="${kind[i]}">${cellHtml(c)}</td>`).join("") + "</tr>").join("") + "</table>";
}

// Horizontal bars: [[label, value], ...]. Labels may be raw() links.
export function bars(rows, fmt = num) {
  if (!rows.length) return '<p class="muted">Nothing here yet.</p>';
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return '<table class="bars">' + rows.map(([label, v]) =>
    `<tr${v === max ? ' class="top"' : ""}><td>${cellHtml(label)}</td><td><div class="track"><div class="bar" style="width:${(100 * v) / max}%"></div></div></td><td>${esc(fmt(v))}</td></tr>`).join("") + "</table>";
}

// Long lists: show the first few, the rest behind "show all".
export function folded(headers, rows, keep = 12) {
  if (rows.length <= keep) return table(headers, rows);
  return table(headers, rows.slice(0, keep)) +
    `<details><summary class="muted">Show all ${rows.length}</summary>${table(headers, rows.slice(keep))}</details>`;
}

export async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data ?? [];
}

// Login link in the top bar. Returns the logged-in user (or null).
export async function renderAuth(redirectPath = "/me") {
  const { data: { user } } = await sb.auth.getUser();
  $("auth").innerHTML = user
    ? `${esc(user.user_metadata.full_name || user.email)} · <a href="#" id="logout">Log out</a>`
    : `<a href="#" id="login">Log in</a>`;
  if (user) $("logout").onclick = async (e) => { e.preventDefault(); await sb.auth.signOut(); location.reload(); };
  else $("login").onclick = (e) => {
    e.preventDefault();
    sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + redirectPath } });
  };
  return user;
}

// Plays or minutes, from Preferences.
export async function unitsFor(user) {
  return (await getUnits(sb, user)) === "minutes";
}
