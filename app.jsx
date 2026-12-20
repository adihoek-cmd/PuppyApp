/*
 * Puppy Log — readable source.
 * Build to app.js with:
 *   npx esbuild app.jsx --minify --format=iife --target=es2017 --outfile=app.js
 *
 * React, ReactDOM and firebase (compat) are loaded as globals from CDNs in
 * index.html, so this file has no imports. Firebase config lives in index.html
 * (window.PUPPY_CONFIG) and is never touched by rebuilding app.js.
 */
const { useState, useEffect, useRef, useMemo } = React;

// Bump APP_VERSION on every release. Shown in ⚙ Settings so you can confirm
// at a glance which build a phone is actually running (catches stale caches).
const APP_VERSION = "3.0.2";
const APP_BUILD = "20 Dec 2026";
// Inside the Puppy Log Android app the page gets a native bridge (GPS walks, notifications,
// files). In a normal browser it's undefined and everything works as a plain web app.
const NATIVE = (typeof window !== "undefined" && window.PuppyNative) ? window.PuppyNative : null;

// Top tabs. Each device picks which to show (Log always, 2–4 in total) in ⚙ Settings.
const ALL_TABS = [["log", "📋 Log"], ["charts", "📊 Charts"], ["map", "🗺️ Map"], ["sleep", "😴 Sleep"], ["trends", "💡 Trends"]];
const TABS_KEY = "puppy-tabs";
const DEFAULT_TABS = ["log", "charts", "map", "trends"];
function loadTabs() {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) || "null");
    if (Array.isArray(v)) {
      const ok = ALL_TABS.map(([id]) => id).filter((id) => id === "log" || v.includes(id)).slice(0, 4);
      if (ok.length >= 2) return ok;
    }
  } catch (err) { /* fall back to defaults */ }
  return DEFAULT_TABS;
}

// ---- poop-bag roll ----
// State lives in its own doc (meta/bags) so nothing is ever written to the
// events collection — the watch app and history stay completely untouched.
// The remaining count is DERIVED: rollSize minus outside poos since startedTs,
// plus a manual adjust offset. That means it self-corrects if a poo is edited
// or deleted, and it decrements automatically when the watch logs a poo.
const BAG_ROLL_SIZES = [15, 20];
const BAG_LOW = 2;   // pill turns red at or below this
const BAG_ALERT = 1; // big banner + notification at or below this

const cfg = window.PUPPY_CONFIG || {};
const NEEDS_SETUP = !cfg.firebase || /PASTE|YOUR_/.test(JSON.stringify(cfg.firebase || {}));

let db = null, auth = null, FieldDelete = null;
if (!NEEDS_SETUP) {
  firebase.initializeApp(cfg.firebase);
  auth = firebase.auth();
  db = firebase.firestore();
  FieldDelete = firebase.firestore.FieldValue.delete();
}

// ---- built-in event types (Meds is a custom one-off instead) ----
const TYPES = {
  pee:      { glyph: "💧", label: "No.1", full: "Wee",      main: true,  btn: "bg-yellow-400 text-yellow-950 active:bg-yellow-500",   tint: "bg-yellow-50 text-yellow-800", hex: "#facc15" },
  poop:     { glyph: "💩", label: "No.2", full: "Poo",      main: true,  btn: "bg-amber-700 text-amber-50 active:bg-amber-800",       tint: "bg-amber-50 text-amber-800",   hex: "#b45309" },
  walk:     { glyph: "🐾", label: "Walk", full: "Walk",     main: true,  btn: "bg-emerald-500 text-emerald-50 active:bg-emerald-600", tint: "bg-emerald-50 text-emerald-800", hex: "#10b981" },
  training: { glyph: "🦴", label: "Train", full: "Training", main: false, btn: "bg-violet-500 text-violet-50 active:bg-violet-600",    tint: "bg-violet-50 text-violet-700", hex: "#8b5cf6" },
  sleep:    { glyph: "😴", label: "Sleep", full: "Sleep",    main: false, btn: "bg-indigo-500 text-indigo-50 active:bg-indigo-600",    tint: "bg-indigo-50 text-indigo-700", hex: "#6366f1" },
};

// colour choices for custom events (literal classes so Tailwind CDN picks them up)
const SWATCHES = {
  sky:    { btn: "bg-sky-500 text-sky-50 active:bg-sky-600",          tint: "bg-sky-50 text-sky-700",       hex: "#0ea5e9" },
  rose:   { btn: "bg-rose-500 text-rose-50 active:bg-rose-600",       tint: "bg-rose-50 text-rose-700",     hex: "#f43f5e" },
  indigo: { btn: "bg-indigo-500 text-indigo-50 active:bg-indigo-600", tint: "bg-indigo-50 text-indigo-700", hex: "#6366f1" },
  teal:   { btn: "bg-teal-500 text-teal-50 active:bg-teal-600",       tint: "bg-teal-50 text-teal-700",     hex: "#14b8a6" },
  orange: { btn: "bg-orange-500 text-orange-50 active:bg-orange-600", tint: "bg-orange-50 text-orange-700", hex: "#f97316" },
  pink:   { btn: "bg-pink-500 text-pink-50 active:bg-pink-600",       tint: "bg-pink-50 text-pink-700",     hex: "#ec4899" },
};
const SWATCH_KEYS = Object.keys(SWATCHES);
const EMOJI_SUGGEST = ["💊", "🍖", "🛁", "🏥", "💉", "🦷", "🧼", "🦮", "🐕", "🍗", "😴", "🪮", "🤮", "🤒"];

const uid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now() + "-" + Math.random().toString(36).slice(2);

function resolveType(typeId, customTypes) {
  if (TYPES[typeId]) return TYPES[typeId];
  const c = (customTypes || []).find((x) => x.id === typeId);
  if (c) return { glyph: c.glyph, full: c.name, label: c.name, ...(SWATCHES[c.color] || SWATCHES.sky) };
  return { glyph: "•", full: "Other", label: "Other", ...SWATCHES.sky };
}
// One-off events (type "once") carry their own name/emoji/colour on the event.
function eventDisplay(e, customTypes) {
  if (e.type === "once") {
    return { glyph: e.glyph || "⭐", full: e.label || "Event", label: e.label || "Event", ...(SWATCHES[e.color] || SWATCHES.sky) };
  }
  return resolveType(e.type, customTypes);
}

// ---- time helpers ----
function ago(ts, now) {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60); if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60), rm = m % 60;
  if (h < 24) return rm ? h + "h " + rm + "m ago" : h + "h ago";
  const d = Math.floor(h / 24); return d === 1 ? "1 day ago" : d + " days ago";
}
const clockTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const dayKey = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate(); };
function dayLabel(ts, now) {
  if (dayKey(ts) === dayKey(now)) return "Today";
  if (dayKey(ts) === dayKey(now - 86400000)) return "Yesterday";
  return new Date(ts).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
}
function toLocalInput(ts) {
  const d = new Date(ts), p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
}
const fromLocalInput = (s) => new Date(s).getTime();

// walk distance (metres) like "820 m" / "1.24 km" — written by the watch companion
function fmtDist(m) {
  const v = Math.max(0, Math.round(Number(m) || 0));
  return v < 1000 ? v + " m" : (v / 1000).toFixed(2) + " km";
}

// Type a distance as a number + pick the unit: "1.2" km or "1346" m. Reports metres.
// (Comma accepted as decimal point — some Android keyboards give "1,2".)
const kmText = (m) => String(+(m / 1000).toFixed(3));
const parseDist = (t, u) => {
  const v = parseFloat(String(t).replace(",", "."));
  return isFinite(v) && v > 0 ? Math.round(u === "km" ? v * 1000 : v) : 0;
};
function DistanceInput({ meters, onChange, big }) {
  const m0 = Math.round(Number(meters) || 0);
  const [unit, setUnit] = useState(m0 && m0 < 1000 ? "m" : "km"); // empty → km
  const [text, setText] = useState(m0 ? (unit === "km" ? kmText(m0) : String(m0)) : "");
  // A preset / ± changed the value from outside: show it in the current unit.
  useEffect(() => {
    const m = Math.round(Number(meters) || 0);
    if (parseDist(text, unit) !== m) setText(m ? (unit === "km" ? kmText(m) : String(m)) : "");
  }, [meters]);
  const onText = (t) => { t = t.replace(/[^0-9.,]/g, ""); setText(t); onChange(parseDist(t, unit)); };
  const onUnit = (u) => { if (u === unit) return; setUnit(u); onChange(parseDist(text, u)); }; // same number, new unit
  return (
    <>
      <input type="text" inputMode="decimal" value={text} onChange={(e) => onText(e.target.value)} aria-label={unit === "km" ? "Kilometres" : "Metres"}
        className={"w-full min-w-0 flex-1 bg-transparent text-right outline-none " + (big ? "text-xl font-bold text-stone-800" : "text-sm font-semibold")} />
      <div className={"flex shrink-0 overflow-hidden rounded-lg bg-stone-100 p-0.5 " + (big ? "mx-1.5" : "")} role="group" aria-label="Unit">
        {["km", "m"].map((u) => (
          <button key={u} type="button" onClick={() => onUnit(u)}
            className={"rounded-md font-semibold " + (big ? "px-2.5 py-1.5 text-sm " : "px-1.5 py-1 text-[11px] ") + (unit === u ? "bg-emerald-500 text-white" : "text-stone-500")}>{u}</button>
        ))}
      </div>
    </>
  );
}

// duration like "1h 23m" / "45m" / "0m"
function fmtDur(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return "0m";
  const h = Math.floor(m / 60), rm = m % 60;
  return h ? (rm ? h + "h " + rm + "m" : h + "h") : rm + "m";
}
// split a [start,end] interval into per-calendar-day pieces: [{key, ms}]
function splitByDay(start, end) {
  const out = []; let s = start;
  while (s < end) {
    const d = new Date(s);
    const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const seg = Math.min(end, nextMidnight);
    out.push({ key: dayKey(s), ms: seg - s });
    s = seg;
  }
  return out;
}
// accumulate a [start,end] interval into per-hour-of-day buckets (ms)
function splitByHour(start, end, arr) {
  let s = start;
  while (s < end) {
    const d = new Date(s);
    const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    const seg = Math.min(end, nextHour);
    arr[d.getHours()] += seg - s;
    s = seg;
  }
}
// A sleep left running longer than this is almost certainly a forgotten timer.
const STUCK_HOURS = 12;
const STUCK_MS = STUCK_HOURS * 3600000;

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const GAP_BUCKETS = [
  { label: "<1h", min: 0, max: 1 },
  { label: "1–2h", min: 1, max: 2 },
  { label: "2–3h", min: 2, max: 3 },
  { label: "3–4h", min: 3, max: 4 },
  { label: "4h+", min: 4, max: Infinity },
];
// gaps (ms) between consecutive "breaks" of a type in the last 7 days, split into
// day (06:00–21:00) and night (21:00–06:00) by the midpoint of each gap.
// Two events closer than MERGE_MS count as the same break (e.g. two wees minutes
// apart is one trip), so those tiny gaps don't drag the typical interval down.
const MERGE_MS = 30 * 60000;
function splitGaps(events, type, now) {
  const start7 = (() => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 6); return d.getTime(); })();
  const raw = events.filter((e) => e.type === type && e.ts >= start7).map((e) => e.ts).sort((a, b) => a - b);
  // collapse clusters: keep only the first event of each ≤30-min run
  const ts = [];
  raw.forEach((t) => { if (!ts.length || t - ts[ts.length - 1] > MERGE_MS) ts.push(t); });
  const day = [], night = [];
  for (let i = 1; i < ts.length; i++) {
    const gap = ts[i] - ts[i - 1];
    const hr = new Date(ts[i - 1] + gap / 2).getHours();
    (hr >= 6 && hr < 21 ? day : night).push(gap);
  }
  return { day, night, all: day.concat(night) };
}

// ---- trend detection ----
function fmtHour(h) {
  h = ((h % 24) + 24) % 24;
  const hh = h % 12 || 12;
  return hh + " " + (h < 12 ? "AM" : "PM");
}
function fmtHourRange(a, b) {
  const a12 = a % 12 || 12, b12 = b % 24 % 12 || 12;
  const ap = a < 12 ? "AM" : "PM", bp = b % 24 < 12 ? "AM" : "PM";
  return ap === bp ? `${a12}–${b12} ${bp}` : `${a12} ${ap}–${b12} ${bp}`;
}
// for each 2-hour window [h,h+2), how many distinct days + total events fall in it
function hourWindows(evs) {
  const w = Array.from({ length: 24 }, () => ({ days: new Set(), count: 0 }));
  evs.forEach((e) => {
    const hr = new Date(e.ts).getHours(), dk = dayKey(e.ts);
    [hr - 1, hr].forEach((h) => { if (h >= 0 && h < 24) { w[h].days.add(dk); w[h].count++; } });
  });
  return w;
}
// greedily pick up to 2 non-overlapping windows that pass the ok() test, strongest first
function pickWindows(w, ok) {
  const used = new Set(), out = [];
  while (out.length < 2) {
    let best = -1, bestScore = -1;
    for (let h = 0; h < 23; h++) {
      if (used.has(h) || used.has(h + 1)) continue;
      if (ok(w[h]) && w[h].days.size > bestScore) { bestScore = w[h].days.size; best = h; }
    }
    if (best < 0) break;
    out.push({ h: best, days: w[best].days.size });
    used.add(best); used.add(best + 1);
  }
  return out;
}
const fmtClockMin = (min) => { min = ((min % 1440) + 1440) % 1440; const h = Math.floor(min / 60), m = min % 60; return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "AM" : "PM"); };
// median clock-minute of events whose hour falls in window [h,h+2)
function windowMedianMinute(evs, h) {
  const mins = evs.filter((e) => { const hr = new Date(e.ts).getHours(); return hr === h || hr === h + 1; }).map((e) => { const d = new Date(e.ts); return d.getHours() * 60 + d.getMinutes(); });
  return mins.length ? Math.round(median(mins)) : h * 60 + 30;
}
const escapeICS = (s) => String(s).replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
const icsStampUTC = (d) => { const p = (n) => String(n).padStart(2, "0"); return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + "T" + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + "Z"; };
// a daily-recurring calendar event at hour:minute (device-local), alarm at start
function makeReminderICS({ title, note, hour, minute }) {
  const p = (n) => String(n).padStart(2, "0"), s = new Date();
  const dt = s.getFullYear() + p(s.getMonth() + 1) + p(s.getDate()) + "T" + p(hour) + p(minute) + "00";
  const id = "puppylog-" + Math.random().toString(36).slice(2) + "@puppylog";
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PuppyLog//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT", "UID:" + id, "DTSTAMP:" + icsStampUTC(new Date()), "DTSTART:" + dt, "DURATION:PT10M", "RRULE:FREQ=DAILY", "SUMMARY:" + escapeICS(title), "DESCRIPTION:" + escapeICS(note || "From Puppy Log"), "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + escapeICS(title), "TRIGGER:PT0M", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}
function downloadICS(filename, text) {
  if (NATIVE) { NATIVE.saveFile(filename, "text/calendar", text, true); return; }
  try {
    const blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (e) { console.error(e); }
}
// download an object as a pretty-printed JSON file (used for data backup)
function downloadJSON(filename, obj) {
  if (NATIVE) { NATIVE.saveFile(filename, "application/json", JSON.stringify(obj, null, 2), false); return; }
  try {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (e) { console.error(e); }
}

// ============================ MAPS ============================
// Walk routes recorded by the Android app live in families/{code}/routes/{walkEventId}
// as an encoded polyline (pts). Leaflet is loaded only when a map is shown.
function decodePolyline(str) {
  const out = []; let i = 0, lat = 0, lng = 0;
  while (str && i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (which === 0) lat += d; else lng += d;
    }
    out.push([lat / 1e5, lng / 1e5]);
  }
  return out;
}
// Base maps (free, no keys). heat = route colour that stands out on that background.
const BASEMAPS = {
  standard: { label: "🗺️ Standard", url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", max: 19,
    attr: "© OpenStreetMap", heat: "#dc2626" },
  // CARTO's Light/Voyager/Dark now need an API key (else "API KEY REQUIRED" watermark),
  // so these use Esri's key-free basemaps.
  light: { label: "🤍 Light", url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", max: 16,
    attr: "Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap", heat: "#dc2626" },
  streets: { label: "🧭 Streets", url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", max: 19,
    attr: "Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap", heat: "#dc2626" },
  dark: { label: "🌙 Dark", url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", max: 16,
    attr: "Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap", heat: "#fb923c" },
  satellite: { label: "🛰️ Satellite", url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", max: 19,
    attr: "Tiles © Esri", heat: "#facc15" },
  topo: { label: "⛰️ Terrain", url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", max: 17,
    attr: "© OpenStreetMap © OpenTopoMap", heat: "#dc2626" },
};
const BASEMAP_KEY = "puppy-basemap";
function loadBasemap() {
  try { const v = localStorage.getItem(BASEMAP_KEY); if (v && BASEMAPS[v]) return v; } catch (err) { /* default */ }
  return "standard";
}

// Where the dog was at time `ts`: from the per-point times when the route has them
// (tt = seconds from the route's start), else assuming a steady pace over the walk.
function routePosAt(route, ts) {
  const pts = route.pts;
  if (!pts || !pts.length) return null;
  if (pts.length === 1) return pts[0];
  const lerp = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const sec = (ts - route.ts) / 1000;
  if (route.tt && route.tt.length === pts.length) {
    if (sec <= route.tt[0]) return pts[0];
    for (let i = 1; i < pts.length; i++) {
      if (route.tt[i] >= sec) {
        const span = route.tt[i] - route.tt[i - 1];
        return lerp(pts[i - 1], pts[i], span > 0 ? (sec - route.tt[i - 1]) / span : 0);
      }
    }
    return pts[pts.length - 1];
  }
  const d = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos(a[0] * Math.PI / 180));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + d(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1];
  const dur = (route.durationMin || 0) * 60;
  const f = dur > 0 ? Math.min(1, Math.max(0, sec / dur)) : 0;
  const goal = f * total;
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] >= goal) return lerp(pts[i - 1], pts[i], cum[i] > cum[i - 1] ? (goal - cum[i - 1]) / (cum[i] - cum[i - 1]) : 0);
  }
  return pts[pts.length - 1];
}
function encodePolyline(pts) {
  let out = "", pLat = 0, pLng = 0;
  const enc = (v) => { v = v < 0 ? ~(v << 1) : (v << 1); while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const [la, ln] of pts) { const A = Math.round(la * 1e5), G = Math.round(ln * 1e5); enc(A - pLat); enc(G - pLng); pLat = A; pLng = G; }
  return out;
}
function metersBetween(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function polylineMeters(pts) { let m = 0; for (let i = 1; i < pts.length; i++) m += metersBetween(pts[i - 1], pts[i]); return m; }
// Walking path between two points along streets and footpaths (OpenStreetMap, FOSSGIS routing).
// Falls back to a straight line when the service can't be reached.
async function walkPath(a, b) {
  try {
    const url = "https://routing.openstreetmap.de/routed-foot/route/v1/foot/" + a[1] + "," + a[0] + ";" + b[1] + "," + b[0] + "?overview=full&geometries=geojson";
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(url, { signal: ctl.signal }); clearTimeout(t);
    const j = await r.json();
    const c = j.routes && j.routes[0] && j.routes[0].geometry && j.routes[0].geometry.coordinates;
    if (c && c.length > 1) return { pts: c.map(([lng, lat]) => [lat, lng]), snapped: true };
  } catch (err) { /* offline or service busy */ }
  return { pts: [a, b], snapped: false };
}

const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
// Same day as `baseMs`, at the clock time "HH:MM".
const atClock = (baseMs, hm) => {
  const [h, m] = String(hm).split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return baseMs;
  const d = new Date(baseMs); d.setHours(h, m, 0, 0); return d.getTime();
};
// Android back closes the topmost popup first (see __puppyBack).
function usePopupBack(onClose) {
  useEffect(() => {
    window.__puppyPopup = onClose;
    return () => { if (window.__puppyPopup === onClose) window.__puppyPopup = null; };
  });
}

let leafletPromise = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.dataset.optional = "1";
    css.href = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.dataset.optional = "1";
    js.src = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletPromise = null; reject(new Error("map library didn't load")); };
    document.head.appendChild(js);
  });
  return leafletPromise;
}
// heat = many faint red lines that build up where you walk most; otherwise one green route.
function RouteMap({ lines, height, interactive, heat, flush, base, pins, fitPad, zoomButtons = true }) {
  const box = useRef(null), map = useRef(null), layer = useRef(null), tiles = useRef(null);
  const bm = BASEMAPS[base] || BASEMAPS[loadBasemap()];
  const [ready, setReady] = useState(false); // true once this component's own map exists
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let dead = false;
    loadLeaflet().then((L) => {
      if (dead || !box.current) return;
      const m = L.map(box.current, { zoomControl: !!interactive && zoomButtons, dragging: !!interactive, touchZoom: !!interactive,
        doubleClickZoom: !!interactive, scrollWheelZoom: false, boxZoom: false, keyboard: false });
      map.current = m; layer.current = L.layerGroup().addTo(m); setReady(true);
    }).catch(() => !dead && setFailed(true));
    return () => { dead = true; if (map.current) { map.current.remove(); map.current = null; } };
  }, []);
  // Base map tiles — swapped in place when the style changes.
  useEffect(() => {
    const L = window.L, m = map.current;
    if (!ready || !L || !m) return;
    if (tiles.current) m.removeLayer(tiles.current);
    tiles.current = L.tileLayer(bm.url, { maxZoom: bm.max, attribution: bm.attr, subdomains: "abc" }).addTo(m);
    tiles.current.bringToBack();
    m.setMaxZoom(bm.max);
  }, [ready, bm]);
  useEffect(() => {
    const L = window.L, m = map.current;
    if (!ready || !L || !m) return;
    layer.current.clearLayers();
    const all = [];
    lines.forEach((pts) => {
      if (!pts || pts.length < 2) return;
      L.polyline(pts, heat ? { color: bm.heat, weight: 4, opacity: 0.3, lineCap: "round", lineJoin: "round" }
        : { color: "#059669", weight: 5, opacity: 0.9, lineCap: "round", lineJoin: "round" }).addTo(layer.current);
      all.push(...pts);
    });
    if (!heat && lines[0] && lines[0].length > 1) {
      const p = lines[0];
      L.circleMarker(p[0], { radius: 6, color: "#fff", weight: 2, fillColor: "#059669", fillOpacity: 1 }).addTo(layer.current);
      L.circleMarker(p[p.length - 1], { radius: 6, color: "#fff", weight: 2, fillColor: "#b91c1c", fillOpacity: 1 }).addTo(layer.current);
    }
    // Entry pins (walk sheet): emoji in a white bubble, pointing at the spot.
    (pins || []).forEach((pn) => {
      const glyph = String(pn.glyph || "•").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      const icon = L.divIcon({ className: "", iconSize: [32, 40], iconAnchor: [16, 38],
        html: '<div style="display:flex;flex-direction:column;align-items:center"><div style="width:30px;height:30px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;font-size:16px">' + glyph + '</div><div style="width:2px;height:8px;background:#44403c"></div></div>' });
      L.marker(pn.pos, { icon, keyboard: false }).on("click", () => pn.onTap && pn.onTap()).addTo(layer.current);
    });
    // fitPad = [top, bottom] px kept clear for overlays (title, stats); pins need ~40 px headroom.
    const fit = fitPad ? { paddingTopLeft: [24, fitPad[0]], paddingBottomRight: [24, fitPad[1]] } : { padding: [18, 18] };
    if (all.length) m.fitBounds(L.latLngBounds(all), { ...fit, maxZoom: Math.min(17, bm.max) });
    else m.setView([31.77, 35.21], 12);
    setTimeout(() => m.invalidateSize(), 60);
  }, [ready, lines, heat, bm, pins]);
  return (
    <div className={"relative isolate w-full overflow-hidden bg-stone-100" + (flush ? "" : " rounded-2xl")} style={{ height }}>
      <div ref={box} className="absolute inset-0" />
      {failed ? <div className="absolute inset-0 flex items-center justify-center text-xs text-stone-400">Map couldn't load — check the connection</div> : null}
    </div>
  );
}

// ============================ ROOT ============================
function App() {
  if (NEEDS_SETUP) return <SetupScreen />;

  const [authed, setAuthed] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [family, setFamily] = useState(() => localStorage.getItem("puppy-family") || "");

  useEffect(() => {
    auth.signInAnonymously().catch((e) => setAuthError(e.message));
    return auth.onAuthStateChanged((u) => setAuthed(!!u));
  }, []);

  if (authError) return <Splash text={"Couldn't connect: " + authError} />;
  if (!authed) return <Splash text="Connecting…" />;
  if (!family) return <FamilyGate onJoin={(c) => { localStorage.setItem("puppy-family", c); setFamily(c); }} />;

  return <Tracker family={family} onLeave={() => { localStorage.removeItem("puppy-family"); setFamily(""); }} />;
}

function Splash({ text }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-orange-50 px-6 text-center text-amber-700">
      <div><div className="text-4xl mb-2 animate-pulse">🐶</div><div className="text-sm font-medium">{text}</div></div>
    </div>
  );
}

function SetupScreen() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-amber-50 to-emerald-50 px-6">
      <div className="max-w-sm rounded-3xl bg-white p-6 shadow-lg">
        <div className="text-4xl mb-3">🐶</div>
        <h1 className="text-xl font-extrabold text-stone-800">Almost there</h1>
        <p className="mt-2 text-sm text-stone-600">Paste your Firebase config into the top of <code className="rounded bg-stone-100 px-1">index.html</code>, then reload. The README has the full step-by-step.</p>
      </div>
    </div>
  );
}

function FamilyGate({ onJoin }) {
  const [code, setCode] = useState("");
  const norm = code.trim().toLowerCase().replace(/\s+/g, "-");
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-amber-50 to-emerald-50 px-6">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-lg">
        <div className="text-4xl mb-3">🐶</div>
        <h1 className="text-xl font-extrabold text-stone-800">Your family code</h1>
        <p className="mt-2 text-sm text-stone-600">Pick a secret code and have everyone in the family enter the <b>same one</b> — it's your shared, private log.</p>
        <input value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && norm && onJoin(norm)}
          placeholder="e.g. rex-house-2026" autoFocus
          className="mt-4 w-full rounded-xl border border-stone-200 bg-white px-3 py-3 text-base outline-none focus:border-amber-400" />
        <button onClick={() => norm && onJoin(norm)} disabled={!norm}
          className="mt-3 w-full rounded-xl bg-amber-600 py-3 text-sm font-bold text-white active:bg-amber-700 disabled:opacity-40">
          Start logging
        </button>
        <p className="mt-3 text-xs text-stone-400">Saved on this device so you won't retype it.</p>
      </div>
    </div>
  );
}

// ============================ TRACKER ============================
// History loads in pages: the last week live on open, then a week more each time
// you scroll to the bottom of the log. Older weeks stay live once loaded.
const HISTORY_PAGE_DAYS = 7;
const TRENDS_DAYS = 14; // Trends / Charts look back this far
const dayStartAgo = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - n); return d.getTime(); };
const dayStartOf = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };

function Tracker({ family, onLeave }) {
  const [windowEvents, setWindowEvents] = useState([]);
  const [ongoingEvents, setOngoingEvents] = useState([]);
  const [historySince, setHistorySince] = useState(() => dayStartAgo(HISTORY_PAGE_DAYS - 1));
  const [firstEventTs, setFirstEventTs] = useState(undefined); // undefined = unknown, null = no events
  const [loadedSince, setLoadedSince] = useState(null);
  const historyEndRef = useRef(null);
  const [config, setConfig] = useState({ puppyName: "our puppy", customTypes: [] });
  const [who, setWho] = useState(() => localStorage.getItem("puppy-who") || "");
  const [tab, setTab] = useState("log");
  const [tabs, setTabsState] = useState(loadTabs);
  const setTabs = (list) => {
    setTabsState(list);
    try { localStorage.setItem(TABS_KEY, JSON.stringify(list)); } catch (err) { /* private mode */ }
    if (!list.includes(tab)) setTab("log");
  };
  const [now, setNow] = useState(Date.now());
  const [editTarget, setEditTarget] = useState(null);
  const [editingPuppy, setEditingPuppy] = useState(false);
  const [editingWho, setEditingWho] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [oneOff, setOneOff] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [bags, setBags] = useState(null);
  const [showBags, setShowBags] = useState(false);
  const [bagAlertHidden, setBagAlertHidden] = useState(false);
  const bagNotified = useRef(null);
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const linkActionDone = useRef(false);

  const famRef = db.collection("families").doc(family);

  // Android back button inside the app: close what's open first, then go back to the log tab.
  // Returns true when it handled the press; false lets the app leave.
  useEffect(() => {
    window.__puppyBack = () => {
      if (window.__puppyPopup) { window.__puppyPopup(); return true; }
      if (editTarget) { setEditTarget(null); return true; }
      if (oneOff) { setOneOff(null); return true; }
      if (showBags) { setShowBags(false); return true; }
      if (showSettings) { setShowSettings(false); return true; }
      if (editingPuppy) { setEditingPuppy(false); return true; }
      if (editingWho) { setEditingWho(false); return true; }
      if (tab !== "log") { setTab("log"); return true; }
      return false;
    };
  });

  // How far back the live query reaches: the history page, plus anything a
  // feature needs (the running bag roll, the Trends/Charts look-back).
  const bagsSince = bags && bags.startedTs ? dayStartOf(bags.startedTs) : Infinity;
  const statsSince = tab === "trends" || tab === "charts" ? dayStartAgo(TRENDS_DAYS - 1) : Infinity;
  const querySince = Math.min(historySince, bagsSince, statsSince);

  useEffect(() => {
    let alive = true;
    const unsub = famRef.collection("events").where("ts", ">=", querySince).orderBy("ts", "desc").onSnapshot((snap) => {
      if (!alive) return;
      setWindowEvents(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setLoadedSince(querySince);
      setEventsLoaded(true);
    });
    return () => { alive = false; unsub(); };
  }, [family, querySince]);

  // A sleep left running from before the loaded window still has to show up and be stoppable.
  useEffect(() => famRef.collection("events").where("ongoing", "==", true).onSnapshot(
    (snap) => setOngoingEvents(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => setOngoingEvents([])
  ), [family]);

  // Oldest entry ever — tells the log when there's nothing more to load.
  useEffect(() => {
    famRef.collection("events").orderBy("ts", "asc").limit(1).get()
      .then((snap) => setFirstEventTs(snap.empty ? null : snap.docs[0].data().ts))
      .catch(() => setFirstEventTs(undefined));
  }, [family]);

  const events = useMemo(() => {
    const seen = new Set(windowEvents.map((e) => e.id));
    const extra = ongoingEvents.filter((e) => !seen.has(e.id));
    return extra.length ? [...windowEvents, ...extra].sort((a, b) => b.ts - a.ts) : windowEvents;
  }, [windowEvents, ongoingEvents]);

  const loadingOlder = loadedSince !== querySince;
  const historyComplete = firstEventTs === null || (typeof firstEventTs === "number" && loadedSince !== null && loadedSince <= firstEventTs);
  const loadOlder = () => {
    if (loadingOlder || historyComplete) return;
    setHistorySince((s) => dayStartOf(Math.min(s, querySince) - (HISTORY_PAGE_DAYS - 1) * 86400000 - 1));
  };

  // Scrolling to the bottom of the log pulls in the next older week.
  useEffect(() => {
    const el = historyEndRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) loadOlder(); }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  });

  useEffect(() => {
    const unsubCfg = famRef.collection("meta").doc("config").onSnapshot((d) => {
      const data = d.exists ? d.data() : {};
      setConfig({ puppyName: data.puppyName || "our puppy", customTypes: data.customTypes || [] });
    });
    const unsubBags = famRef.collection("meta").doc("bags").onSnapshot((d) => {
      setBags(d.exists ? d.data() : null);
    });
    return () => { unsubCfg(); unsubBags(); };
  }, [family]);

  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(id); }, []);

  const { puppyName, customTypes } = config;
  const rt = (typeId) => resolveType(typeId, customTypes);

  // ---- ongoing sleep + auto-wake ----
  const ongoingSleep = events.find((e) => e.type === "sleep" && e.ongoing && !e.end);
  const ongoingMs = ongoingSleep ? now - ongoingSleep.ts : 0;
  const sleepStuck = !!ongoingSleep && ongoingMs > STUCK_MS;
  // Any new action means he's awake: close an active (non-stuck) sleep at that time.
  const endSleepIfActive = (ts) => {
    if (ongoingSleep && !sleepStuck && ts > ongoingSleep.ts) {
      famRef.collection("events").doc(ongoingSleep.id).update({ end: ts, ongoing: FieldDelete });
    }
  };

  // ---- writes ----
  const addEvent = (type) => {
    const data = { type, ts: Date.now(), by: who || "Someone" };
    const ref = famRef.collection("events").doc();
    ref.set(data);
    endSleepIfActive(data.ts);
    if (type === "walk" && NATIVE) NATIVE.startWalk(ref.id, family, data.by, String(data.ts));
  };

  // ---- link actions: ?action=start-walk does exactly what tapping Walk does ----
  // Waits for the first events snapshot so an ongoing sleep gets closed as usual,
  // then strips the parameter so a reload or back-navigation can't log it twice.
  useEffect(() => {
    if (!eventsLoaded || linkActionDone.current) return;
    linkActionDone.current = true;
    let action = null;
    try { action = new URLSearchParams(window.location.search).get("action"); } catch (err) { return; }
    if (!action) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("action");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch (err) { /* old browser — param stays, still runs once per page load */ }
    if (action === "start-walk") addEvent("walk");
  }, [eventsLoaded]);

  const saveEvent = ({ id, type, ts, end, durationMin, distanceM, place }) => {
    if (type === "sleep") {
      if (id) {
        const data = { type, ts };
        if (end) { data.end = end; data.ongoing = FieldDelete; } else { data.ongoing = true; data.end = FieldDelete; }
        famRef.collection("events").doc(id).update(data);
      } else {
        const data = { type, ts, by: who || "Someone" };
        if (end) data.end = end; else data.ongoing = true;
        famRef.collection("events").add(data);
      }
      return;
    }
    const isPotty = type === "pee" || type === "poop";
    const accident = isPotty && place && place !== "outside";
    if (id) {
      const data = { type, ts };
      data.durationMin = type === "walk" && durationMin ? durationMin : FieldDelete;
      data.distanceM = type === "walk" && distanceM ? distanceM : FieldDelete;
      data.indoor = accident ? true : FieldDelete;
      data.place = accident && place === "cave" ? "cave" : FieldDelete;
      famRef.collection("events").doc(id).update(data);
    } else {
      const data = { type, ts, by: who || "Someone" };
      if (type === "walk" && durationMin) data.durationMin = durationMin;
      if (type === "walk" && distanceM) data.distanceM = distanceM;
      if (accident) { data.indoor = true; if (place === "cave") data.place = "cave"; }
      famRef.collection("events").add(data);
      endSleepIfActive(ts);
    }
  };
  const saveOneOff = ({ id, ts, label, glyph, color }) => {
    if (id) {
      famRef.collection("events").doc(id).update({ ts, label, glyph, color: color || "sky" });
    } else {
      famRef.collection("events").add({ type: "once", ts, by: who || "Someone", label, glyph, color: color || "sky" });
      endSleepIfActive(ts);
    }
  };
  const removeEvent = (id) => famRef.collection("events").doc(id).delete();

  const startSleep = () => { if (!ongoingSleep) famRef.collection("events").add({ type: "sleep", ts: Date.now(), by: who || "Someone", ongoing: true }); };
  const stopSleep = () => { if (ongoingSleep) famRef.collection("events").doc(ongoingSleep.id).update({ end: Date.now(), ongoing: FieldDelete }); };

  // The most recent walk that still has no length set — "open" and endable.
  // Capped at 3h so an old, never-timed walk doesn't offer a silly duration.
  const WALK_OPEN_MAX_MS = 3 * 3600000;
  const openWalk = events.find((e) => e.type === "walk" && !e.durationMin && e.ts <= now && now - e.ts < WALK_OPEN_MAX_MS);
  const endWalk = () => {
    if (!openWalk) return;
    // Being GPS-recorded on this phone: let the app end it (exact time + route distance).
    if (NATIVE && NATIVE.recordingEvent() === openWalk.id) { NATIVE.stopWalk(); return; }
    const mins = Math.max(1, Math.round((Date.now() - openWalk.ts) / 60000));
    famRef.collection("events").doc(openWalk.id).update({ durationMin: mins });
  };

  // ---- poop bags ----
  const bagsRef = famRef.collection("meta").doc("bags");
  const bagSize = (bags && bags.rollSize) || BAG_ROLL_SIZES[0];
  // A roll is only "running" once someone has actually started one.
  const bagStarted = !!(bags && bags.startedTs && bags.rollSize);
  const bagUsed = bagStarted
    ? events.filter((e) => e.type === "poop" && !e.indoor && e.ts >= bags.startedTs).length
    : 0;
  // adjust is a manual offset on remaining: -1 = used an extra bag, +1 = put one back.
  const bagLeft = bagStarted
    ? Math.max(0, bags.rollSize - bagUsed + ((bags && bags.adjust) || 0))
    : null;

  const askNotifyPermission = () => {
    try {
      if (NATIVE) { NATIVE.askNotifications(); return; }
      if (typeof Notification !== "undefined" && Notification.permission === "default") Notification.requestPermission();
    } catch (err) { /* unsupported browser — banner still works */ }
  };
  const startRoll = (size) => {
    askNotifyPermission();
    bagsRef.set({ rollSize: size, startedTs: Date.now(), adjust: 0, by: who || "Someone" });
    setBagAlertHidden(false);
  };
  const adjustBags = (delta) => {
    if (!bagStarted) return;
    bagsRef.set({ adjust: ((bags && bags.adjust) || 0) + delta }, { merge: true });
  };
  const setRollSize = (size) => bagsRef.set({ rollSize: size }, { merge: true });

  // Fire a system notification once when we drop to the last bag, and again at zero.
  useEffect(() => {
    if (bagLeft === null || bagLeft > BAG_ALERT) { bagNotified.current = null; return; }
    if (bagNotified.current === bagLeft) return;
    bagNotified.current = bagLeft;
    const title = bagLeft === 0 ? "🛍️ Poop bags: none left" : "🛍️ Poop bags: last one";
    const body = bagLeft === 0 ? "The roll is empty — grab a new one." : "One bag left on the roll.";
    const opts = { body, tag: "puppy-bags", renotify: true };
    if (NATIVE) { try { NATIVE.notify(title, body); } catch (err) { /* banner is the fallback */ } return; }
    try {
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      // Android Chrome forbids `new Notification()`; use the service worker when there is one.
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
        navigator.serviceWorker.getRegistration().then((reg) => {
          if (reg && reg.showNotification) reg.showNotification(title, opts);
          else new Notification(title, opts);
        }).catch(() => {});
      } else {
        new Notification(title, opts);
      }
    } catch (err) { /* banner is the fallback */ }
  }, [bagLeft]);

  const setPuppyName = (n) => famRef.collection("meta").doc("config").set({ puppyName: n }, { merge: true });
  const removeCustomType = (id) => famRef.collection("meta").doc("config").set({ customTypes: config.customTypes.filter((c) => c.id !== id) }, { merge: true });

  const savePuppyName = () => { const n = draftName.trim() || "our puppy"; setPuppyName(n); setEditingPuppy(false); };
  const saveWho = (name) => { const n = name.trim(); if (!n) return; setWho(n); setEditingWho(false); localStorage.setItem("puppy-who", n); };

  // Full local backup of everything currently synced for this family.
  // The log only holds recent weeks, so the backup fetches the full history first.
  const exportData = () => {
    const save = (all) => downloadJSON(
      "puppy-log-backup-" + new Date().toISOString().slice(0, 10) + ".json",
      { app: "Puppy Log", exportedAt: new Date().toISOString(), family, puppyName, customTypes, bags, events: all }
    );
    famRef.collection("events").orderBy("ts", "desc").get()
      .then((snap) => save(snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch(() => save(events));
  };

  // ---- derived ----
  const lastOf = (type) => events.find((e) => e.type === type);

  const todayK = dayKey(now);
  const sleepMsByDay = {};
  events.forEach((e) => {
    if (e.type !== "sleep") return;
    const ongoing = e.ongoing && !e.end;
    if (ongoing && now - e.ts > STUCK_MS) return; // forgotten timer — don't count until fixed
    const end = e.end || (ongoing ? now : null);
    if (end && end > e.ts) splitByDay(e.ts, end).forEach((s) => { sleepMsByDay[s.key] = (sleepMsByDay[s.key] || 0) + s.ms; });
  });
  const todaySleepMs = sleepMsByDay[todayK] || 0;

  const grouped = [];
  let cur = null;
  events.forEach((e) => {
    const lbl = dayLabel(e.ts, now);
    if (!cur || cur.label !== lbl) { cur = { label: lbl, key: dayKey(e.ts), items: [] }; grouped.push(cur); }
    cur.items.push(e);
  });

  // Nest activities that happened during a walk. Walks with a length use that
  // span; walks without one get a 10-minute grace window from their start.
  // Indoor accidents never nest — by definition they didn't happen on the walk.
  const WALK_GRACE_MS = 10 * 60000;
  const walks = events.filter((e) => e.type === "walk");
  const walkEnd = (w) => w.ts + (w.durationMin ? w.durationMin * 60000 : WALK_GRACE_MS);
  const childOf = {}; // eventId -> walk id
  events.forEach((e) => {
    if (e.type === "walk" || e.type === "sleep" || e.indoor) return;
    let best = null;
    walks.forEach((w) => {
      if (e.id === w.id) return;
      if (e.ts >= w.ts && e.ts <= walkEnd(w) && (!best || w.ts > best.ts)) best = w;
    });
    if (best) childOf[e.id] = best.id;
  });
  const childrenOf = {}; // walk id -> [child events, chronological]
  events.forEach((e) => { if (childOf[e.id]) (childrenOf[childOf[e.id]] = childrenOf[childOf[e.id]] || []).push(e); });
  Object.values(childrenOf).forEach((arr) => arr.sort((a, b) => a.ts - b.ts));
  const placeBadge = (e) => e.indoor ? (e.place === "cave"
    ? <span className="ml-1.5 rounded bg-orange-50 px-1.5 py-0.5 text-[11px] font-semibold text-orange-700">🛖 dog cave</span>
    : <span className="ml-1.5 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-600">🏠 indoors</span>) : null;

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    const k = dayKey(d.getTime());
    const de = events.filter((e) => dayKey(e.ts) === k);
    days.push({
      label: d.toLocaleDateString([], { weekday: "short" }),
      pee: de.filter((e) => e.type === "pee").length,
      poop: de.filter((e) => e.type === "poop").length,
      walk: de.filter((e) => e.type === "walk").length,
      training: de.filter((e) => e.type === "training").length,
      walkMin: de.filter((e) => e.type === "walk").reduce((s, e) => s + (e.durationMin || 0), 0),
      indoor: de.filter((e) => e.indoor).length,
    });
  }
  const sum = (k) => days.reduce((s, d) => s + d[k], 0);
  const stats = { pee: (sum("pee") / 7).toFixed(1), poop: (sum("poop") / 7).toFixed(1), walk: sum("walk"), walkMin: sum("walkMin"), training: sum("training"), indoor: sum("indoor") };

  const byHour = Array.from({ length: 24 }, () => ({ pee: 0, poop: 0, indoor: 0 }));
  const byHourSince = dayStartAgo(TRENDS_DAYS - 1);
  events.forEach((e) => {
    if ((e.type === "pee" || e.type === "poop") && e.ts >= byHourSince) {
      const h = new Date(e.ts).getHours();
      if (e.indoor) byHour[h].indoor++; else byHour[h][e.type]++;
    }
  });

  const weeG = splitGaps(events, "pee", now);
  const pooG = splitGaps(events, "poop", now);
  const inBucket = (g, b) => { const h = g / 3600000; return h >= b.min && h < b.max; };
  const med = (a) => (a.length ? median(a) : null);
  const intervals = {
    wee: { day: med(weeG.day), night: med(weeG.night) },
    poo: { day: med(pooG.day), night: med(pooG.night) },
    buckets: GAP_BUCKETS.map((b) => ({ label: b.label, wee: weeG.all.filter((g) => inBucket(g, b)).length, poo: pooG.all.filter((g) => inBucket(g, b)).length })),
  };

  const secondary = ["training", ...customTypes.map((c) => c.id)];

  return (
    <div className="min-h-screen bg-gradient-to-b from-amber-50 via-orange-50 to-emerald-50 text-stone-800">
      <div className="mx-auto max-w-md px-4 py-5" style={{ paddingTop: "max(1.25rem, env(safe-area-inset-top))" }}>

        {/* Header */}
        <header className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-amber-700">
              <span className="text-xs">🐾</span>
              <span className="text-xs font-semibold uppercase tracking-wider">Puppy log</span>
            </div>
            {editingPuppy ? (
              <div className="flex items-center gap-1.5 mt-1">
                <input autoFocus value={draftName} onChange={(e) => setDraftName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && savePuppyName()}
                  placeholder="Puppy's name" className="w-40 rounded-lg border border-amber-300 bg-white px-2 py-1 text-lg font-bold outline-none focus:border-amber-500" />
                <button onClick={savePuppyName} className="rounded-lg bg-amber-600 px-2 py-1 text-sm font-bold text-white active:bg-amber-700">OK</button>
              </div>
            ) : (
              <button onClick={() => { setDraftName(puppyName === "our puppy" ? "" : puppyName); setEditingPuppy(true); }} className="group flex items-center gap-1.5 mt-0.5">
                <h1 className="text-2xl font-extrabold leading-tight truncate">{puppyName}</h1>
                <span className="text-xs text-stone-400 group-active:text-stone-600">✏️</span>
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button onClick={() => setShowBags(true)} aria-label="Poop bags"
              className={"flex items-center gap-1 rounded-full px-2.5 py-2 text-sm font-bold shadow-sm " + (
                bagLeft === null ? "bg-white/70 text-stone-400 active:bg-white"
                  : bagLeft <= BAG_LOW ? "bg-red-500 text-white active:bg-red-600"
                    : "bg-emerald-500 text-white active:bg-emerald-600")}>
              <span>🛍️</span>
              {bagLeft === null ? <span className="text-xs font-semibold">Start roll</span>
                : <span className="tabular-nums">{bagLeft}</span>}
            </button>
            <button onClick={() => setShowSettings(true)} className="rounded-full bg-white/70 px-3 py-2 text-stone-500 shadow-sm active:bg-white" aria-label="Settings">⚙️</button>
          </div>
        </header>

        {/* Who */}
        <div className="mb-4 flex items-center gap-2 text-sm">
          <span className="text-stone-400">👤</span>
          {who && !editingWho ? (
            <span className="text-stone-600">Logging as <button onClick={() => setEditingWho(true)} className="font-semibold text-amber-700 underline decoration-dotted underline-offset-2">{who}</button></span>
          ) : (<WhoPicker onPick={saveWho} initial={who} />)}
          <span className="ml-auto flex items-center gap-1 text-xs text-emerald-600"><span className="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>Live</span>
        </div>

        {/* Tabs */}
        <div className="mb-4 grid gap-1 rounded-2xl bg-white/60 p-1 shadow-sm" style={{ gridTemplateColumns: "repeat(" + tabs.length + ", minmax(0, 1fr))" }}>
          {ALL_TABS.filter(([id]) => tabs.includes(id)).map(([id, lbl]) => (
            <button key={id} onClick={() => setTab(id)} className={"rounded-xl px-1 py-2 text-xs font-semibold transition-colors " + (tab === id ? "bg-white text-amber-700 shadow-sm" : "text-stone-500")}>{lbl}</button>
          ))}
        </div>

        {/* Last-bag alert */}
        {bagLeft !== null && bagLeft <= BAG_ALERT && !bagAlertHidden && (
          <div className="mb-4 flex items-center gap-3 rounded-2xl bg-red-600 p-4 text-white shadow-md">
            <span className="text-3xl animate-pulse">🛍️</span>
            <div className="min-w-0 flex-1">
              <div className="text-base font-extrabold leading-tight">
                {bagLeft === 0 ? "Out of poop bags" : "Last poop bag!"}
              </div>
              <div className="text-xs text-red-100">
                {bagLeft === 0 ? "The roll is empty — time for a new one." : "One bag left on the roll. Grab a new one soon."}
              </div>
              <button onClick={() => { setShowBags(true); setBagAlertHidden(true); }}
                className="mt-2 rounded-lg bg-white/20 px-3 py-1.5 text-xs font-bold active:bg-white/30">
                Start a new roll
              </button>
            </div>
            <button onClick={() => setBagAlertHidden(true)} className="self-start rounded-full px-1.5 text-white/70 active:text-white" aria-label="Dismiss">✕</button>
          </div>
        )}

        {tab === "log" ? (
          <>
            {/* Forgotten sleep timer — needs a fix, so it stays prominent */}
            {ongoingSleep && sleepStuck ? (
              <div className="mb-4 flex items-center gap-3 rounded-2xl bg-amber-600 p-3.5 text-white shadow-md">
                <span className="text-2xl animate-pulse">⚠️</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold">Still asleep after {fmtDur(ongoingMs)}?</div>
                  <div className="truncate text-xs text-amber-100">Looks like a forgotten timer — fix the end time, or stop.</div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button onClick={() => setEditTarget(ongoingSleep)} className="rounded-xl bg-white/20 px-3 py-2 text-sm font-bold active:bg-white/30">Fix</button>
                  <button onClick={stopSleep} className="rounded-xl bg-white/20 px-3 py-2 text-sm font-bold active:bg-white/30">Stop</button>
                </div>
              </div>
            ) : null}

            {/* Status strip */}
            <div className="grid grid-cols-3 gap-2 mb-5">
              {["pee", "poop", "walk"].map((t) => {
                const last = lastOf(t);
                // For a walk, measure from when it ended (start + length), not the start.
                const refTs = last ? (t === "walk" && last.durationMin ? last.ts + last.durationMin * 60000 : last.ts) : null;
                return (
                  <div key={t} className={"rounded-2xl p-3 " + TYPES[t].tint}>
                    <div className="text-xl leading-none">{TYPES[t].glyph}</div>
                    <div className="mt-1 text-[11px] font-medium uppercase tracking-wide opacity-70">Last {TYPES[t].full.toLowerCase()}</div>
                    <div className="text-sm font-bold leading-tight">{refTs ? ago(refTs, now) : "—"}</div>
                  </div>
                );
              })}
            </div>

            {/* Main pads */}
            <div className="grid grid-cols-3 gap-3 mb-3">
              {["pee", "poop", "walk"].map((t) => (
                <button key={t} onClick={() => addEvent(t)} className={"flex flex-col items-center justify-center rounded-3xl py-6 shadow-md transition-transform active:scale-95 " + TYPES[t].btn}>
                  <span className="text-4xl">{TYPES[t].glyph}</span>
                  <span className="mt-1.5 text-sm font-extrabold">{TYPES[t].label}</span>
                  <span className="text-[11px] font-medium opacity-80">{TYPES[t].full}</span>
                </button>
              ))}
            </div>

            {/* End the last untimed walk */}
            {openWalk ? (
              <button onClick={endWalk} className="mb-3 flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-emerald-300 bg-emerald-50 py-2.5 text-sm font-bold text-emerald-700 shadow-sm transition-transform active:scale-95 active:bg-emerald-100">
                <span>⏱️</span>End previous walk · {fmtDur(now - openWalk.ts)}{(() => {
                  const m = NATIVE && NATIVE.liveDistance && NATIVE.recordingEvent() === openWalk.id ? NATIVE.liveDistance() : (openWalk.distanceM || 0);
                  return m > 0 ? " · " + fmtDist(m) : "";
                })()}
              </button>
            ) : null}

            {/* Secondary pads: sleep, training, custom types, one-off — up to 4 per row */}
            <div className="mb-5 grid grid-cols-4 gap-2">
              {ongoingSleep && !sleepStuck ? (
                <button onClick={stopSleep} className="flex flex-col items-center justify-center gap-0.5 rounded-2xl bg-indigo-600 px-1 py-2.5 text-white shadow-sm transition-transform active:scale-95 active:bg-indigo-700">
                  <span className="text-lg">☀️</span><span className="text-xs font-bold leading-tight">Wake</span>
                  <span className="text-[10px] font-semibold leading-tight text-indigo-200 tabular-nums">{fmtDur(ongoingMs)}</span>
                </button>
              ) : (
                <button onClick={startSleep} disabled={!!ongoingSleep} className="flex flex-col items-center justify-center gap-0.5 rounded-2xl bg-indigo-500 px-1 py-2.5 text-white shadow-sm transition-transform active:scale-95 active:bg-indigo-600 disabled:opacity-50">
                  <span className="text-lg">😴</span><span className="text-xs font-bold leading-tight">Sleep</span>
                </button>
              )}
              {secondary.map((t) => {
                const T = rt(t);
                return (
                  <button key={t} onClick={() => addEvent(t)} className={"flex flex-col items-center justify-center gap-0.5 rounded-2xl px-1 py-2.5 shadow-sm transition-transform active:scale-95 " + T.btn}>
                    <span className="text-lg">{T.glyph}</span><span className="w-full truncate text-center text-xs font-bold leading-tight">{T.full}</span>
                  </button>
                );
              })}
              <button onClick={() => setOneOff({ isNew: true, ts: Date.now() })} className="flex flex-col items-center justify-center gap-0.5 rounded-2xl border-2 border-dashed border-stone-300 px-1 py-2.5 text-stone-400 active:bg-white/60">
                <span className="text-lg">＋</span><span className="text-xs font-semibold leading-tight">One-off</span>
              </button>
            </div>

            {/* History */}
            <section>
              <div className="mb-2 flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-400">History</h2>
                <button onClick={() => setEditTarget({ isNew: true, type: "pee", ts: Date.now() })} className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-amber-700 shadow-sm active:bg-amber-50">＋ Add entry</button>
              </div>
              {events.length === 0 && historyComplete ? (
                <div className="rounded-2xl border border-dashed border-stone-300 bg-white/50 px-4 py-8 text-center text-sm text-stone-500">No entries yet. Tap a button when {puppyName} goes — everyone in the family sees it here.</div>
              ) : (
                <div className="space-y-4">
                  {grouped.map((g) => (
                    <div key={g.label}>
                      <div className="mb-1.5 px-1 text-xs font-bold text-stone-500">{g.label}</div>
                      <DaySummary items={g.items} sleepMs={sleepMsByDay[g.key] || 0} isToday={g.key === todayK} customTypes={customTypes} />
                      <ul className="overflow-hidden rounded-2xl bg-white/80 shadow-sm divide-y divide-stone-100">
                        {g.items.map((e) => {
                          if (childOf[e.id]) return null; // shown nested under its walk
                          const T = eventDisplay(e, customTypes);
                          const kids = e.type === "walk" ? childrenOf[e.id] : null;
                          return (
                            <li key={e.id}>
                              <button onClick={() => e.type === "once" ? setOneOff(e) : setEditTarget(e)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left active:bg-stone-50">
                                <span className="text-lg">{T.glyph}</span>
                                <div className="min-w-0 flex-1">
                                  <div className="text-sm font-semibold text-stone-700">
                                    {T.full}
                                    {e.type === "walk" && e.durationMin ? <span className="ml-1.5 text-xs font-medium text-emerald-600">· {e.durationMin} min</span> : null}
                                    {e.type === "walk" && e.distanceM ? <span className="ml-1.5 text-xs font-medium text-emerald-600">· {fmtDist(e.distanceM)}</span> : null}
                                    {e.type === "sleep" ? (e.end ? <span className="ml-1.5 text-xs font-medium text-indigo-600">· {fmtDur(e.end - e.ts)}</span> : <span className="ml-1.5 text-xs font-medium text-indigo-500">· sleeping…</span>) : null}
                                    {placeBadge(e)}
                                    <span className="ml-2 text-xs font-normal text-stone-400">{e.by}</span>
                                  </div>
                                  {e.note ? <div className="truncate text-xs italic text-stone-500">{e.note}</div> : null}
                                </div>
                                <span className="shrink-0 text-sm font-medium tabular-nums text-stone-500">{clockTime(e.ts)}</span>
                                <span className="shrink-0 text-xs text-stone-300">✏️</span>
                              </button>
                              {kids && kids.length ? (
                                <div className="ml-6 border-l-2 border-emerald-200 pb-1">
                                  {kids.map((c) => {
                                    const CT = eventDisplay(c, customTypes);
                                    return (
                                      <button key={c.id} onClick={() => c.type === "once" ? setOneOff(c) : setEditTarget(c)} className="flex w-full items-center gap-2 py-1.5 pl-3 pr-3 text-left active:bg-stone-50">
                                        <span className="text-base">{CT.glyph}</span>
                                        <div className="min-w-0 flex-1">
                                          <span className="text-sm font-medium text-stone-600">{CT.full}</span>
                                          {placeBadge(c)}
                                          {c.note ? <div className="truncate text-xs italic text-stone-500">{c.note}</div> : null}
                                        </div>
                                        <span className="shrink-0 text-xs font-medium tabular-nums text-stone-400">{clockTime(c.ts)}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                  <div ref={historyEndRef} className="py-2 text-center text-xs text-stone-400">
                    {historyComplete ? "🐾 That's the start of the log"
                      : loadingOlder ? "Loading older entries…"
                      : <button onClick={loadOlder} className="rounded-full bg-white px-3 py-1 font-semibold text-amber-700 shadow-sm active:bg-amber-50">Load older</button>}
                  </div>
                </div>
              )}
            </section>
          </>
        ) : tab === "charts" ? (
          <ChartsView days={days} stats={stats} byHour={byHour} intervals={intervals} hasData={events.length > 0} />
        ) : tab === "sleep" ? (
          <SleepView events={events} now={now} />
        ) : tab === "map" ? (
          <MapView famRef={famRef} now={now} />
        ) : (
          <TrendsView events={events} now={now} puppyName={puppyName} />
        )}

        <footer className="mt-6 pb-6 text-center text-[11px] text-stone-400">Family code: <b>{family}</b> · synced live</footer>
      </div>

      {editTarget && (
        <EditSheet target={editTarget} customTypes={customTypes} famRef={famRef}
          walkKids={editTarget.type === "walk" ? (childrenOf[editTarget.id] || []) : []}
          onEditOneOff={(e) => { setEditTarget(null); setOneOff(e); }}
          onPatchEvent={(id, data) => famRef.collection("events").doc(id).update(data)}
          onRemoveEvent={(id) => removeEvent(id)}
          onClose={() => setEditTarget(null)}
          onSave={(data) => { saveEvent(data); setEditTarget(null); }}
          onDelete={editTarget.isNew ? null : () => { removeEvent(editTarget.id); setEditTarget(null); }} />
      )}
      {oneOff && (
        <OneOffSheet target={oneOff}
          onClose={() => setOneOff(null)}
          onSave={(data) => { saveOneOff(data); setOneOff(null); }}
          onDelete={oneOff.isNew ? null : () => { removeEvent(oneOff.id); setOneOff(null); }} />
      )}
      {showBags && (
        <BagsSheet left={bagLeft} used={bagUsed} size={bagSize} started={bagStarted} startedTs={bags && bags.startedTs}
          onStart={startRoll} onAdjust={adjustBags} onClose={() => setShowBags(false)} />
      )}
      {showSettings && (
        <SettingsSheet family={family} customTypes={customTypes} onRemoveCustom={removeCustomType} onExport={exportData} onLeave={onLeave}
          bagSize={bagSize} onSetBagSize={setRollSize} tabs={tabs} onSetTabs={setTabs} onClose={() => setShowSettings(false)} />
      )}
    </div>
  );
}

// ============================ CHARTS ============================
function ChartsView({ days, stats, byHour, intervals, hasData }) {
  if (!hasData) {
    return <div className="rounded-2xl border border-dashed border-stone-300 bg-white/50 px-4 py-10 text-center text-sm text-stone-500">Charts appear once you've logged a few entries.</div>;
  }
  const cards = [
    { txt: stats.pee + "/day", glyph: "💧" }, { txt: stats.poop + "/day", glyph: "💩" },
    { txt: stats.walk + " walks", glyph: "🐾" }, { txt: stats.walkMin + " min", glyph: "⏱️" },
    { txt: stats.training + " train", glyph: "🦴" }, { txt: stats.indoor + " indoors", glyph: "🏠" },
  ];
  const maxDay = Math.max(1, ...days.map((d) => d.pee + d.poop + d.walk));
  const maxHour = Math.max(1, ...byHour.map((h) => h.pee + h.poop + h.indoor));
  const DH = 130, HH = 84;
  const seg = (n, max, H) => Math.round((n / max) * H);

  return (
    <div className="space-y-5">
      <div>
        <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-stone-400">Last 7 days</h2>
        <div className="grid grid-cols-3 gap-2">
          {cards.map((s, i) => (
            <div key={i} className="rounded-2xl bg-white/80 p-3 text-center shadow-sm">
              <div className="text-lg leading-none">{s.glyph}</div>
              <div className="mt-1 text-sm font-bold tabular-nums text-stone-700">{s.txt}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl bg-white/80 p-4 shadow-sm">
        <h3 className="mb-3 text-sm font-bold text-stone-700">Daily activity</h3>
        <div className="flex items-end gap-1.5" style={{ height: DH }}>
          {days.map((d, i) => (
            <div key={i} className="flex flex-1 flex-col-reverse overflow-hidden rounded-md" style={{ minHeight: 2 }}>
              {d.pee ? <div className="bg-yellow-400" style={{ height: seg(d.pee, maxDay, DH) }} /> : null}
              {d.poop ? <div className="bg-amber-700" style={{ height: seg(d.poop, maxDay, DH) }} /> : null}
              {d.walk ? <div className="bg-emerald-500" style={{ height: seg(d.walk, maxDay, DH) }} /> : null}
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-1.5">
          {days.map((d, i) => <div key={i} className="flex-1 text-center text-[10px] text-stone-400">{d.label}</div>)}
        </div>
        <Legend items={[["💧 Wee", "#facc15"], ["💩 Poo", "#b45309"], ["🐾 Walk", "#10b981"]]} />
      </div>

      <div className="rounded-2xl bg-white/80 p-4 shadow-sm">
        <h3 className="text-sm font-bold text-stone-700">Potty by hour</h3>
        <p className="mb-3 text-xs text-stone-400">Last 14 days. When he usually goes — red marks indoor accidents, so you can spot the risky hours.</p>
        <div className="flex items-end gap-px" style={{ height: HH }}>
          {byHour.map((h, i) => (
            <div key={i} className="flex flex-1 flex-col-reverse overflow-hidden rounded-sm" style={{ minHeight: 1 }}>
              {h.pee ? <div className="bg-yellow-400" style={{ height: seg(h.pee, maxHour, HH) }} /> : null}
              {h.poop ? <div className="bg-amber-700" style={{ height: seg(h.poop, maxHour, HH) }} /> : null}
              {h.indoor ? <div className="bg-red-500" style={{ height: seg(h.indoor, maxHour, HH) }} /> : null}
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-px">
          {byHour.map((_, i) => <div key={i} className="flex-1 text-center text-[8px] text-stone-300">{i % 6 === 0 ? i : ""}</div>)}
        </div>
        <Legend items={[["💧 Wee", "#facc15"], ["💩 Poo", "#b45309"], ["🏠 Indoors", "#ef4444"]]} />
      </div>

      <IntervalsChart intervals={intervals} />
    </div>
  );
}

function IntervalsChart({ intervals }) {
  const { wee, poo, buckets } = intervals;
  const maxCount = Math.max(1, ...buckets.flatMap((b) => [b.wee, b.poo]));
  const H = 96;
  const barH = (n) => (n ? Math.max(3, Math.round((n / maxCount) * H)) : 0);
  const cell = (v) => (v ? "~" + fmtDur(v) : "—");
  return (
    <div className="rounded-2xl bg-white/80 p-4 shadow-sm">
      <h3 className="text-sm font-bold text-stone-700">Time between breaks</h3>
      <p className="mb-3 text-xs text-stone-400">How long he typically holds it — day vs night.</p>

      <div className="mb-4 overflow-hidden rounded-xl border border-stone-100">
        <div className="grid grid-cols-3 bg-stone-50 text-[11px] font-semibold text-stone-500">
          <div className="px-3 py-2" />
          <div className="px-2 py-2 text-center">☀️ Day 6–21</div>
          <div className="px-2 py-2 text-center">🌙 Night 21–6</div>
        </div>
        <div className="grid grid-cols-3 border-t border-stone-100 text-sm">
          <div className="px-3 py-2.5 font-semibold text-yellow-800">💧 Wee</div>
          <div className="px-2 py-2.5 text-center font-bold tabular-nums text-stone-700">{cell(wee.day)}</div>
          <div className="px-2 py-2.5 text-center font-bold tabular-nums text-stone-700">{cell(wee.night)}</div>
        </div>
        <div className="grid grid-cols-3 border-t border-stone-100 text-sm">
          <div className="px-3 py-2.5 font-semibold text-amber-800">💩 Poo</div>
          <div className="px-2 py-2.5 text-center font-bold tabular-nums text-stone-700">{cell(poo.day)}</div>
          <div className="px-2 py-2.5 text-center font-bold tabular-nums text-stone-700">{cell(poo.night)}</div>
        </div>
      </div>

      <p className="mb-1.5 text-xs font-medium text-stone-500">All gaps by length</p>
      <div className="flex items-end gap-2" style={{ height: H }}>
        {buckets.map((b, i) => (
          <div key={i} className="flex flex-1 items-end justify-center gap-0.5">
            <div className="w-3 rounded-t bg-yellow-400" style={{ height: barH(b.wee) }} />
            <div className="w-3 rounded-t bg-amber-700" style={{ height: barH(b.poo) }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-2">
        {buckets.map((b, i) => <div key={i} className="flex-1 text-center text-[10px] text-stone-400">{b.label}</div>)}
      </div>
      <Legend items={[["💧 Wee gaps", "#facc15"], ["💩 Poo gaps", "#b45309"]]} />
    </div>
  );
}

function Legend({ items }) {
  return (
    <div className="mt-3 flex flex-wrap gap-3">
      {items.map(([lbl, c]) => (
        <span key={lbl} className="flex items-center gap-1 text-[11px] text-stone-500"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: c }} />{lbl}</span>
      ))}
    </div>
  );
}

// ============================ SLEEP ============================
// Heatmap of walk routes — the more often a street is walked, the redder it gets.
function MapView({ famRef, now }) {
  const [range, setRange] = useState(30);
  const [base, setBaseState] = useState(loadBasemap);
  const setBase = (b) => { setBaseState(b); try { localStorage.setItem(BASEMAP_KEY, b); } catch (err) { /* private mode */ } };
  const [routes, setRoutes] = useState(null);
  useEffect(() => {
    let q = famRef.collection("routes");
    if (range) q = q.where("ts", ">=", Date.now() - range * 86400000);
    return q.onSnapshot((snap) => setRoutes(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), () => setRoutes([]));
  }, [range]);
  const lines = useMemo(() => (routes || []).map((r) => decodePolyline(r.pts || "")).filter((p) => p.length > 1), [routes]);
  const totalM = (routes || []).reduce((s, r) => s + (Number(r.distanceM) || 0), 0);
  return (
    <div className="space-y-3">
      <div className="flex gap-1.5">
        {[[7, "7 days"], [30, "30 days"], [365, "Year"], [0, "All"]].map(([d, lbl]) => (
          <button key={d} onClick={() => setRange(d)}
            className={"flex-1 rounded-xl py-2 text-xs font-semibold " + (range === d ? "bg-white text-amber-700 shadow-sm" : "bg-white/50 text-stone-500")}>{lbl}</button>
        ))}
      </div>
      <RouteMap lines={lines} height={430} interactive heat base={base} />
      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {Object.entries(BASEMAPS).map(([id, b]) => (
          <button key={id} onClick={() => setBase(id)}
            className={"shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold " + (base === id
              ? "border-amber-300 bg-amber-50 text-amber-700" : "border-stone-200 bg-white text-stone-500")}>{b.label}</button>
        ))}
      </div>
      <div className="text-center text-xs text-stone-500">
        {routes === null ? "Loading routes…"
          : lines.length ? <span><b>{lines.length}</b> walk{lines.length === 1 ? "" : "s"} · <b>{fmtDist(totalM)}</b> — redder = walked more often</span>
            : "No routes yet. Walks recorded with GPS in the Puppy Log Android app show up here."}
      </div>
    </div>
  );
}

function SleepView({ events, now }) {
  const stuck = events.some((e) => e.type === "sleep" && e.ongoing && !e.end && now - e.ts > STUCK_MS);
  const notice = stuck ? (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-700">
      ⚠️ A sleep has been running over {STUCK_HOURS}h — it's left out of these numbers until you stop or fix it on the Log tab.
    </div>
  ) : null;

  const sleeps = events
    .filter((e) => e.type === "sleep")
    .map((e) => { const ongoing = e.ongoing && !e.end; return { start: e.ts, end: e.end || (ongoing ? now : null), ongoing }; })
    .filter((s) => s.end && s.end > s.start && !(s.ongoing && s.end - s.start > STUCK_MS));

  if (sleeps.length === 0) {
    return (
      <div className="space-y-4">
        {notice}
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white/50 px-4 py-10 text-center text-sm text-stone-500">
          No sleep logged yet. Tap <b className="text-indigo-600">😴 Sleep</b> on the Log tab when he dozes off, and again when he wakes.
        </div>
      </div>
    );
  }

  const dayMs = {};
  sleeps.forEach((s) => splitByDay(s.start, s.end).forEach((seg) => { dayMs[seg.key] = (dayMs[seg.key] || 0) + seg.ms; }));
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    days.push({ label: d.toLocaleDateString([], { weekday: "short" }), hrs: (dayMs[dayKey(d.getTime())] || 0) / 3600000 });
  }

  const hourMs = Array.from({ length: 24 }, () => 0);
  sleeps.forEach((s) => splitByHour(s.start, s.end, hourMs));

  const start7 = (() => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 6); return d.getTime(); })();
  const last7Ms = days.reduce((a, d) => a + d.hrs * 3600000, 0);
  const naps7 = sleeps.filter((s) => s.start >= start7).length;
  const longest = Math.max(0, ...sleeps.map((s) => s.end - s.start));
  const todayMs = dayMs[dayKey(now)] || 0;

  const cards = [
    { glyph: "💤", txt: fmtDur(last7Ms / 7) + "/day" },
    { glyph: "🌙", txt: fmtDur(todayMs) + " today" },
    { glyph: "🏆", txt: fmtDur(longest) + " longest" },
    { glyph: "🔁", txt: (naps7 / 7).toFixed(1) + " naps/day" },
  ];

  const maxHrs = Math.max(1, ...days.map((d) => d.hrs));
  const maxHour = Math.max(1, ...hourMs);
  const DH = 130, HH = 84;

  return (
    <div className="space-y-5">
      {notice}
      <div>
        <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-stone-400">Sleep — last 7 days</h2>
        <div className="grid grid-cols-2 gap-2">
          {cards.map((s, i) => (
            <div key={i} className="flex items-center gap-2 rounded-2xl bg-white/80 p-3 shadow-sm">
              <span className="text-lg leading-none">{s.glyph}</span>
              <span className="text-sm font-bold tabular-nums text-stone-700">{s.txt}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl bg-white/80 p-4 shadow-sm">
        <h3 className="mb-3 text-sm font-bold text-stone-700">Hours slept per day</h3>
        <div className="flex items-end gap-1.5" style={{ height: DH }}>
          {days.map((d, i) => (
            <div key={i} className="flex flex-1 flex-col items-center justify-end">
              <div className="mb-0.5 text-[10px] font-semibold tabular-nums text-indigo-600">{d.hrs ? d.hrs.toFixed(1) : ""}</div>
              <div className="w-full rounded-t-md bg-indigo-500" style={{ height: Math.round((d.hrs / maxHrs) * (DH - 16)) }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-1.5">
          {days.map((d, i) => <div key={i} className="flex-1 text-center text-[10px] text-stone-400">{d.label}</div>)}
        </div>
      </div>

      <div className="rounded-2xl bg-white/80 p-4 shadow-sm">
        <h3 className="text-sm font-bold text-stone-700">Typical sleep schedule</h3>
        <p className="mb-3 text-xs text-stone-400">Which hours of the day he's usually asleep.</p>
        <div className="flex items-end gap-px" style={{ height: HH }}>
          {hourMs.map((ms, i) => (
            <div key={i} className="flex-1 overflow-hidden rounded-sm bg-indigo-500" style={{ height: Math.max(ms ? 2 : 0, Math.round((ms / maxHour) * HH)) }} />
          ))}
        </div>
        <div className="mt-1 flex gap-px">
          {hourMs.map((_, i) => <div key={i} className="flex-1 text-center text-[8px] text-stone-300">{i % 6 === 0 ? i : ""}</div>)}
        </div>
      </div>
    </div>
  );
}

// ============================ TRENDS ============================
function InsightCard({ icon, title, detail, tone, remind }) {
  const toneCls = tone === "good" ? "border-emerald-100 bg-emerald-50" : tone === "warn" ? "border-amber-100 bg-amber-50" : "border-stone-100 bg-white/80";
  return (
    <div className={"flex items-start gap-3 rounded-2xl border p-3.5 shadow-sm " + toneCls}>
      <span className="text-xl leading-none">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-bold text-stone-800">{title}</div>
        <div className="text-xs text-stone-500">{detail}</div>
        {remind ? (
          <button onClick={() => downloadICS(remind.file, makeReminderICS(remind))} className="mt-2 inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-700 shadow-sm active:bg-amber-50">
            ⏰ Remind me daily · {fmtClockMin(remind.hour * 60 + remind.minute)}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function TrendsView({ events, now, puppyName }) {
  const name = puppyName || "your pup";
  const LB = 14;
  const start = (() => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (LB - 1)); return d.getTime(); })();
  const inLB = events.filter((e) => e.ts >= start);
  const activeDays = new Set(inLB.map((e) => dayKey(e.ts))).size;

  if (activeDays < 3) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 bg-white/50 px-4 py-10 text-center text-sm text-stone-500">
        Keep logging for a few days — patterns like his poo schedule and accident-prone times will show up here.
      </div>
    );
  }

  const insights = [];
  const actionable = []; // predictions used for the "Coming up" panel

  // recurring routine times
  const routine = (type, icon, verb, remindable) => {
    const evs = inLB.filter((e) => e.type === type);
    pickWindows(hourWindows(evs), (win) => win.days.size >= 3 && win.days.size / activeDays >= 0.5).forEach((p) => {
      const medMin = windowMedianMinute(evs, p.h);
      const ins = { icon, tone: "neutral", title: `${verb} around ${fmtHourRange(p.h, p.h + 2)}`, detail: `typically ~${fmtClockMin(medMin)} · on ${p.days} of the last ${activeDays} days` };
      if (remindable) {
        const rm = (((medMin - 15) % 1440) + 1440) % 1440;
        ins.remind = { file: "poo-reminder.ics", title: `🐶 ${name}: poo likely ~${fmtClockMin(medMin)} — head out`, note: "Heads-up from Puppy Log trends", hour: Math.floor(rm / 60), minute: rm % 60 };
        actionable.push({ glyph: icon, label: "poo likely", predMin: medMin });
      }
      insights.push(ins);
    });
  };
  routine("poop", "💩", "Usually poos", true);
  routine("pee", "💧", "Reliable wee time", false);
  routine("walk", "🐾", "Walks usually", false);

  // where accidents cluster
  const accEvs = inLB.filter((e) => e.indoor);
  const accDays = new Set(accEvs.map((e) => dayKey(e.ts))).size;
  if (accEvs.length) {
    pickWindows(hourWindows(accEvs), (win) => win.days.size >= 2 && win.days.size / Math.max(1, accDays) >= 0.5).forEach((p) => {
      const medMin = windowMedianMinute(accEvs, p.h);
      const rm = (((medMin - 15) % 1440) + 1440) % 1440;
      insights.push({ icon: "🏠", tone: "warn", title: `Accidents cluster around ${fmtHourRange(p.h, p.h + 2)}`, detail: `~${fmtClockMin(medMin)} · ${p.days} of ${accDays} accident days — get outside first`, remind: { file: "accident-reminder.ics", title: `🐶 ${name}: accident-prone time — take him out`, note: "Heads-up from Puppy Log trends", hour: Math.floor(rm / 60), minute: rm % 60 } });
      actionable.push({ glyph: "🏠", label: "watch for accidents", predMin: medMin });
    });
  }

  // accident trend, this week vs the week before
  const cntBetween = (a, b) => events.filter((e) => e.indoor && e.ts >= a && e.ts < b).length;
  const wk1 = cntBetween(now - 7 * 86400000, now + 1), wk2 = cntBetween(now - 14 * 86400000, now - 7 * 86400000);
  if (wk1 + wk2 > 0) {
    if (wk1 < wk2) insights.push({ icon: "📉", tone: "good", title: "Accidents improving", detail: `${wk1} this week vs ${wk2} the week before` });
    else if (wk1 > wk2) insights.push({ icon: "📈", tone: "warn", title: "More accidents this week", detail: `${wk1} this week vs ${wk2} the week before` });
    else insights.push({ icon: "➖", tone: "neutral", title: "Accidents holding steady", detail: `${wk1} this week, same as the week before` });
  }

  // accident-free streak / clean sheet
  const lastAcc = events.filter((e) => e.indoor).sort((a, b) => b.ts - a.ts)[0];
  if (lastAcc) {
    const daysSince = Math.floor((now - lastAcc.ts) / 86400000);
    if (daysSince >= 2) insights.push({ icon: "🎉", tone: "good", title: `${daysSince} days accident-free`, detail: `Last one was ${new Date(lastAcc.ts).toLocaleDateString([], { month: "short", day: "numeric" })}` });
  } else {
    insights.push({ icon: "⭐", tone: "good", title: "No indoor accidents logged", detail: "Nice — keep it up" });
  }

  // "Coming up" — soonest predicted events
  const todayMid = (() => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const upcoming = actionable.map((a) => { let at = todayMid + a.predMin * 60000; if (at < now) at += 86400000; return { ...a, at, isToday: at < todayMid + 86400000 }; }).sort((x, y) => x.at - y.at).slice(0, 2);

  if (!insights.length && !upcoming.length) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 bg-white/50 px-4 py-10 text-center text-sm text-stone-500">
        No strong patterns yet. As his routine settles, recurring times will appear here.
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {upcoming.length ? (
        <div className="rounded-2xl bg-amber-500 p-4 text-white shadow-md">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-100">Coming up</div>
          {upcoming.map((u, i) => (
            <div key={i} className="mt-1.5 flex items-center gap-2">
              <span className="text-lg">{u.glyph}</span>
              <span className="text-sm font-bold">{u.label} · ~{fmtClockMin(u.predMin)}</span>
              <span className="ml-auto shrink-0 text-xs font-medium text-amber-100">{u.isToday ? "in " + fmtDur(u.at - now) : "tomorrow"}</span>
            </div>
          ))}
        </div>
      ) : null}

      <p className="px-1 text-xs text-stone-400">Spotted from the last {LB} days · updates as you log.</p>
      {insights.map((it, i) => <InsightCard key={i} {...it} />)}
      <p className="px-1 pt-1 text-[11px] leading-relaxed text-stone-400">⏰ Reminders add a repeating event with a 15-min-early alert to your phone's calendar — that's what actually pings you, since a web app can't send notifications on its own. Re-tap if his schedule shifts.</p>
    </div>
  );
}

// A day's wrap-up. In the reverse-chronological list this sits at the top of the
// day's block, which is midnight — the day's chronological end.
function DaySummary({ items, sleepMs, isToday, customTypes }) {
  const count = (t) => items.filter((e) => e.type === t).length;
  const dayWalks = items.filter((e) => e.type === "walk");
  const walkMin = dayWalks.reduce((s, e) => s + (Number(e.durationMin) || 0), 0);
  const walkDistM = dayWalks.reduce((s, e) => s + (Number(e.distanceM) || 0), 0);
  const walkTxt = [dayWalks.length, walkMin ? fmtDur(walkMin * 60000) : null, walkDistM ? fmtDist(walkDistM) : null].filter((x) => x !== null).join(" · ");
  const cave = items.filter((e) => e.indoor && e.place === "cave").length;
  const house = items.filter((e) => e.indoor).length - cave;
  const onceCount = items.filter((e) => e.type === "once").length;

  const chips = [
    { glyph: "💧", txt: count("pee"), always: true },
    { glyph: "💩", txt: count("poop"), always: true },
    { glyph: "🐾", txt: walkTxt, always: true },
    { glyph: "🦴", txt: count("training") },
    ...customTypes.map((c) => ({ glyph: c.glyph, txt: count(c.id) })),
    { glyph: "⭐", txt: onceCount },
    { glyph: "😴", txt: sleepMs ? fmtDur(sleepMs) : 0 },
  ].filter((c) => c.always || c.txt);

  return (
    <div className="mb-1.5 rounded-2xl border border-stone-200/80 bg-white/70 px-3 py-2.5 shadow-sm">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">{isToday ? "So far today" : "Day summary"}</div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-stone-600">
        {chips.map((c, i) => (
          <span key={i} className="flex items-center gap-1"><span>{c.glyph}</span><span className="tabular-nums">{c.txt}</span></span>
        ))}
        {house > 0 ? <span className="flex items-center gap-1 text-red-600"><span>🏠</span><span className="tabular-nums">{house}</span></span> : null}
        {cave > 0 ? <span className="flex items-center gap-1 text-orange-600"><span>🛖</span><span className="tabular-nums">{cave}</span></span> : null}
        {house + cave === 0 ? <span className="text-xs font-medium text-emerald-600">✓ no accidents</span> : null}
      </div>
    </div>
  );
}

// ============================ SHEETS ============================
function Sheet({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl" style={{ paddingBottom: "max(1.75rem, env(safe-area-inset-bottom))" }} onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-bold text-stone-800">{title}</h3>
          <button onClick={onClose} className="rounded-full px-2 py-1 text-stone-400 active:bg-stone-100" aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function EditSheet({ target, customTypes, famRef, walkKids, onEditOneOff, onPatchEvent, onRemoveEvent, onSave, onDelete, onClose }) {
  // Route of this walk, if it was GPS-recorded in the Android app:
  // undefined = still loading, null = none, else { pts, tt, ts, durationMin }.
  const wantsRoute = !target.isNew && target.type === "walk" && !!famRef;
  const [routeDoc, setRouteDoc] = useState(wantsRoute ? undefined : null);
  const [classic, setClassic] = useState(false); // "Not a walk? Change type" → the regular form
  const [routeTool, setRouteTool] = useState(null); // "draw" | "copy" — add a route by hand
  useEffect(() => {
    if (!wantsRoute) return;
    let dead = false;
    famRef.collection("routes").doc(target.id).get()
      .then((d) => {
        if (dead) return;
        const r = d.exists ? d.data() : null;
        setRouteDoc(r && r.pts ? {
          pts: decodePolyline(r.pts),
          tt: r.tt ? String(r.tt).split(",").map(Number) : null,
          ts: Number(r.ts) || target.ts,
          durationMin: Number(r.durationMin) || target.durationMin || 0,
          distanceM: Number(r.distanceM) || 0,
          manual: !!r.manual,
        } : null);
      })
      .catch(() => !dead && setRouteDoc(null));
    return () => { dead = true; };
  }, [target.id]);
  const route = routeDoc ? routeDoc.pts : null;
  const routeLines = useMemo(() => (route ? [route] : []), [route]);
  const [type, setType] = useState(target.type || "pee");
  const [when, setWhen] = useState(toLocalInput(target.ts || Date.now()));
  const [endWhen, setEndWhen] = useState(target.end ? toLocalInput(target.end) : "");
  const [dur, setDur] = useState(target.durationMin || "");
  const [dist, setDist] = useState(target.distanceM || "");
  const [place, setPlace] = useState(target.indoor ? (target.place === "cave" ? "cave" : "house") : "outside");
  const isNew = !!target.isNew;
  const all = ["pee", "poop", "walk", "training", "sleep", ...customTypes.map((c) => c.id)];
  const isPotty = type === "pee" || type === "poop";
  const isSleep = type === "sleep";
  if (routeDoc === undefined) {
    return <Sheet title="Walk" onClose={onClose}><div className="py-10 text-center text-sm text-stone-400">Loading the route…</div></Sheet>;
  }
  // A route added by hand (drawn or copied): saved like a recorded one, marked manual, no per-point times.
  const saveManualRoute = (pts, extra) => {
    const distanceM = Math.round(polylineMeters(pts));
    const doc = { pts: encodePolyline(pts), ts: target.ts, durationMin: Number(target.durationMin) || 0,
      distanceM, by: target.by || "Someone", manual: true, ...(extra || {}) };
    famRef.collection("routes").doc(target.id).set(doc);
    if (distanceM > 0) famRef.collection("events").doc(target.id).update({ distanceM });
    setRouteDoc({ pts, tt: null, ts: doc.ts, durationMin: doc.durationMin, distanceM, manual: true });
    setRouteTool(null);
    setClassic(false);
  };
  const toolUi = routeTool === "draw" ? (
    <RouteDrawer famRef={famRef} onCancel={() => setRouteTool(null)}
      onDone={(pts) => saveManualRoute(pts)} />
  ) : routeTool === "copy" ? (
    <RoutePicker famRef={famRef} excludeId={target.id} onCancel={() => setRouteTool(null)}
      onPick={(r) => saveManualRoute(r.pts, { copiedFrom: r.id })} />
  ) : null;

  if (routeDoc && route && route.length > 1 && !classic) {
    return (
      <>
        <WalkSheet target={target} routeDoc={routeDoc} routeLines={routeLines} kids={walkKids || []} customTypes={customTypes}
          onSave={onSave} onDelete={onDelete} onClose={onClose} onChangeType={() => setClassic(true)}
          onRedraw={routeDoc.manual ? () => setRouteTool("draw") : null}
          onEditOneOff={onEditOneOff} onPatchEvent={onPatchEvent} onRemoveEvent={onRemoveEvent} />
        {toolUi}
      </>
    );
  }

  const save = () => {
    if (isSleep) {
      onSave({ id: isNew ? undefined : target.id, type, ts: fromLocalInput(when), end: endWhen ? fromLocalInput(endWhen) : undefined });
    } else {
      onSave({ id: isNew ? undefined : target.id, type, ts: fromLocalInput(when), durationMin: dur ? Number(dur) : undefined, distanceM: dist ? Number(dist) : undefined, place: isPotty ? place : undefined });
    }
  };

  return (
    <Sheet title={isNew ? "Add entry" : "Edit entry"} onClose={onClose}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-400">What</label>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {all.map((t) => {
          const T = resolveType(t, customTypes);
          return (
            <button key={t} onClick={() => setType(t)} className={"flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold transition-colors " + (type === t ? T.btn : "bg-stone-100 text-stone-500")}>
              <span className="text-base">{T.glyph}</span>{T.full}
            </button>
          );
        })}
      </div>

      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-400">{isSleep ? "Started" : "When"}</label>
      <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="mb-4 w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-400" />

      {isSleep && (
        <>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-400">Ended</label>
          <input type="datetime-local" value={endWhen} onChange={(e) => setEndWhen(e.target.value)} className="mb-1 w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-indigo-400" />
          <p className="mb-4 text-xs text-stone-400">Leave empty if he's still sleeping.</p>
        </>
      )}

      {isPotty && (
        <>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-400">Where did it happen?</label>
          <div className="mb-4 grid grid-cols-3 gap-1.5">
            {[["outside", "Outside", "🌳"], ["house", "Indoors", "🏠"], ["cave", "Dog cave", "🛖"]].map(([val, lbl, em]) => {
              const on = place === val;
              const onCls = val === "outside" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : val === "cave" ? "border-orange-200 bg-orange-50 text-orange-700" : "border-red-200 bg-red-50 text-red-600";
              return (
                <button key={val} onClick={() => setPlace(val)} className={"flex flex-col items-center gap-0.5 rounded-xl border py-2 text-xs font-semibold transition-colors " + (on ? onCls : "border-stone-200 bg-white text-stone-400")}>
                  <span className="text-lg">{em}</span>{lbl}
                </button>
              );
            })}
          </div>
        </>
      )}

      {type === "walk" && (
        <>
          <div className="mb-3 flex items-center gap-1.5">
            <label className="w-16 shrink-0 text-[11px] font-bold uppercase tracking-wide text-stone-500">Length</label>
            {[15, 30, 45, 60].map((m) => (
              <button key={m} onClick={() => setDur(m)} className={"h-10 w-10 shrink-0 rounded-lg text-xs font-semibold " + (Number(dur) === m ? "bg-emerald-500 text-white" : "bg-emerald-50 text-emerald-700")}>{m}</button>
            ))}
            <div className="flex h-11 min-w-0 flex-1 items-center gap-1 rounded-xl border border-stone-200 bg-white px-2 focus-within:border-emerald-400">
              <input type="number" inputMode="numeric" value={dur} onChange={(e) => setDur(e.target.value)} className="w-full min-w-0 bg-transparent text-right text-sm font-semibold outline-none" aria-label="Minutes" />
              <span className="text-xs text-stone-500">min</span>
            </div>
          </div>
          <div className="mb-4 flex items-center gap-1.5">
            <label className="w-16 shrink-0 text-[11px] font-bold uppercase tracking-wide text-stone-500">Distance</label>
            {[[500, "500"], [1000, "1k"], [2000, "2k"], [3000, "3k"]].map(([mtr, lbl]) => (
              <button key={mtr} onClick={() => setDist(mtr)} className={"h-10 w-10 shrink-0 rounded-lg text-xs font-semibold " + (Number(dist) === mtr ? "bg-emerald-500 text-white" : "bg-emerald-50 text-emerald-700")}>{lbl}</button>
            ))}
            <div className="flex h-11 min-w-0 flex-1 items-center gap-1 rounded-xl border border-stone-200 bg-white pl-1.5 pr-1 focus-within:border-emerald-400">
              <DistanceInput meters={dist} onChange={setDist} />
            </div>
          </div>

          {/* No route (not recorded): add one by hand */}
          {!target.isNew && famRef && !(route && route.length > 1) ? (
            <div className="mb-4 grid grid-cols-2 gap-2">
              <button onClick={() => setRouteTool("draw")} className="rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 text-sm font-semibold text-emerald-700 active:bg-emerald-100">✏️ Draw route</button>
              <button onClick={() => setRouteTool("copy")} className="rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 text-sm font-semibold text-emerald-700 active:bg-emerald-100">🔁 Same route as…</button>
            </div>
          ) : null}

          {/* The walk's route (GPS walks from the Android app): full sheet width, ~¼ of the screen high. */}
          {route && route.length > 1 ? (
            <div className="-mx-5 mb-3">
              <RouteMap lines={routeLines} height="25vh" interactive={false} flush base={loadBasemap()} />
              <p className="mt-1 px-5 text-[11px] text-stone-400">🟢 start · 🔴 end</p>
            </div>
          ) : null}
        </>
      )}

      <div className="mt-2 flex items-center gap-2">
        <button onClick={save} className="flex-1 rounded-xl bg-amber-600 py-3 text-sm font-bold text-white active:bg-amber-700">{isNew ? "Add" : "Save changes"}</button>
        {onDelete && <button onClick={onDelete} className="rounded-xl bg-red-50 px-4 py-3 text-red-500 active:bg-red-100" aria-label="Delete">🗑️</button>}
      </div>
      {toolUi}
    </Sheet>
  );
}

// ---- Walk with a GPS route: map first, pins for what happened on the walk ----
function WalkSheet({ target, routeDoc, routeLines, kids, customTypes, onSave, onDelete, onClose, onChangeType, onRedraw, onEditOneOff, onPatchEvent, onRemoveEvent }) {
  const [start, setStart] = useState(target.ts);
  const [dur, setDur] = useState(Number(target.durationMin) || routeDoc.durationMin || 0);
  const [dist, setDist] = useState(Number(target.distanceM) || routeDoc.distanceM || 0);
  const [popup, setPopup] = useState(null); // "time" | "dist" | { pin: event }
  const pins = useMemo(() => kids.map((e) => {
    const pos = routePosAt(routeDoc, e.ts);
    if (!pos) return null;
    const T = resolveType(e.type, customTypes);
    return { pos, glyph: e.type === "once" ? (e.glyph || "⭐") : T.glyph,
      onTap: () => (e.type === "once" ? onEditOneOff(e) : setPopup({ pin: e })) };
  }).filter(Boolean), [kids, routeDoc, customTypes]);
  const speed = dur > 0 && dist > 0 ? (dist / 1000) / (dur / 60) : 0;
  const dateLbl = new Date(start).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" });
  const save = () => onSave({ id: target.id, type: "walk", ts: start, durationMin: dur || undefined, distanceM: dist || undefined });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white shadow-2xl" style={{ paddingBottom: "max(1.75rem, env(safe-area-inset-bottom))" }} onClick={(e) => e.stopPropagation()}>
        <div className="relative">
          <RouteMap lines={routeLines} height="56vh" interactive zoomButtons={false} flush base={loadBasemap()} pins={pins} fitPad={[84, 104]} />
          <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex items-start justify-between">
            <div className="rounded-xl bg-white/95 px-2.5 py-1.5 shadow-sm">
              <div className="text-sm font-bold text-stone-800">🐾 Walk</div>
              <div className="text-xs text-stone-600">{dateLbl} · {hhmm(start)}{target.by ? " · " + target.by : ""}</div>
              {routeDoc.manual ? <div className="text-[11px] font-semibold text-amber-700">✏️ route added by hand</div> : null}
            </div>
            <button onClick={onClose} className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-stone-600 shadow-sm" aria-label="Close">✕</button>
          </div>
          <div className="absolute inset-x-3 bottom-3 z-10 grid grid-cols-3 overflow-hidden rounded-2xl bg-white/95 shadow-sm">
            <button onClick={() => setPopup("time")} className="flex flex-col items-center py-2 active:bg-stone-100" aria-label="Adjust walk time">
              <span className="text-lg font-bold text-stone-800">{dur ? fmtDur(dur * 60000) : "—"}</span>
              <span className="text-[11px] font-semibold text-emerald-700">time ✎</span>
            </button>
            <button onClick={() => setPopup("dist")} className="flex flex-col items-center border-x border-stone-200 py-2 active:bg-stone-100" aria-label="Adjust distance">
              <span className="text-lg font-bold text-stone-800">{dist ? fmtDist(dist) : "—"}</span>
              <span className="text-[11px] font-semibold text-emerald-700">distance ✎</span>
            </button>
            <div className="flex flex-col items-center py-2">
              <span className="text-lg font-bold text-stone-800">{speed ? speed.toFixed(1) + " km/h" : "—"}</span>
              <span className="text-[11px] font-semibold text-stone-500">avg speed</span>
            </div>
          </div>
        </div>

        <div className="px-5 pt-3">
          <div className="flex items-center justify-between">
            <button onClick={onChangeType} className="py-2 text-sm font-semibold text-amber-700">Not a walk? Change type</button>
            {onRedraw ? <button onClick={onRedraw} className="py-2 text-sm font-semibold text-emerald-700">✏️ Redraw route</button> : null}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button onClick={save} className="flex-1 rounded-xl bg-amber-600 py-3 text-sm font-bold text-white active:bg-amber-700">Save changes</button>
            {onDelete && <button onClick={onDelete} className="rounded-xl bg-red-50 px-4 py-3 text-red-500 active:bg-red-100" aria-label="Delete walk">🗑️</button>}
          </div>
        </div>
      </div>

      {popup === "time" && (
        <WalkTimePopup start={start} dur={dur} onClose={() => setPopup(null)}
          onSet={(st, d) => { setStart(st); setDur(d); setPopup(null); }} />
      )}
      {popup === "dist" && (
        <DistancePopup dist={dist} onClose={() => setPopup(null)} onSet={(d) => { setDist(d); setPopup(null); }} />
      )}
      {popup && popup.pin && (
        <PinPopup event={popup.pin} customTypes={customTypes} onClose={() => setPopup(null)}
          onSave={(data) => { onPatchEvent(popup.pin.id, data); setPopup(null); }}
          onDelete={() => { onRemoveEvent(popup.pin.id); setPopup(null); }} />
      )}
    </div>
  );
}

// ---- Add a route by hand: draw it (taps joined along streets) ----
function RouteDrawer({ famRef, onCancel, onDone }) {
  usePopupBack(onCancel);
  const box = useRef(null), map = useRef(null), layer = useRef(null);
  const [wps, setWps] = useState([]);       // tapped points
  const [segs, setSegs] = useState([]);     // path between consecutive taps
  const [follow, setFollow] = useState(true);
  const [busy, setBusy] = useState(false);
  const [straight, setStraight] = useState(false); // a segment fell back to a straight line
  const st = useRef({ wps, follow, busy });
  st.current = { wps, follow, busy };

  const addPoint = async (p) => {
    const { wps: w, follow: f, busy: b } = st.current;
    if (b) return;
    if (!w.length) { setWps([p]); return; }
    const last = w[w.length - 1];
    let seg = { pts: [last, p], snapped: false };
    if (f) { setBusy(true); seg = await walkPath(last, p); setBusy(false); if (!seg.snapped) setStraight(true); }
    setWps((x) => [...x, p]);
    setSegs((x) => [...x, seg.pts]);
  };
  const undo = () => {
    if (busy) return;
    setWps((x) => x.slice(0, -1));
    setSegs((x) => x.slice(0, -1));
  };
  const closeLoop = () => { if (wps.length > 1) addPoint(wps[0]); };

  useEffect(() => {
    let dead = false;
    loadLeaflet().then((L) => {
      if (dead || !box.current) return;
      const bm = BASEMAPS[loadBasemap()];
      const m = L.map(box.current, { zoomControl: true });
      L.tileLayer(bm.url, { maxZoom: bm.max, attribution: bm.attr, subdomains: "abc" }).addTo(m);
      layer.current = L.layerGroup().addTo(m);
      map.current = m;
      m.on("click", (e) => addPoint([e.latlng.lat, e.latlng.lng]));
      m.setView([31.77, 35.21], 14);
      // Start where you usually walk: the area of recent routes.
      famRef.collection("routes").orderBy("ts", "desc").limit(15).get().then((snap) => {
        const all = [];
        snap.docs.forEach((d) => all.push(...decodePolyline(d.data().pts || "")));
        if (!dead && all.length) m.fitBounds(L.latLngBounds(all), { padding: [30, 30], maxZoom: 17 });
      }).catch(() => {});
      setTimeout(() => m.invalidateSize(), 60);
    }).catch(() => {});
    return () => { dead = true; if (map.current) { map.current.remove(); map.current = null; } };
  }, []);

  useEffect(() => {
    const L = window.L;
    if (!L || !layer.current) return;
    layer.current.clearLayers();
    segs.forEach((pts) => L.polyline(pts, { color: "#059669", weight: 5, opacity: 0.9, lineCap: "round", lineJoin: "round" }).addTo(layer.current));
    // Drawn last-to-first so the green start dot stays on top after "Back to start".
    wps.map((p, i) => [p, i]).reverse().forEach(([p, i]) => L.circleMarker(p, { radius: i === 0 ? 7 : 5, color: "#fff", weight: 2,
      fillColor: i === 0 ? "#059669" : "#44403c", fillOpacity: 1, interactive: false }).addTo(layer.current));
  }, [wps, segs]);

  const pts = segs.reduce((acc, s, i) => acc.concat(i ? s.slice(1) : s), []);
  const meters = polylineMeters(pts);
  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-white" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 border-b border-stone-200 px-3 py-2" style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}>
        <button onClick={onCancel} className="rounded-xl px-3 py-2 text-sm font-semibold text-stone-600 active:bg-stone-100">Cancel</button>
        <div className="flex-1 text-center">
          <div className="text-sm font-bold text-stone-800">Draw the route</div>
          <div className="text-xs text-stone-500">{busy ? "Finding the path…" : pts.length > 1 ? fmtDist(Math.round(meters)) : "Tap where you walked"}</div>
        </div>
        <button onClick={() => pts.length > 1 && onDone(pts)} disabled={pts.length < 2 || busy}
          className="rounded-xl bg-amber-600 px-4 py-2 text-sm font-bold text-white active:bg-amber-700 disabled:opacity-40">Done</button>
      </div>
      <div className="relative isolate flex-1 bg-stone-100"><div ref={box} className="absolute inset-0" /></div>
      <div className="border-t border-stone-200 px-3 pt-2" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
        {straight && follow ? <div className="mb-1.5 text-center text-[11px] text-amber-700">Couldn't reach the street-matching service — some parts are straight lines.</div> : null}
        <div className="grid grid-cols-3 gap-2">
          <button onClick={undo} disabled={!wps.length || busy} className="rounded-xl bg-stone-100 py-2.5 text-sm font-semibold text-stone-700 disabled:opacity-40">↶ Undo</button>
          <button onClick={closeLoop} disabled={wps.length < 2 || busy} className="rounded-xl bg-stone-100 py-2.5 text-sm font-semibold text-stone-700 disabled:opacity-40">⟲ Back to start</button>
          <button onClick={() => setFollow(!follow)} className={"rounded-xl py-2.5 text-sm font-semibold " + (follow ? "bg-emerald-500 text-white" : "bg-stone-100 text-stone-600")}>{follow ? "✓ Follow streets" : "Straight lines"}</button>
        </div>
      </div>
    </div>
  );
}

// Small drawing of a route for the picker (no map tiles needed).
function RouteThumb({ pts, size = 64 }) {
  if (!pts || pts.length < 2) return <div style={{ width: size, height: size }} className="rounded-lg bg-stone-100" />;
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (const [la, ln] of pts) { a = Math.min(a, la); b = Math.max(b, la); c = Math.min(c, ln); d = Math.max(d, ln); }
  const k = Math.cos(((a + b) / 2) * Math.PI / 180);
  const w = Math.max((d - c) * k, 1e-6), h = Math.max(b - a, 1e-6), s = (size - 10) / Math.max(w, h);
  const ox = (size - w * s) / 2, oy = (size - h * s) / 2;
  const path = pts.map(([la, ln], i) => (i ? "L" : "M") + (ox + (ln - c) * k * s).toFixed(1) + " " + (oy + (b - la) * s).toFixed(1)).join(" ");
  return (
    <svg width={size} height={size} viewBox={"0 0 " + size + " " + size} className="shrink-0 rounded-lg bg-stone-100" aria-hidden="true">
      <path d={path} fill="none" stroke="#059669" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

// ---- Add a route by hand: copy an earlier walk's route ----
function RoutePicker({ famRef, excludeId, onCancel, onPick }) {
  const [list, setList] = useState(null);
  useEffect(() => {
    famRef.collection("routes").orderBy("ts", "desc").limit(25).get()
      .then((snap) => setList(snap.docs.filter((d) => d.id !== excludeId).slice(0, 12)
        .map((d) => ({ id: d.id, ...d.data(), pts: decodePolyline(d.data().pts || "") })).filter((r) => r.pts.length > 1)))
      .catch(() => setList([]));
  }, []);
  return (
    <Popup title="Same route as…" onClose={onCancel}>
      <div className="-mx-1 max-h-[60vh] space-y-1.5 overflow-y-auto px-1">
        {list === null ? <div className="py-6 text-center text-sm text-stone-400">Loading routes…</div>
          : !list.length ? <div className="py-6 text-center text-sm text-stone-400">No earlier routes yet.</div>
          : list.map((r) => (
            <button key={r.id} onClick={() => onPick(r)} className="flex w-full items-center gap-3 rounded-xl border border-stone-200 p-2 text-left active:bg-stone-50">
              <RouteThumb pts={r.pts} />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-stone-800">{new Date(Number(r.ts)).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" })} · {hhmm(Number(r.ts))}</div>
                <div className="text-xs text-stone-500">{fmtDist(Number(r.distanceM) || Math.round(polylineMeters(r.pts)))}{r.by ? " · " + r.by : ""}{r.manual ? " · ✏️" : ""}</div>
              </div>
            </button>
          ))}
      </div>
      <button onClick={onCancel} className="mt-3 w-full rounded-xl bg-stone-100 py-3 text-sm font-semibold text-stone-600">Cancel</button>
    </Popup>
  );
}

function Popup({ title, onClose, children }) {
  usePopupBack(onClose);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-5" onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div role="dialog" aria-label={title} className="w-full max-w-sm rounded-3xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="mb-3 text-lg font-bold text-stone-800">{title}</h3>
        {children}
      </div>
    </div>
  );
}

function PopupButtons({ onCancel, onOk, okLabel, onDelete }) {
  return (
    <div className="mt-4 flex gap-2">
      {onDelete ? <button onClick={onDelete} className="rounded-xl bg-red-50 px-4 py-3 text-red-500 active:bg-red-100" aria-label="Delete">🗑️</button> : null}
      <button onClick={onCancel} className="flex-1 rounded-xl bg-stone-100 py-3 text-sm font-semibold text-stone-600 active:bg-stone-200">Cancel</button>
      <button onClick={onOk} className="flex-1 rounded-xl bg-amber-600 py-3 text-sm font-bold text-white active:bg-amber-700">{okLabel || "Set"}</button>
    </div>
  );
}

// Start / end / length are kept in step: start moves the whole walk, end or length changes its length.
function WalkTimePopup({ start, dur, onSet, onClose }) {
  const [st, setSt] = useState(start);
  const [d, setD] = useState(dur || 0);
  const end = st + d * 60000;
  const setEnd = (hm) => {
    let e = atClock(st, hm);
    if (e < st) e += 86400000; // past midnight
    const st0 = st - (st % 60000); // the start as shown (whole minutes)
    setD(Math.max(1, Math.round((e - st0) / 60000)));
  };
  return (
    <Popup title="Walk time" onClose={onClose}>
      <div className="mb-3 grid grid-cols-2 gap-2.5">
        <label className="flex flex-col gap-1 text-xs font-semibold text-stone-500">Start
          <input type="time" value={hhmm(st)} onChange={(e) => setSt(atClock(st, e.target.value))} className="h-12 rounded-xl border border-stone-300 px-3 text-lg font-semibold text-stone-800 outline-none focus:border-emerald-400" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-stone-500">End
          <input type="time" value={hhmm(end)} onChange={(e) => setEnd(e.target.value)} className="h-12 rounded-xl border border-stone-300 px-3 text-lg font-semibold text-stone-800 outline-none focus:border-emerald-400" />
        </label>
      </div>
      <div className="mb-1.5 text-xs font-semibold text-stone-500">Length</div>
      <div className="mb-3 grid grid-cols-4 gap-2">
        {[10, 15, 20, 30, 45, 60, 75, 90].map((m) => (
          <button key={m} onClick={() => setD(m)} className={"h-11 rounded-xl text-sm font-semibold " + (d === m ? "bg-emerald-500 text-white" : "bg-emerald-50 text-emerald-700")}>{m}</button>
        ))}
      </div>
      <div className="flex items-center overflow-hidden rounded-2xl border-2 border-emerald-500">
        <button onClick={() => setD(Math.max(1, d - 5))} className="h-12 w-14 bg-emerald-50 text-xl font-bold text-emerald-700" aria-label="5 minutes less">−</button>
        <input type="number" inputMode="numeric" value={d || ""} onChange={(e) => setD(Math.max(0, Number(e.target.value) || 0))} aria-label="Minutes" className="w-full min-w-0 flex-1 text-right text-xl font-bold text-stone-800 outline-none" />
        <span className="flex-1 pl-1.5 text-sm font-semibold text-stone-500">min</span>
        <button onClick={() => setD(d + 5)} className="h-12 w-14 bg-emerald-50 text-xl font-bold text-emerald-700" aria-label="5 minutes more">+</button>
      </div>
      <PopupButtons onCancel={onClose} onOk={() => onSet(st, d)} />
    </Popup>
  );
}

function DistancePopup({ dist, onSet, onClose }) {
  const [d, setD] = useState(dist || 0);
  return (
    <Popup title="Distance" onClose={onClose}>
      <div className="mb-3 grid grid-cols-4 gap-2">
        {[[250, "250 m"], [500, "500 m"], [750, "750 m"], [1000, "1 km"], [1500, "1.5 km"], [2000, "2 km"], [3000, "3 km"], [5000, "5 km"]].map(([m, lbl]) => (
          <button key={m} onClick={() => setD(m)} className={"h-11 rounded-xl text-sm font-semibold " + (d === m ? "bg-emerald-500 text-white" : "bg-emerald-50 text-emerald-700")}>{lbl}</button>
        ))}
      </div>
      <div className="flex items-center overflow-hidden rounded-2xl border-2 border-emerald-500">
        <button onClick={() => setD(Math.max(0, d - 100))} className="h-12 w-14 bg-emerald-50 text-xl font-bold text-emerald-700" aria-label="100 metres less">−</button>
        <DistanceInput meters={d} onChange={setD} big />
        <button onClick={() => setD(d + 100)} className="h-12 w-14 bg-emerald-50 text-xl font-bold text-emerald-700" aria-label="100 metres more">+</button>
      </div>
      <PopupButtons onCancel={onClose} onOk={() => onSet(d)} />
    </Popup>
  );
}

// An entry on the walk (tap its pin): type, time (moves the pin), note.
function PinPopup({ event, customTypes, onSave, onDelete, onClose }) {
  const [type, setType] = useState(event.type);
  const [ts, setTs] = useState(event.ts);
  const [note, setNote] = useState(event.note || "");
  const opts = ["pee", "poop", "training", ...customTypes.map((c) => c.id)];
  return (
    <Popup title="Edit entry" onClose={onClose}>
      <div className="mb-3 grid grid-cols-4 gap-1.5">
        {opts.map((t) => {
          const T = resolveType(t, customTypes);
          return (
            <button key={t} onClick={() => setType(t)} className={"flex h-14 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold " + (type === t ? T.btn : "bg-stone-100 text-stone-500")}>
              <span className="text-lg leading-none">{T.glyph}</span><span className="w-full truncate px-1 text-center">{T.full}</span>
            </button>
          );
        })}
      </div>
      <div className="mb-3 flex items-center gap-2.5">
        <span className="w-10 shrink-0 text-sm font-semibold text-stone-500">Time</span>
        <div className="flex flex-1 items-center overflow-hidden rounded-xl border border-stone-300">
          <button onClick={() => setTs(ts - 60000)} className="h-12 w-12 bg-stone-100 text-lg font-bold text-stone-600" aria-label="1 minute earlier">−</button>
          <input type="time" value={hhmm(ts)} onChange={(e) => setTs(atClock(ts, e.target.value))} aria-label="Time" className="w-full min-w-0 flex-1 text-center text-lg font-bold text-stone-800 outline-none" />
          <button onClick={() => setTs(ts + 60000)} className="h-12 w-12 bg-stone-100 text-lg font-bold text-stone-600" aria-label="1 minute later">+</button>
        </div>
      </div>
      <label className="flex flex-col gap-1 text-sm font-semibold text-stone-500">Note
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" className="resize-none rounded-xl border border-stone-300 px-3 py-2 text-base font-normal text-stone-800 outline-none focus:border-amber-400" />
      </label>
      <PopupButtons onCancel={onClose} okLabel="Save" onDelete={onDelete}
        onOk={() => onSave({ type, ts, note: note.trim() ? note.trim() : FieldDelete })} />
    </Popup>
  );
}

function OneOffSheet({ target, onSave, onDelete, onClose }) {
  const isNew = !!target.isNew;
  const [name, setName] = useState(target.label || "");
  const [glyph, setGlyph] = useState(target.glyph || "💊");
  const [color, setColor] = useState(target.color || "sky");
  const [when, setWhen] = useState(toLocalInput(target.ts || Date.now()));
  const save = () => {
    const n = name.trim(); if (!n) return;
    onSave({ id: isNew ? undefined : target.id, ts: fromLocalInput(when), label: n, glyph: glyph || "⭐", color });
  };
  return (
    <Sheet title={isNew ? "Log a one-off" : "Edit one-off"} onClose={onClose}>
      <p className="-mt-2 mb-4 text-xs text-stone-400">A single entry (meds, vet visit, bath…) logged to history — no new button on the dashboard.</p>

      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-400">What happened</label>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Vet visit, Meds, Bath" autoFocus className="mb-3 w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-400" />

      <div className="mb-3 flex items-center gap-2">
        <input value={glyph} onChange={(e) => setGlyph(e.target.value)} maxLength={2} className="w-14 rounded-xl border border-stone-200 bg-white py-2.5 text-center text-xl outline-none focus:border-amber-400" />
        <div className="flex flex-wrap gap-1">
          {EMOJI_SUGGEST.map((em) => (
            <button key={em} onClick={() => setGlyph(em)} className={"rounded-lg px-1.5 py-1 text-lg " + (glyph === em ? "bg-amber-100" : "bg-stone-50")}>{em}</button>
          ))}
        </div>
      </div>

      <div className="mb-4 flex gap-2">
        {SWATCH_KEYS.map((k) => (
          <button key={k} onClick={() => setColor(k)} className={"h-8 w-8 rounded-full " + SWATCHES[k].btn.split(" ")[0] + (color === k ? " ring-2 ring-offset-2 ring-stone-400" : "")} aria-label={k} />
        ))}
      </div>

      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-400">When</label>
      <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="mb-4 w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-400" />

      <div className="flex items-center gap-2">
        <button onClick={save} disabled={!name.trim()} className="flex-1 rounded-xl bg-amber-600 py-3 text-sm font-bold text-white active:bg-amber-700 disabled:opacity-40">{isNew ? "Log it" : "Save changes"}</button>
        {onDelete && <button onClick={onDelete} className="rounded-xl bg-red-50 px-4 py-3 text-red-500 active:bg-red-100" aria-label="Delete">🗑️</button>}
      </div>
    </Sheet>
  );
}

function BagsSheet({ left, used, size, started, startedTs, onStart, onAdjust, onClose }) {
  const [confirmNew, setConfirmNew] = useState(false);
  const tone = left === null ? "text-stone-400" : left <= BAG_LOW ? "text-red-600" : "text-emerald-600";
  return (
    <Sheet title="Poop bags" onClose={onClose}>
      {started ? (
        <>
          <div className="mb-4 rounded-2xl bg-stone-50 py-5 text-center">
            <div className={"text-5xl font-extrabold tabular-nums " + tone}>{left}</div>
            <div className="mt-1 text-sm font-semibold text-stone-500">
              {left === 1 ? "bag left" : "bags left"} of {size}
            </div>
            <div className="mt-1 text-xs text-stone-400">
              {used} used since {new Date(startedTs).toLocaleDateString([], { day: "2-digit", month: "short", year: "numeric" })}
            </div>
          </div>

          <div className="mb-4">
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-400">Correct the count</div>
            <div className="flex gap-2">
              <button onClick={() => onAdjust(-1)} className="flex-1 rounded-xl bg-stone-100 py-3 text-sm font-semibold text-stone-600 active:bg-stone-200">−1 used a bag</button>
              <button onClick={() => onAdjust(1)} className="flex-1 rounded-xl bg-stone-100 py-3 text-sm font-semibold text-stone-600 active:bg-stone-200">+1 put one back</button>
            </div>
            <p className="mt-1.5 text-xs text-stone-400">Outside poos count down automatically — including ones logged on the watch. Use these only for the odd extra bag or a double-bagged poo.</p>
          </div>

          {confirmNew ? (
            <div className="rounded-xl bg-amber-50 p-3">
              <p className="mb-2 text-sm font-semibold text-amber-900">Start a fresh roll of {size}?</p>
              <div className="flex gap-2">
                <button onClick={() => { onStart(size); setConfirmNew(false); onClose(); }} className="flex-1 rounded-lg bg-amber-600 py-2.5 text-sm font-bold text-white active:bg-amber-700">Yes, new roll</button>
                <button onClick={() => setConfirmNew(false)} className="flex-1 rounded-lg bg-white py-2.5 text-sm font-semibold text-stone-500 active:bg-stone-100">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirmNew(true)} className="w-full rounded-xl bg-amber-600 py-3 text-sm font-bold text-white active:bg-amber-700">🛍️ Opened a new roll</button>
          )}
        </>
      ) : (
        <>
          <p className="mb-3 text-sm text-stone-600">Start a roll and every outside poo counts one bag down — from the app or the watch.</p>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-400">Roll size</div>
          <div className="flex gap-2">
            {BAG_ROLL_SIZES.map((n) => (
              <button key={n} onClick={() => { onStart(n); onClose(); }}
                className="flex-1 rounded-xl bg-amber-600 py-4 text-base font-bold text-white active:bg-amber-700">
                Start {n}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-stone-400">You can change the roll size later in ⚙️ Settings.</p>
        </>
      )}
    </Sheet>
  );
}

function SettingsSheet({ family, customTypes, onRemoveCustom, onExport, onLeave, bagSize, onSetBagSize, tabs, onSetTabs, onClose }) {
  const toggleTab = (id) => {
    if (id === "log") return;
    if (tabs.includes(id)) { if (tabs.length > 2) onSetTabs(tabs.filter((t) => t !== id)); }
    else if (tabs.length < 4) onSetTabs(ALL_TABS.map(([t]) => t).filter((t) => t === id || tabs.includes(t)));
  };
  const [copied, setCopied] = useState(false);
  const copy = () => { if (NATIVE) NATIVE.copy(family); else if (navigator.clipboard) navigator.clipboard.writeText(family); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  return (
    <Sheet title="Settings" onClose={onClose}>
      <div className="mb-4">
        <div className="text-xs font-semibold uppercase tracking-wide text-stone-400">Family code</div>
        <div className="mt-1 flex items-center gap-2">
          <code className="flex-1 rounded-lg bg-stone-100 px-3 py-2 text-sm font-bold text-stone-700">{family}</code>
          <button onClick={copy} className="rounded-lg bg-amber-100 px-3 py-2 text-xs font-semibold text-amber-700 active:bg-amber-200">{copied ? "Copied" : "Copy"}</button>
        </div>
        <p className="mt-1.5 text-xs text-stone-400">Share this code so others join the same log.</p>
      </div>

      {customTypes && customTypes.length > 0 && (
        <div className="mb-4">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-400">Dashboard buttons</div>
          <div className="space-y-1.5">
            {customTypes.map((c) => (
              <div key={c.id} className="flex items-center gap-2 rounded-xl bg-stone-50 px-3 py-2">
                <span className="text-lg">{c.glyph}</span>
                <span className="flex-1 text-sm font-semibold text-stone-700">{c.name}</span>
                <button onClick={() => onRemoveCustom(c.id)} className="text-xs text-stone-400 active:text-red-500">remove</button>
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-stone-400">Removing a button keeps its past entries in history.</p>
        </div>
      )}

      <div className="mb-4">
        <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-400">Poop bag roll size</div>
        <div className="flex gap-2">
          {BAG_ROLL_SIZES.map((n) => (
            <button key={n} onClick={() => onSetBagSize(n)}
              className={"flex-1 rounded-xl border py-3 text-sm font-bold " + (bagSize === n
                ? "border-amber-300 bg-amber-50 text-amber-700"
                : "border-stone-200 bg-white text-stone-500 active:bg-stone-50")}>
              {n} bags
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-stone-400">Applies to the current roll too, so you can fix it if you picked the wrong size.</p>
      </div>

      <div className="mb-4">
        <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-400">Tabs at the top (this device)</div>
        <div className="flex flex-wrap gap-1.5">
          {ALL_TABS.map(([id, lbl]) => {
            const on = tabs.includes(id);
            const locked = id === "log" || (on && tabs.length <= 2) || (!on && tabs.length >= 4);
            return (
              <button key={id} onClick={() => toggleTab(id)}
                className={"rounded-full border px-3 py-1.5 text-xs font-semibold " + (on
                  ? "border-amber-300 bg-amber-50 text-amber-700" : "border-stone-200 bg-white text-stone-500") + (locked ? " opacity-60" : "")}>
                {on ? "✓ " : ""}{lbl}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-xs text-stone-400">Pick 2–4. Log is always there.</p>
      </div>

      {NATIVE && (
        <div className="mb-4">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-400">Walk route & Strava</div>
          <button onClick={() => NATIVE.openSettings()}
            className="w-full rounded-xl border border-emerald-300 bg-emerald-50 py-3 text-sm font-bold text-emerald-700 active:bg-emerald-100">
            🛰️ Walk recording & Strava
          </button>
          <p className="mt-1.5 text-xs text-stone-400">Walks you start on this phone record the GPS route. Connect Strava there to upload them.</p>
        </div>
      )}

      <button onClick={onExport} className="mb-2 w-full rounded-xl bg-stone-100 py-3 text-sm font-semibold text-stone-600 active:bg-stone-200">⬇️ Export data (JSON backup)</button>
      <p className="mb-4 text-xs text-stone-400">Saves a file with the full log to this device. Do it now and then whenever you want a snapshot.</p>

      <button onClick={onLeave} className="w-full rounded-xl bg-stone-100 py-3 text-sm font-semibold text-stone-600 active:bg-stone-200">Switch family / sign out of this log</button>

      <div className="mt-4 text-center text-[11px] font-medium text-stone-400">🐾 Puppy Log <b className="text-stone-500">v{APP_VERSION}</b> · {APP_BUILD}{NATIVE && NATIVE.appVersion ? <span> · Android app <b className="text-stone-500">{NATIVE.appVersion()}</b></span> : null}</div>
    </Sheet>
  );
}

function WhoPicker({ onPick, initial }) {
  const [val, setVal] = useState(initial || "");
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {["Mum", "Dad", "Me"].map((n) => (
        <button key={n} onClick={() => onPick(n)} className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-amber-700 shadow-sm active:bg-amber-50">{n}</button>
      ))}
      <input value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onPick(val)} placeholder="or your name" className="w-24 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs outline-none focus:border-amber-400" />
      {val.trim() && <button onClick={() => onPick(val)} className="rounded-full bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white active:bg-amber-700">Set</button>}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
