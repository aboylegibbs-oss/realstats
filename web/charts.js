// Tiny two-ink SVG charts with hover tooltips. No libraries.
// Colors come from the CSS variables in basic.css, so a real palette later is one place.
//   columns(el, points)      bars over time / categories   points: [{label, value, tip}]
//   line(el, points, opts)   one line + soft area, crosshair tooltip
//   heatmap(el, grid, opts)  7 days × 24 hours, light → dark
//   multiples(el, rows)      one small chart per artist/genre (no colors needed to tell them apart)
// Charts redraw themselves when the window is resized.

const NS = "http://www.w3.org/2000/svg";
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const fmt = (n) => Math.round(Number(n) || 0).toLocaleString();

// ── Tooltip (one for the whole page) ──
let tipEl;
function tip(html, x, y) {
  if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "chart-tip"; document.body.append(tipEl); }
  if (html == null) { tipEl.hidden = true; return; }
  tipEl.hidden = false;
  tipEl.innerHTML = html;
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  tipEl.style.left = Math.min(Math.max(8, x - w / 2), innerWidth - w - 8) + "px";
  tipEl.style.top = Math.max(8, y - h - 14) + "px";
}
const hideTip = () => tip(null);

// ── Redraw on resize ──
const drawers = new Map();
let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => drawers.forEach((draw, el) => (el.isConnected ? draw() : drawers.delete(el))), 150);
});
function mount(el, draw) { drawers.set(el, draw); draw(); }

function svg(w, h) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("width", w); s.setAttribute("height", h); s.setAttribute("viewBox", `0 0 ${w} ${h}`);
  s.setAttribute("role", "img");
  return s;
}
function add(parent, tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  parent.append(e);
  return e;
}
// "Nice" axis maximum and 3 gridlines.
function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
const short = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "k" : String(Math.round(n)));
// Bar with 4px rounded top, square at the baseline.
function barPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function grid(s, left, right, top, plotH, max, fmtTick = short) {
  for (let i = 0; i <= 3; i++) {
    const y = top + plotH - (plotH * i) / 3;
    add(s, "line", { x1: left, x2: right, y1: y, y2: y, stroke: css("--line"), "stroke-width": 1 });
    add(s, "text", { x: left - 6, y: y + 4, "text-anchor": "end", class: "axis" }, fmtTick((max * i) / 3));
  }
}
// Show at most ~8 x labels, evenly spaced.
function xLabels(s, points, xAt, y, width = 600) {
  const fit = Math.max(2, Math.min(8, Math.floor(width / 64)));      // ~64px per label so they never collide
  const every = Math.max(1, Math.ceil(points.length / fit));
  points.forEach((p, i) => {
    if (p.label && i % every === 0) add(s, "text", { x: xAt(i), y, "text-anchor": "middle", class: "axis" }, p.label);
  });
}

// ── Columns ──
export function columns(el, points, { height = 200, fmtTick, maxBar = 48 } = {}) {
  mount(el, () => {
    el.innerHTML = "";
    if (!points.length) { el.innerHTML = '<p class="muted">Nothing here yet.</p>'; return; }
    const W = el.clientWidth || 600, H = height, L = 40, R = 6, T = 10, B = 24;
    const plotW = W - L - R, plotH = H - T - B;
    const max = niceMax(Math.max(...points.map((p) => p.value)));
    const s = svg(W, H);
    grid(s, L, W - R, T, plotH, max, fmtTick);
    const step = plotW / points.length, gap = step > 6 ? 2 : step > 3 ? 1 : 0;
    const bw = Math.min(maxBar, Math.max(1, step - gap)), pad = (step - bw) / 2;   // thin bars, centered in their slot
    const bars = points.map((p, i) => {
      const h = (plotH * p.value) / max;
      return add(s, "path", { d: barPath(L + i * step + pad, T + plotH - h, bw, Math.max(h, 0)), fill: css("--mark"), class: "mark" });
    });
    xLabels(s, points, (i) => L + i * step + step / 2, H - 6, plotW);
    // Hit areas: the full column height, wider than the bar.
    points.forEach((p, i) => {
      const hit = add(s, "rect", { x: L + i * step, y: T, width: step, height: plotH, fill: "transparent" });
      hit.onpointerdown = hit.onpointermove = (e) => { bars.forEach((b, j) => b.classList.toggle("dim", j !== i)); tip(p.tip, e.clientX, e.clientY); };
      hit.onpointerleave = () => { bars.forEach((b) => b.classList.remove("dim")); hideTip(); };
    });
    el.append(s);
  });
}

// ── Line (+ soft area) with crosshair ──
export function line(el, points, { height = 200, fmtTick, area = true, max: fixedMax } = {}) {
  mount(el, () => {
    el.innerHTML = "";
    if (points.length < 2) { el.innerHTML = '<p class="muted">Not enough data for a graph yet.</p>'; return; }
    const W = el.clientWidth || 600, H = height, L = 40, R = 10, T = 10, B = 24;
    const plotW = W - L - R, plotH = H - T - B;
    const vals = points.map((p) => p.value).filter((v) => v != null);
    const max = fixedMax ?? niceMax(Math.max(...vals, 0));
    const x = (i) => L + (plotW * i) / (points.length - 1);
    const y = (v) => T + plotH - (plotH * v) / max;
    const s = svg(W, H);
    grid(s, L, W - R, T, plotH, max, fmtTick);
    // Break the line where a value is missing (e.g. no skip data that month).
    let d = "", a = "", open = false, startX = 0;
    points.forEach((p, i) => {
      if (p.value == null) { if (open && area) a += `L${x(i - 1)},${T + plotH}L${startX},${T + plotH}Z`; open = false; return; }
      if (!open) { d += `M${x(i)},${y(p.value)}`; a += `M${x(i)},${y(p.value)}`; startX = x(i); open = true; }
      else { d += `L${x(i)},${y(p.value)}`; a += `L${x(i)},${y(p.value)}`; }
    });
    if (open && area) a += `L${x(points.length - 1)},${T + plotH}L${startX},${T + plotH}Z`;
    if (area) add(s, "path", { d: a, fill: css("--blue-wash") });
    add(s, "path", { d, fill: "none", stroke: css("--mark"), "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" });
    xLabels(s, points, x, H - 6, plotW);
    const cross = add(s, "line", { y1: T, y2: T + plotH, stroke: css("--ink-3"), "stroke-width": 1, visibility: "hidden" });
    const dot = add(s, "circle", { r: 4.5, fill: css("--accent"), stroke: css("--card"), "stroke-width": 2, visibility: "hidden" });
    const hit = add(s, "rect", { x: L, y: T, width: plotW, height: plotH, fill: "transparent" });
    hit.onpointerdown = hit.onpointermove = (e) => {
      const box = s.getBoundingClientRect();
      const i = Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - box.left - L) / plotW) * (points.length - 1))));
      const p = points[i];
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      if (p.value != null) { dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(p.value)); dot.setAttribute("visibility", "visible"); }
      else dot.setAttribute("visibility", "hidden");
      tip(p.tip, e.clientX, e.clientY);
    };
    hit.onpointerleave = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); hideTip(); };
    el.append(s);
  });
}

// ── Heat map: rows = days (Mon..Sun), columns = hours ──
export function heatmap(el, gridVals, { unit = "plays" } = {}) {
  mount(el, () => {
    el.innerHTML = "";
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const W = el.clientWidth || 600, L = 34, T = 4, B = 20, R = 2;
    const cw = (W - L - R) / 24, ch = Math.min(26, Math.max(14, cw * 0.9)), H = T + ch * 7 + B;
    const max = Math.max(1, ...gridVals.flat());
    const s = svg(W, H);
    // Sequential: paper → blue ink, the busiest hour in pink.
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [p0, p1, hot] = [hex(css("--fill")), hex(css("--mark")), css("--accent")];
    const shade = (v) => {
      if (v === max && v > 0) return hot;
      const t = Math.sqrt(v / max);
      return `rgb(${p0.map((c, i) => Math.round(c + t * (p1[i] - c))).join(",")})`;
    };
    const hour = (h) => (h % 12 || 12) + (h < 12 ? "a" : "p");
    days.forEach((d, r) => {
      add(s, "text", { x: L - 6, y: T + r * ch + ch / 2 + 4, "text-anchor": "end", class: "axis" }, d);
      for (let h = 0; h < 24; h++) {
        const v = gridVals[r][h];
        const cell = add(s, "rect", { x: L + h * cw + 1, y: T + r * ch + 1, width: Math.max(1, cw - 2), height: ch - 2, rx: 3, fill: shade(v), class: "mark" });
        cell.onpointerdown = cell.onpointermove = (e) => tip(`<b>${d} ${hour(h)}m</b><br>${fmt(v)} ${unit}`, e.clientX, e.clientY);
        cell.onpointerleave = hideTip;
      }
    });
    for (let h = 0; h < 24; h += 3) add(s, "text", { x: L + h * cw + cw / 2, y: H - 6, "text-anchor": "middle", class: "axis" }, hour(h));
    el.append(s);
  });
}

// ── Small multiples: [{name, href, total, points:[{value, tip}]}] all on one shared scale ──
export function multiples(el, rows, { unit = "plays" } = {}) {
  mount(el, () => {
    el.innerHTML = "";
    if (!rows.length) { el.innerHTML = '<p class="muted">Nothing here yet.</p>'; return; }
    const max = Math.max(1, ...rows.flatMap((r) => r.points.map((p) => p.value)));
    const wrap = document.createElement("div");
    wrap.className = "multiples";
    for (const r of rows) {
      const row = document.createElement("div");
      row.className = "multiple";
      row.innerHTML = `<div class="m-name">${r.href ? `<a href="${esc(r.href)}">${esc(r.name)}</a>` : esc(r.name)}</div>` +
                      `<div class="m-chart"></div><div class="m-total">${fmt(r.total)}</div>`;
      wrap.append(row);
      const box = row.querySelector(".m-chart");
      requestAnimationFrame(() => {
        const W = box.clientWidth || 300, H = 36;
        const s = svg(W, H), n = r.points.length;
        if (n < 2) return;
        const x = (i) => (W * i) / (n - 1), y = (v) => H - 2 - ((H - 4) * v) / max;
        let d = "";
        r.points.forEach((p, i) => (d += `${i ? "L" : "M"}${x(i)},${y(p.value)}`));
        add(s, "path", { d: d + `L${W},${H}L0,${H}Z`, fill: css("--blue-wash") });
        add(s, "path", { d, fill: "none", stroke: css("--mark"), "stroke-width": 1.5, "stroke-linejoin": "round" });
        const dot = add(s, "circle", { r: 3.5, fill: css("--accent"), visibility: "hidden" });
        const hit = add(s, "rect", { x: 0, y: 0, width: W, height: H, fill: "transparent" });
        hit.onpointerdown = hit.onpointermove = (e) => {
          const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - s.getBoundingClientRect().left) / W) * (n - 1))));
          dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(r.points[i].value)); dot.setAttribute("visibility", "visible");
          tip(`<b>${esc(r.name)}</b><br>${r.points[i].tip}`, e.clientX, e.clientY);
        };
        hit.onpointerleave = () => { dot.setAttribute("visibility", "hidden"); hideTip(); };
        box.append(s);
      });
    }
    el.append(wrap);
    const note = document.createElement("div");
    note.className = "axis-note";
    note.textContent = `Same scale for every row · ${unit}`;
    el.append(note);
  });
}

// ── Time buckets: fill in empty days/weeks/months so gaps show as zero ──
const iso = (d) => d.toISOString().slice(0, 10);
export function buckets(rows, grain, from, to) {
  const by = new Map(rows.map((r) => [String(r.t).slice(0, 10), r]));
  if (!rows.length) return [];
  let d = new Date((from || rows[0].t).slice(0, 10) + "T00:00:00Z");
  const end = new Date((to || rows.at(-1).t).slice(0, 10) + "T00:00:00Z");
  if (grain === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (grain === "month") d.setUTCDate(1);
  const out = [];
  while (d <= end && out.length < 2000) {
    out.push(by.get(iso(d)) || { t: iso(d) });
    if (grain === "day") d.setUTCDate(d.getUTCDate() + 1);
    else if (grain === "week") d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}
// Label for a bucket start date.
export function bucketLabel(t, grain, long = false) {
  const d = new Date(String(t).slice(0, 10) + "T12:00:00Z");
  if (grain === "month") return long ? d.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" })
                                     : d.toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" });
  const s = d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  return grain === "week" && long ? "Week of " + s : s;
}
