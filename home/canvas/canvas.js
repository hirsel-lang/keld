import {catalog, matching, unavailableReason} from "../catalog.js";
import {ART, TILE, arrange, centreOn, clampZoom, fit, kindOf, place, readLayout, writeLayout, zoomAt} from "./model.js";

const STORE = "keld.canvas";
const byId = id => document.getElementById(id);
const viewport = byId("viewport"), world = byId("world"), inspector = byId("inspector");
const search = byId("search"), refresh = byId("refresh"), state = byId("state");
const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

let rows = [], online = false, available = false, selected = null, touched = false, sequence = 0;
let view = {x: 0, y: 0, z: 1}, positions = new Map(), flight = 0, saveTimer = 0;
const tiles = new Map();
const saved = (() => {
  try {
    const current = localStorage.getItem(STORE);
    if (current !== null) return readLayout(current);
    const previous = readLayout(localStorage.getItem("hirsel-os.canvas"));
    for (const app of ["conversation", "inbox", "surface"]) {
      const at = previous.items.get(`link/https://${app}.os.test/`);
      const id = `link/https://${app}.keld.test/`;
      if (at && !previous.items.has(id)) previous.items.set(id, at);
    }
    return previous;
  } catch { return readLayout(null); }
})();
if (saved.view) { view = saved.view; touched = true; }

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function art(kind, className) {
  const img = el("img", className);
  img.src = ART[kind];
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  return img;
}
function openLink(item, label, className) {
  const a = el("a", className, label);
  a.href = item.view;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.draggable = false;
  a.append(el("span", "arrow", "↗"));
  return a;
}
const host = raw => { try { return new URL(raw).host; } catch { return ""; } };
const size = () => [viewport.clientWidth, viewport.clientHeight];

function eyebrow(item) {
  return item.type === "Linked" ? "Linked view" : item.type === "Installed" ? "Installed app" : "Service";
}
function status(item) {
  if (item.type === "Linked") return [item.access || "Opens in a new tab", "link"];
  if (item.type === "Services") return !item.birth ? ["Not provisioned", "idle"] :
    item.remoteLocal ? ["Local to the Hub", "local"] : ["Provisioned", "ok"];
  return item.remoteLocal ? ["Local to the Hub", "local"] : ["Site access unavailable", "local"];
}

// ---------- view ----------

function paint() {
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
  const step = 28 * view.z;
  viewport.style.backgroundSize = `${step}px ${step}px`;
  viewport.style.backgroundPosition = `${view.x}px ${view.y}px`;
  viewport.classList.toggle("far", view.z < 0.48);
  byId("zoom-level").textContent = Math.round(view.z * 100) + "%";
}
function setView(next, remember = true) {
  cancelAnimationFrame(flight);
  view = {x: next.x, y: next.y, z: clampZoom(next.z)};
  paint();
  if (remember) { touched = true; persist(); }
}
function fly(target) {
  cancelAnimationFrame(flight);
  if (reduced) return setView(target);
  const from = view, start = performance.now(), span = 380;
  const step = now => {
    const t = Math.min(1, (now - start) / span), e = 1 - Math.pow(1 - t, 3);
    view = {x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, z: from.z + (target.z - from.z) * e};
    paint();
    if (t < 1) flight = requestAnimationFrame(step); else { touched = true; persist(); }
  };
  flight = requestAnimationFrame(step);
}
// The part of the viewport not covered by the bar, the dock or the inspector.
function area() {
  const [w, h] = size();
  const bar = document.querySelector(".bar").getBoundingClientRect();
  const dock = document.querySelector(".dock").getBoundingClientRect();
  const top = bar.bottom > 0 ? bar.bottom + 8 : 0;
  let right = w, bottom = dock.height ? Math.min(h, dock.top - 8) : h;
  if (!inspector.hidden) {
    const sheet = inspector.getBoundingClientRect();
    if (w > 760) right = Math.min(right, sheet.left - 12); else if (sheet.height) bottom = Math.min(bottom, sheet.top - 8);
  }
  return {x: 0, y: top, w: Math.max(0, right), h: Math.max(0, bottom - top)};
}
function fitAll(animate = true) {
  const box = area();
  const target = fit(rows.map(r => positions.get(r.id)), box, box.w < 600 ? 20 : 56);
  if (animate) fly(target); else setView(target, false);
}
function zoomBy(factor) {
  const box = area();
  fly(zoomAt(view, factor, box.x + box.w / 2, box.y + box.h / 2));
}
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, writeLayout(view, saved.items)); } catch { /* Storage is optional. */ }
  }, 150);
}

// ---------- tiles ----------

function move(id, at) {
  positions.set(id, at);
  const tile = tiles.get(id);
  if (tile) tile.style.transform = `translate(${at.x}px, ${at.y}px)`;
}
function tile(item) {
  const kind = kindOf(item);
  const node = el("article", "tile");
  node.dataset.id = item.id;
  node.dataset.kind = kind;
  node.dataset.type = item.type;
  node.tabIndex = 0;
  node.setAttribute("aria-roledescription", "app tile");
  node.setAttribute("aria-label", item.name + ", " + eyebrow(item).toLowerCase());
  const plate = el("div", "plate");
  plate.append(art(kind));
  const body = el("div", "body");
  const name = el("h3", "", item.name);
  name.dir = "auto";
  name.title = item.name;
  const where = host(item.view || item.endpoint || "") || (item.birth ? "No browser view" : "No address");
  const [label, tone] = status(item);
  const badge = el("span", "badge", label);
  badge.dataset.tone = tone;
  const foot = el("div", "foot");
  foot.append(badge);
  if (item.view) foot.append(openLink(item, "Open", "go"));
  body.append(el("span", "eyebrow", eyebrow(item)), name, el("p", "where", where), foot);
  node.append(plate, body);
  return node;
}
// Keep document order equal to reading order so Tab walks the canvas row by row.
function reorder() {
  const order = [...tiles].sort(([a], [b]) => {
    const p = positions.get(a), q = positions.get(b);
    return Math.round(p.y / (TILE.h / 2)) - Math.round(q.y / (TILE.h / 2)) || p.x - q.x;
  }).map(([, node]) => node);
  if (order.some((node, i) => world.children[i] !== node)) world.append(...order);
}
function render() {
  tiles.clear();
  const nodes = rows.map(item => {
    const node = tile(item);
    tiles.set(item.id, node);
    return node;
  });
  world.replaceChildren(...nodes);
  for (const item of rows) move(item.id, positions.get(item.id));
  reorder();
  if (selected && !tiles.has(selected)) select(null);
  else if (selected) select(selected, false);
  highlight();
  const empty = byId("empty");
  empty.hidden = rows.length > 0;
  empty.textContent = !available ? "Cannot load the catalog. Refresh to check again." :
    !online ? "The Hub could not be reached and no linked views are configured." : "No apps installed on this Hub yet.";
}
function highlight() {
  const query = search.value.trim();
  const hits = new Set(query ? matching(rows, "All", query).map(r => r.id) : rows.map(r => r.id));
  for (const [id, node] of tiles) node.classList.toggle("dim", Boolean(query) && !hits.has(id));
  viewport.classList.toggle("searching", Boolean(query));
  return rows.filter(r => hits.has(r.id));
}

// ---------- inspector ----------

function select(id, reveal = true) {
  selected = id;
  for (const [key, node] of tiles) node.classList.toggle("selected", key === id);
  const item = rows.find(r => r.id === id);
  inspector.replaceChildren();
  inspector.hidden = !item;
  document.body.classList.toggle("inspecting", Boolean(item));
  if (!item) return;
  const kind = kindOf(item);
  const head = el("div", "head");
  head.dataset.kind = kind;
  head.append(art(kind));
  const close = el("button", "close tool", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close details");
  close.addEventListener("click", () => { const node = tiles.get(selected); select(null); node?.focus(); });
  head.append(close);
  const body = el("div", "details");
  const title = el("h2", "", item.name);
  title.dir = "auto";
  body.append(el("div", "eyebrow", eyebrow(item)), title);
  if (item.description) { const p = el("p", "summary", item.description); p.dir = "auto"; body.append(p); }
  const facts = el("dl");
  for (const [label, value] of [
    ["Access", item.access], ["Address", item.view && host(item.view)], ["Instance", item.birth],
    ["Activation", item.activation], ["Endpoint", item.endpoint], ["Key", item.key],
  ]) if (value) facts.append(el("dt", "", label), el("dd", "", value));
  if (facts.childElementCount) body.append(facts);
  if (item.view) {
    const actions = el("div", "actions");
    const copy = el("button", "copy", "Copy link");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(item.view); copy.textContent = "Copied"; }
      catch { copy.textContent = "Copy failed"; }
      setTimeout(() => { copy.textContent = "Copy link"; }, 1600);
    });
    actions.append(openLink(item, "Open " + item.name, "open"), copy);
    body.append(actions);
  } else {
    body.append(el("p", "explain", unavailableReason(item)));
  }
  inspector.append(head, body);
  if (reveal) reveal_(id);
}
// Pan only when the tile is hidden behind the edges or the inspector.
function reveal_(id) {
  const at = positions.get(id);
  if (!at) return;
  const box = area();
  if (box.w <= 0 || box.h <= 0) return;
  const left = view.x + at.x * view.z, top = view.y + at.y * view.z;
  const right = left + TILE.w * view.z, base = top + TILE.h * view.z;
  if (left >= box.x + 8 && top >= box.y && right <= box.x + box.w - 8 && base <= box.y + box.h) return;
  fly(centreOn(view, at, box));
}

// ---------- catalog ----------

async function load(quiet = false) {
  if (refresh.disabled) return;
  refresh.disabled = true;
  const ticket = ++sequence;
  if (!quiet) {
    state.textContent = "Checking Hub";
    delete state.dataset.live;
  }
  let next = [], reachable = false, readable = false;
  try {
    const reply = await fetch("../catalog.json", {cache: "no-store", signal: AbortSignal.timeout(15000)});
    if (!reply.ok) throw new Error("Catalog unavailable");
    const data = await reply.json();
    next = catalog(data, location);
    readable = true;
    reachable = data.hub !== null;
  } catch {
    // Remove every old launch target when the inventory cannot be checked.
    next = [];
  } finally {
    refresh.disabled = false;
  }
  if (ticket !== sequence) return;
  state.title = "Last checked " + new Date().toLocaleTimeString();
  if (quiet && available === readable && online === reachable && JSON.stringify(next) === JSON.stringify(rows)) return;
  if (gesture) {
    // A changed catalog may have removed the tile under the pointer.
    pointers.clear();
    gesture = null;
    viewport.classList.remove("dragging", "panning");
  }
  rows = next; available = readable; online = reachable;
  if (online) {
    // A complete read is authoritative: forget layout for items that no longer exist.
    const live = new Set(rows.map(r => r.id));
    for (const id of [...saved.items.keys()]) if (!live.has(id)) saved.items.delete(id);
  }
  const box = area();
  positions = place(rows, saved.items, box.w && box.h ? box.w / box.h : undefined);
  for (const [id, at] of positions) saved.items.set(id, at);
  const error = byId("error");
  error.hidden = online;
  error.textContent = online ? "" : available ? "Hub inventory unavailable. Showing linked views only." :
    "Catalog unavailable. Refresh to check again.";
  state.dataset.live = online ? "yes" : "no";
  state.textContent = online ? "Hub connected" : "Hub unavailable";
  render();
  if (!touched) fitAll(false);
  if (online) persist();
}

// ---------- pointer: drag tiles, pan, pinch ----------

const pointers = new Map();
let gesture = null;

function local(event) {
  const box = viewport.getBoundingClientRect();
  return {x: event.clientX - box.left, y: event.clientY - box.top};
}
function pinchStart() {
  const [a, b] = [...pointers.values()];
  return {kind: "pinch", dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}, view};
}
viewport.addEventListener("pointerdown", event => {
  if (event.button !== 0 && event.pointerType === "mouse") return;
  if (event.target.closest("a, button")) return;
  pointers.set(event.pointerId, local(event));
  try { viewport.setPointerCapture(event.pointerId); } catch { /* Capture is best effort. */ }
  cancelAnimationFrame(flight);
  if (pointers.size === 2) {
    if (gesture?.kind === "drag") gesture.node.classList.remove("lifting");
    gesture = pinchStart();
    return;
  }
  if (pointers.size > 2) return;
  const node = event.target.closest(".tile");
  const p = pointers.get(event.pointerId);
  gesture = node ? {kind: "drag", node, id: node.dataset.id, start: p, origin: positions.get(node.dataset.id), moved: false}
    : {kind: "pan", start: p, view, moved: false};
});
viewport.addEventListener("pointermove", event => {
  if (!pointers.has(event.pointerId) || !gesture) return;
  const p = local(event);
  pointers.set(event.pointerId, p);
  if (gesture.kind === "pinch" && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const mid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
    const factor = Math.hypot(a.x - b.x, a.y - b.y) / gesture.dist;
    const scaled = zoomAt(gesture.view, factor, gesture.mid.x, gesture.mid.y);
    setView({x: scaled.x + mid.x - gesture.mid.x, y: scaled.y + mid.y - gesture.mid.y, z: scaled.z}, false);
    return;
  }
  const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
  if (!gesture.moved) {
    gesture.moved = true;
    viewport.classList.add(gesture.kind === "drag" ? "dragging" : "panning");
    if (gesture.kind === "drag") gesture.node.classList.add("lifting");
  }
  if (gesture.kind === "drag") move(gesture.id, {x: gesture.origin.x + dx / view.z, y: gesture.origin.y + dy / view.z});
  else setView({x: gesture.view.x + dx, y: gesture.view.y + dy, z: view.z}, false);
});
function release(event) {
  if (!pointers.delete(event.pointerId)) return;
  const done = gesture;
  if (done?.kind === "pinch") {
    // Lifting one finger of a pinch continues as a pan with the other.
    if (pointers.size === 1) gesture = {kind: "pan", start: [...pointers.values()][0], view, moved: true};
    else gesture = null;
    touched = true; persist();
    return;
  }
  gesture = null;
  viewport.classList.remove("dragging", "panning");
  if (!done) return;
  if (done.kind === "drag") {
    done.node.classList.remove("lifting");
    if (done.moved && event.type !== "pointercancel") {
      const at = positions.get(done.id), snapped = {x: Math.round(at.x / 8) * 8, y: Math.round(at.y / 8) * 8};
      move(done.id, snapped);
      saved.items.set(done.id, snapped);
      reorder();
      persist();
    } else if (done.moved) move(done.id, done.origin);
    else select(done.id);
  } else if (done.moved) { touched = true; persist(); }
  else if (event.type !== "pointercancel") select(null);
}
viewport.addEventListener("pointerup", release);
viewport.addEventListener("pointercancel", release);
viewport.addEventListener("wheel", event => {
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
  const dx = event.deltaX * unit, dy = event.deltaY * unit;
  if (event.ctrlKey || event.metaKey) {
    const p = local(event);
    setView(zoomAt(view, Math.exp(-dy * 0.0075), p.x, p.y));
  } else setView({x: view.x - dx, y: view.y - dy, z: view.z});
}, {passive: false});
viewport.addEventListener("dblclick", event => {
  if (event.target.closest(".tile, a, button")) return;
  const p = local(event);
  fly(zoomAt(view, event.shiftKey ? 1 / 1.6 : 1.6, p.x, p.y));
});

// ---------- keyboard ----------

function toggleKeys(open = byId("keys").hidden) {
  byId("keys").hidden = !open;
  byId("help").setAttribute("aria-expanded", String(open));
}
function arrangeAll() {
  const box = area();
  const layout = arrange(rows, box.w && box.h ? box.w / box.h : undefined);
  world.classList.add("settling");
  for (const [id, at] of layout) { move(id, at); saved.items.set(id, at); }
  reorder();
  setTimeout(() => world.classList.remove("settling"), 450);
  fitAll();
}
viewport.addEventListener("keydown", event => {
  if (event.target.classList?.contains("tile") && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    select(event.target.dataset.id);
  }
});
viewport.addEventListener("focusin", event => {
  const node = event.target.closest?.(".tile");
  if (node && !gesture) reveal_(node.dataset.id);
});
document.addEventListener("keydown", event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const typing = event.target === search;
  if (event.key === "Escape") {
    if (!byId("keys").hidden) toggleKeys(false);
    else if (typing && search.value) { search.value = ""; highlight(); }
    else if (selected) { const node = tiles.get(selected); select(null); node?.focus(); }
    else if (typing) viewport.focus();
    return;
  }
  if (typing || event.target.closest?.("#inspector, #keys") && event.key !== "?") return;
  const focused = event.target.closest?.(".tile");
  const pan = {ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]}[event.key];
  if (pan && event.shiftKey && (focused || selected)) {
    const id = focused?.dataset.id || selected, at = positions.get(id);
    const next = {x: at.x - pan[0] * 24, y: at.y - pan[1] * 24};
    move(id, next); saved.items.set(id, next); persist(); reveal_(id);
  } else if (pan) setView({x: view.x + pan[0] * 96, y: view.y + pan[1] * 96, z: view.z});
  else if (event.key === "/") search.focus();
  else if (event.key === "?") toggleKeys();
  else if (event.key === "+" || event.key === "=") zoomBy(1.25);
  else if (event.key === "-" || event.key === "_") zoomBy(0.8);
  else if (event.key === "0") fitAll();
  else if (event.key === "1") zoomBy(1 / view.z);
  else if (event.key === "A" && event.shiftKey) arrangeAll();
  else if (event.key.toLowerCase() === "o") {
    const id = focused?.dataset.id || selected;
    tiles.get(id)?.querySelector("a.go")?.click();
  } else return;
  event.preventDefault();
});

search.addEventListener("input", () => {
  const hits = highlight();
  if (hits.length === 1) select(hits[0].id);
});
search.addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const hits = highlight();
  if (!hits.length) return;
  const at = rows.indexOf(rows.find(r => r.id === selected));
  const next = hits.find(r => rows.indexOf(r) > at) || hits[0];
  select(next.id);
  fly(centreOn({...view, z: Math.max(view.z, 0.8)}, positions.get(next.id), area()));
});

refresh.addEventListener("click", () => load());
function sync() {
  if (!document.hidden && !gesture) load(true);
}
document.addEventListener("visibilitychange", sync);
addEventListener("pageshow", event => { if (event.persisted) sync(); });
const updates = window.setInterval(sync, 30000);
addEventListener("pagehide", event => {
  if (!event.persisted) window.clearInterval(updates);
});
byId("zoom-in").addEventListener("click", () => zoomBy(1.25));
byId("zoom-out").addEventListener("click", () => zoomBy(0.8));
byId("zoom-level").addEventListener("click", () => zoomBy(1 / view.z));
byId("fit").addEventListener("click", () => fitAll());
byId("arrange").addEventListener("click", arrangeAll);
byId("help").addEventListener("click", () => toggleKeys());
addEventListener("resize", () => { if (!touched) fitAll(false); });

paint();
load();
