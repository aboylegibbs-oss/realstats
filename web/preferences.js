// Preferences. "Measure in minutes" is saved in this browser, and on your profile when
// you're logged in (so it follows you to other devices).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";
import { getUnits, setLocalUnits } from "./units.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);

const { data: { user } } = await sb.auth.getUser();
$("units").checked = (await getUnits(sb, user)) === "minutes";

let profile = null;
if (user) {
  ({ data: profile } = await sb.from("profiles").select("id, is_public, slug, display_name, spotify_name, custom_name").eq("id", user.id).single());
  $("who").textContent = "Saved to your account, so it follows you on any device.";
} else {
  $("who").innerHTML = 'Saved in this browser only. <a href="/me">Log in</a> to save it to your account.';
}

$("units").onchange = async () => {
  const units = $("units").checked ? "minutes" : "plays";
  setLocalUnits(units);
  if (user) {
    const { error } = await sb.from("profiles").update({ units }).eq("id", user.id);
    if (error) alert("Couldn't save that: " + error.message);
  }
};

// Public/private page, for logged-in people.
if (profile) {
  $("public-row").hidden = false;
  const render = () => {
    $("public").checked = profile.is_public;
    $("public-note").innerHTML = profile.is_public
      ? `Anyone with your link can see your stats: <a href="/u/${profile.slug}">${location.host}/u/${profile.slug}</a>`
      : "Only you can see your stats.";
  };
  render();
  $("public").onchange = async () => {
    const { error } = await sb.from("profiles").update({ is_public: $("public").checked }).eq("id", profile.id);
    if (error) { alert("Couldn't change it: " + error.message); $("public").checked = profile.is_public; return; }
    profile.is_public = $("public").checked;
    render();
  };
}

// Name on your page: what you type here wins, then your Spotify username (if you've
// connected Spotify), then your Google name. Leave it empty to use the default.
if (profile) {
  $("name-row").hidden = false;
  const fallback = profile.spotify_name || profile.display_name || "";
  const source = profile.spotify_name ? "your Spotify username" : "your Google name";
  const note = (saved) => {
    $("name-note").textContent = (saved ? `${saved} ` : "") +
      `Leave it empty to use ${source}${fallback ? `, ${fallback}` : ""}.`;
  };
  $("custom-name").value = profile.custom_name || "";
  $("custom-name").placeholder = fallback;
  note();
  $("name-row").onsubmit = async (e) => {
    e.preventDefault();
    const custom_name = $("custom-name").value.trim() || null;
    $("save-name").disabled = true;
    const { error } = await sb.from("profiles").update({ custom_name }).eq("id", profile.id);
    $("save-name").disabled = false;
    if (error) { note("Couldn't save your name: " + error.message + "."); return; }
    profile.custom_name = custom_name;
    $("custom-name").value = custom_name || "";
    note(custom_name ? `Saved. Your page now shows ${custom_name}.` : "Saved.");
  };
}
