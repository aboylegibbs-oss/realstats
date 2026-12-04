// "plays" or "minutes": how stats are measured. Kept in this browser (localStorage) and,
// for logged-in people, on their profile so it's the same on every device.
const KEY = "realstats-units";

export function setLocalUnits(units) {
  try { localStorage.setItem(KEY, units); } catch {}
}

export async function getUnits(sb, user) {
  let units = null;
  try { units = localStorage.getItem(KEY); } catch {}
  if (user) {
    const { data } = await sb.from("profiles").select("units").eq("id", user.id).single();
    if (data?.units) { units = data.units; setLocalUnits(units); }
  }
  return units === "minutes" ? "minutes" : "plays";
}
