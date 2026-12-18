// Pure canvas logic: tile kinds, placement, saved layout and view math.
// Nothing here touches the DOM, so the browser page and the tests share it.

export const TILE = Object.freeze({w: 264, h: 248, gap: 40});
export const ZOOM = Object.freeze({min: 0.2, max: 2.5});
const SPAN = 1e6;
const MAX_SAVED = 512;

// The only artwork the page may load. Every key is a tile kind.
export const ART = Object.freeze({
  dev: "art/dev.svg", conversation: "art/conversation.svg", inbox: "art/inbox.svg", surface: "art/surface.svg", accounts: "art/accounts.svg", loops: "art/loops.svg",
  mosaic: "art/mosaic.svg", app: "art/app.svg", service: "art/service.svg", link: "art/link.svg",
});

const NAMED = [
  ["dev", /^(?:dev|devs|develop|developer|development|workbench)$/],
  ["inbox", /^inbox$/],
  ["surface", /^surface$/],
  ["conversation", /^(?:agent|agents|lash|conversation)$/],
  ["accounts", /^(?:account|accounts|identity|identities)$/],
  ["loops", /^(?:loop|loops)$/],
  ["mosaic", /^mosaic$/],
];

function words(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase()
    .replace(/([a-z])([0-9])|([0-9])([a-z])/g, "$1$3 $2$4").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// An operator icon wins. Otherwise the first named family with a matching word.
export function kindOf(row) {
  if (typeof row.icon === "string" && NAMED.some(([kind]) => kind === row.icon)) return row.icon;
  const tokens = words(row.name);
  for (const [kind, pattern] of NAMED) if (tokens.some(token => pattern.test(token))) return kind;
  return row.type === "Services" ? "service" : row.type === "Installed" ? "app" : "link";
}

const ORDER = {Linked: 0, Installed: 1, Services: 2};
function ordered(rows) {
  return [...rows].sort((a, b) => (ORDER[a.type] ?? 3) - (ORDER[b.type] ?? 3) ||
    a.name.localeCompare(b.name, undefined, {sensitivity: "base", numeric: true}) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function columns(count, aspect = 16 / 10) {
  if (count <= 1) return 1;
  const ratio = (TILE.h + TILE.gap) / (TILE.w + TILE.gap);
  return Math.max(1, Math.min(count, Math.round(Math.sqrt(count * aspect * ratio))));
}

function slot(index, cols) {
  return {x: (index % cols) * (TILE.w + TILE.gap), y: Math.floor(index / cols) * (TILE.h + TILE.gap)};
}

// Lay every row out from scratch, operator links first, then apps, then services.
export function arrange(rows, aspect) {
  const cols = columns(rows.length, aspect);
  return new Map(ordered(rows).map((row, i) => [row.id, slot(i, cols)]));
}

function overlaps(a, b) {
  return Math.abs(a.x - b.x) < TILE.w + TILE.gap / 2 && Math.abs(a.y - b.y) < TILE.h + TILE.gap / 2;
}

// Keep saved positions and put each new row in the first grid slot that is still free.
export function place(rows, saved, aspect) {
  const result = new Map(), taken = [], fresh = [];
  for (const row of ordered(rows)) {
    const at = saved.get(row.id);
    if (at) { result.set(row.id, at); taken.push(at); } else fresh.push(row);
  }
  const cols = columns(rows.length, aspect);
  let index = 0;
  for (const row of fresh) {
    let at;
    do at = slot(index++, cols); while (taken.some(other => overlaps(at, other)));
    result.set(row.id, at);
    taken.push(at);
  }
  return result;
}

export function bounds(points) {
  if (!points.length) return null;
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {x, y, w: Math.max(...xs) + TILE.w - x, h: Math.max(...ys) + TILE.h - y};
}

export const clampZoom = z => Math.min(ZOOM.max, Math.max(ZOOM.min, z));

// Centre the points in the visible area {x, y, w, h} without ever enlarging past natural size.
export function fit(points, area, pad = 48) {
  const box = bounds(points);
  if (!box || area.w <= 0 || area.h <= 0) return {x: area.x + area.w / 2, y: area.y + area.h / 2, z: 1};
  const z = clampZoom(Math.min(1, (area.w - pad * 2) / box.w, (area.h - pad * 2) / box.h));
  return {x: area.x + area.w / 2 - (box.x + box.w / 2) * z, y: area.y + area.h / 2 - (box.y + box.h / 2) * z, z};
}

// Scale around a screen point so the world point under it stays put.
export function zoomAt(view, factor, px, py) {
  const z = clampZoom(view.z * factor);
  const k = z / view.z;
  return {x: px - (px - view.x) * k, y: py - (py - view.y) * k, z};
}

// Centre one tile in the area, shrinking only if the tile would not fit at the current zoom.
export function centreOn(view, point, area, pad = 16) {
  const z = clampZoom(Math.min(view.z, (area.w - pad * 2) / TILE.w, (area.h - pad * 2) / TILE.h));
  return {x: area.x + area.w / 2 - (point.x + TILE.w / 2) * z, y: area.y + area.h / 2 - (point.y + TILE.h / 2) * z, z};
}

const finite = (value, limit) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

// Accept only numbers from storage. Anything else is dropped, never repaired into a string.
export function readLayout(text) {
  const items = new Map();
  let view = null, data;
  try { data = JSON.parse(text); } catch { return {view, items}; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {view, items};
  const v = data.view;
  if (v && typeof v === "object" && finite(v.x, SPAN) && finite(v.y, SPAN) && finite(v.z, ZOOM.max) && v.z >= ZOOM.min) {
    view = {x: v.x, y: v.y, z: v.z};
  }
  if (data.items && typeof data.items === "object" && !Array.isArray(data.items)) {
    for (const [id, at] of Object.entries(data.items)) {
      if (items.size >= MAX_SAVED) break;
      if (id.length > 4096 || !at || typeof at !== "object" || !finite(at.x, SPAN) || !finite(at.y, SPAN)) continue;
      items.set(id, {x: Math.round(at.x), y: Math.round(at.y)});
    }
  }
  return {view, items};
}

export function writeLayout(view, items) {
  const out = Object.create(null);
  for (const [id, at] of [...items].slice(-MAX_SAVED)) {
    if (finite(at.x, SPAN) && finite(at.y, SPAN)) out[id] = {x: Math.round(at.x), y: Math.round(at.y)};
  }
  const z = clampZoom(view.z);
  return JSON.stringify({view: {x: Math.round(view.x), y: Math.round(view.y), z: Math.round(z * 1000) / 1000}, items: out});
}
