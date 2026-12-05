// Genre filter: "show my stats minus rap".
// State is { hide: [genres and artist names], keep: [artist names] }. An artist is hidden when
// their main genre is in `hide` (unless kept), or when they're named in `hide` directly.
// The filter lives in the address (?hide=…&keep=…, so a filtered page can be shared) and
// is remembered in this browser.
import { $, esc, num, rpc } from "./common.js";

const KEY = "realstats-filter";
const SEP = "|";
// Quick pick: every genre that's some kind of rap.
// Beat genres (lo-fi hip hop, instrumental hip hop…) aren't rap, so they stay.
const RAP_LIKE = /hip hop|\brap\b|trap|drill|grime|crunk|horrorcore|dirty south|boom bap|phonk|^rage$|bounce/i;
const BEATS = /lo-fi|instrumental|chillhop|jazz hop|glitch hop|trip hop/i;
const isRap = (g) => RAP_LIKE.test(g) && !BEATS.test(g);

let state = { hide: [], keep: [] };
let options = [];          // [{name, plays, artist_count, artists:[{name, plays}]}], someone's main genres
let topArtists = [];       // names, for the "hide an artist" box
let onChange = () => {};
let timer;

const genreNames = () => new Set(options.map((g) => g.name));
const hiddenGenres = () => state.hide.filter((x) => genreNames().has(x));
const hiddenArtistsByHand = () => state.hide.filter((x) => !genreNames().has(x));

// What the stats functions get: nothing at all when there's no filter (so cached stats are used).
export function filterArgs() {
  return state.hide.length ? { hide: state.hide, keep: state.keep.length ? state.keep : null } : {};
}
export const isFiltered = () => state.hide.length > 0;

function load() {
  const q = new URLSearchParams(location.search);
  const split = (s) => (s ? s.split(SEP).map((x) => x.trim()).filter(Boolean) : []);
  if (q.has("hide")) return { hide: split(q.get("hide")), keep: split(q.get("keep")) };
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s?.hide) return { hide: s.hide, keep: s.keep || [] }; } catch {}
  return { hide: [], keep: [] };
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
  const q = new URLSearchParams(location.search);
  q.delete("hide"); q.delete("keep");
  if (state.hide.length) q.set("hide", state.hide.join(SEP));
  if (state.keep.length) q.set("keep", state.keep.join(SEP));
  history.replaceState(null, "", location.pathname + (q.size ? "?" + q : "") + location.hash);
}

// Apply a change: redraw the panel now, reload the stats a moment later (so several
// quick clicks only reload once).
function change(next) {
  state = next;
  save();
  render();
  clearTimeout(timer);
  timer = setTimeout(() => onChange(), 500);
}
const toggle = (list, x) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

export async function setupFilter(uid, changed) {
  onChange = changed;
  state = load();
  $("filter-toggle").onclick = () => {
    const open = $("filter-panel").hidden;
    $("filter-panel").hidden = !open;
    $("filter-toggle").setAttribute("aria-expanded", String(open));
  };
  [options, topArtists] = await Promise.all([
    rpc("stats_filter_options", { uid }),
    rpc("stats_top", { uid, kind: "artist", lim: 50 }).then((r) => r.map((a) => a.name)),
  ]);
  render();
}

function render() {
  const hg = hiddenGenres(), byHand = hiddenArtistsByHand();
  // Button + summary in the range bar
  const parts = [];
  if (hg.length) parts.push(`${hg.length} genre${hg.length > 1 ? "s" : ""}`);
  if (byHand.length) parts.push(`${byHand.length} artist${byHand.length > 1 ? "s" : ""}`);
  $("filter-toggle").textContent = parts.length ? `Hiding ${parts.join(" and ")}` : "Hide genres";
  $("filter-toggle").classList.toggle("on", parts.length > 0);

  const rap = options.filter((g) => isRap(g.name)).map((g) => g.name);
  const allRap = rap.length && rap.every((g) => hg.includes(g));
  const chip = (g) => `<button type="button" class="pick" aria-pressed="${hg.includes(g.name)}" data-genre="${esc(g.name)}">` +
    `${esc(g.name)} <span>${num(g.plays)}</span></button>`;
  const shown = options.slice(0, 24), more = options.slice(24);

  // Artists the chosen genres hide, biggest first, each with a way to keep them.
  const hiddenByGenre = options.filter((g) => hg.includes(g.name)).flatMap((g) => g.artists)
    .sort((a, b) => b.plays - a.plays).slice(0, 18);

  $("filter-panel").innerHTML = `
    <div class="filter-row">
      <p class="filter-label">Quick picks</p>
      <div class="picks">
        <button type="button" class="pick quick" aria-pressed="${!!allRap}" id="pick-rap">All rap <span>${rap.length} genres</span></button>
        ${state.hide.length ? '<button type="button" class="ghost" id="filter-clear">Show everything</button>' : ""}
      </div>
    </div>
    <div class="filter-row">
      <p class="filter-label">Your genres <span class="muted">· an artist is hidden when their main genre is picked</span></p>
      <div class="picks">${shown.map(chip).join("")}</div>
      ${more.length ? `<details${more.some((g) => hg.includes(g.name)) ? " open" : ""}><summary>${more.length} more genres</summary><div class="picks">${more.map(chip).join("")}</div></details>` : ""}
    </div>
    ${hiddenByGenre.length ? `<div class="filter-row">
      <p class="filter-label">Hidden by those genres <span class="muted">· click to keep someone in</span></p>
      <div class="picks">${hiddenByGenre.map((a) => `<button type="button" class="pick artist-pick" aria-pressed="${!state.keep.includes(a.name)}" data-keep="${esc(a.name)}">${esc(a.name)}</button>`).join("")}</div>
    </div>` : ""}
    <div class="filter-row">
      <p class="filter-label">Hide an artist <span class="muted">· for artists with no genre, like ones MusicBrainz doesn't know</span></p>
      <form class="picks" id="hide-artist-form">
        <input type="text" id="hide-artist" list="artist-names" placeholder="Artist name" autocomplete="off" aria-label="Artist to hide">
        <datalist id="artist-names">${topArtists.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
        <button type="submit">Hide artist</button>
        ${byHand.map((n) => `<button type="button" class="pick" aria-pressed="true" data-unhide="${esc(n)}">${esc(n)} <span aria-hidden="true">×</span></button>`).join("")}
      </form>
    </div>`;

  const panel = $("filter-panel");
  panel.querySelectorAll("[data-genre]").forEach((b) => (b.onclick = () =>
    change({ ...state, hide: toggle(state.hide, b.dataset.genre) })));
  panel.querySelectorAll("[data-keep]").forEach((b) => (b.onclick = () =>
    change({ ...state, keep: toggle(state.keep, b.dataset.keep) })));
  panel.querySelectorAll("[data-unhide]").forEach((b) => (b.onclick = () =>
    change({ ...state, hide: state.hide.filter((x) => x !== b.dataset.unhide) })));
  $("pick-rap").onclick = () => change({ ...state,
    hide: allRap ? state.hide.filter((x) => !rap.includes(x)) : [...new Set([...state.hide, ...rap])] });
  if ($("filter-clear")) $("filter-clear").onclick = () => change({ hide: [], keep: [] });
  $("hide-artist-form").onsubmit = (e) => {
    e.preventDefault();
    const typed = $("hide-artist").value.trim();
    if (!typed) return;
    // Match the spelling the stats use when we know it (e.g. "jay-z" → "JAY-Z").
    const name = topArtists.find((n) => n.toLowerCase() === typed.toLowerCase()) || typed;
    if (!state.hide.includes(name)) change({ ...state, hide: [...state.hide, name] });
  };
}
