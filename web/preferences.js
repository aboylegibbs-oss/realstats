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
  ({ data: profile } = await sb.from("profiles").select("id, is_public, slug").eq("id", user.id).single());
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
