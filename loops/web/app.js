// Loops UI: one state object, one render, DOM built only with safe APIs (no innerHTML).
import * as M from "./model.js";
import * as L from "./library.js";
import {Engine, renderWav} from "./sound.js";

const $ = id => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let storage;
try { storage = window.localStorage; } catch { storage = null; }
const store = storage ?? {getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() {}};

const loaded = L.load(store);
const state = {
  ws: L.loadDraft(store) ?? M.workspace(),
  lib: loaded.library,
  blocked: !!loaded.blocked,
  h: M.history(),
  lastEdit: {kind: null, at: 0},
  cursor: {track: 0, step: 0},
  playing: false,
  shownStep: null,
  confirmDelete: null,
  openHistory: null,
};
const engine = new Engine(() => M.current(state.ws));

// ---------- state changes ----------

function commit(next, kind = "edit") {
  if (next === state.ws) return false;
  const now = performance.now();
  // Continuous gestures (a slider drag, a pitch drag) coalesce into one undo step.
  const merge = kind !== "edit" && kind === state.lastEdit.kind && now - state.lastEdit.at < 900;
  if (!merge) state.h = M.record(state.h, state.ws);
  state.lastEdit = {kind, at: now};
  state.ws = next;
  scheduleDraft();
  render();
  return true;
}
const editPattern = (fn, kind) => commit(M.edit(state.ws, fn), kind);

let draftTimer = 0;
function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => L.saveDraft(store, state.ws), 250);
}

function undo() {
  const r = M.undo(state.h, state.ws);
  if (!r) return;
  state.h = r.h; state.ws = r.ws; state.lastEdit = {kind: null, at: 0};
  scheduleDraft(); render(); toast("Undone");
}
function redo() {
  const r = M.redo(state.h, state.ws);
  if (!r) return;
  state.h = r.h; state.ws = r.ws; state.lastEdit = {kind: null, at: 0};
  scheduleDraft(); render(); toast("Redone");
}

// ---------- the step grid ----------

const grid = $("grid");
const cells = [];  // cells[track][step] -> button
const heads = [];
function buildGrid() {
  M.TRACKS.forEach((t, r) => {
    const row = document.createElement("div");
    row.className = "row " + t.kind;
    row.dataset.track = t.id;
    row.setAttribute("role", "row");
    row.setAttribute("aria-rowindex", String(r + 1));
    const head = document.createElement("button");
    head.type = "button";
    head.className = "head";
    head.setAttribute("role", "rowheader");
    head.setAttribute("aria-pressed", "false");
    head.setAttribute("aria-label", `${t.name}: mute`);
    head.title = "Mute " + t.name;
    const dot = document.createElement("i");
    const name = document.createElement("span");
    name.textContent = t.name;
    head.append(dot, name);
    head.addEventListener("click", () => {
      engine.muted.has(t.id) ? engine.muted.delete(t.id) : engine.muted.add(t.id);
      render();
    });
    heads.push(head);
    row.append(head);
    cells[r] = [];
    for (let s = 0; s < M.STEPS; s++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cell";
      b.tabIndex = -1;
      b.dataset.r = String(r);
      b.dataset.s = String(s);
      b.setAttribute("role", "gridcell");
      b.setAttribute("aria-colindex", String(s + 2));
      if (s % 4 === 0) b.classList.add("beat");
      const pip = document.createElement("span");
      pip.className = "pip";
      const label = document.createElement("span");
      label.className = "note";
      b.append(pip, label);
      cells[r][s] = b;
      row.append(b);
    }
    grid.append(row);
  });
}

function cellLabel(t, s, cell, p) {
  const base = `${t.name}, step ${s + 1}`;
  if (!cell) return base + ", off";
  const note = t.kind === "tone" ? ", " + M.noteName(p, cell.note, M.OCTAVE[t.id]) : "";
  return base + ", on" + note + (cell.accent ? ", accent" : "");
}

function focusCell(r, s, focus = true) {
  r = (r + M.TRACKS.length) % M.TRACKS.length;
  s = (s + M.STEPS) % M.STEPS;
  cells[state.cursor.track][state.cursor.step].tabIndex = -1;
  state.cursor = {track: r, step: s};
  const b = cells[r][s];
  b.tabIndex = 0;
  if (focus) b.focus();
  renderInspector();
}

const cellOf = el => el?.closest?.(".cell");
const trackAt = r => M.TRACKS[r].id;

grid.addEventListener("keydown", e => {
  const b = cellOf(e.target);
  if (!b) return;
  const r = +b.dataset.r, s = +b.dataset.s, id = trackAt(r);
  const k = e.key;
  if (k === "ArrowUp" && e.shiftKey) editPattern(p => M.nudgeNote(p, id, s, 1), "pitch");
  else if (k === "ArrowDown" && e.shiftKey) editPattern(p => M.nudgeNote(p, id, s, -1), "pitch");
  else if (k === "ArrowRight") focusCell(r, s + 1);
  else if (k === "ArrowLeft") focusCell(r, s - 1);
  else if (k === "ArrowDown") focusCell(r + 1, s);
  else if (k === "ArrowUp") focusCell(r - 1, s);
  else if (k === "Home") focusCell(r, 0);
  else if (k === "End") focusCell(r, M.STEPS - 1);
  else if (k === "Enter" || k === " ") editPattern(p => M.toggle(p, id, s));
  else if (k === ".") editPattern(p => M.toggleAccent(p, id, s));
  else if (k === "Delete" || k === "Backspace") editPattern(p => M.setCell(p, id, s, null));
  else return;
  e.preventDefault();
  e.stopPropagation();
});

// A button activates on Space keyup; the toggle already happened on keydown.
// Tab, a click or a screen reader can move focus into the grid; the inspector follows it.
grid.addEventListener("focusin", e => {
  const b = cellOf(e.target);
  if (b && (+b.dataset.r !== state.cursor.track || +b.dataset.s !== state.cursor.step)) focusCell(+b.dataset.r, +b.dataset.s, false);
});
grid.addEventListener("keyup", e => { if (cellOf(e.target) && (e.key === " " || e.key === "Enter")) e.preventDefault(); });

// Pointer gestures: tap toggles, hold toggles accent, vertical drag on a lit tone step changes its note.
let gesture = null;
grid.addEventListener("pointerdown", e => {
  const b = cellOf(e.target);
  if (!b || e.button !== 0) return;
  const r = +b.dataset.r, s = +b.dataset.s, id = trackAt(r);
  focusCell(r, s, false);
  const lit = !!M.current(state.ws).tracks[id][s];
  gesture = {r, s, id, y: e.clientY, x: e.clientX, moved: 0, done: false, pitch: lit && M.TRACKS[r].kind === "tone", pointer: e.pointerId};
  if (gesture.pitch) b.setPointerCapture(e.pointerId);
  gesture.hold = setTimeout(() => {
    if (!gesture || gesture.moved || !M.current(state.ws).tracks[id][s]) return;
    gesture.done = true;
    editPattern(p => M.toggleAccent(p, id, s));
    navigator.vibrate?.(12);
  }, 450);
});
grid.addEventListener("pointermove", e => {
  if (!gesture || e.pointerId !== gesture.pointer) return;
  const dy = gesture.y - e.clientY;
  if (Math.abs(e.clientX - gesture.x) > 12 && !gesture.pitch) { clearTimeout(gesture.hold); gesture.done = true; }
  if (!gesture.pitch) return;
  const steps = Math.trunc(dy / 14);
  if (steps !== gesture.moved) {
    clearTimeout(gesture.hold);
    const delta = steps - gesture.moved;
    gesture.moved = steps;
    gesture.done = true;
    const {id, s} = gesture;
    editPattern(p => M.nudgeNote(p, id, s, delta), "pitch");
  }
});
function endGesture(e) {
  if (!gesture || e.pointerId !== gesture.pointer) return;
  clearTimeout(gesture.hold);
  const g = gesture;
  gesture = null;
  if (e.type === "pointerup" && !g.done) editPattern(p => M.toggle(p, g.id, g.s));
}
grid.addEventListener("pointerup", endGesture);
grid.addEventListener("pointercancel", endGesture);
grid.addEventListener("contextmenu", e => { if (cellOf(e.target)) e.preventDefault(); });
// Pointer taps are handled above; keyboard and assistive "click" activations arrive with detail 0.
grid.addEventListener("click", e => {
  const b = cellOf(e.target);
  if (!b || e.detail !== 0 || gesture) return;
  const r = +b.dataset.r, s = +b.dataset.s;
  focusCell(r, s, false);
  editPattern(p => M.toggle(p, trackAt(r), s));
});

// ---------- the orbit ----------

const ring = $("ring");
const arcs = [];
let hand;
function arcPath(r0, r1, a0, a1) {
  const p = (r, a) => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)}A${r1} ${r1} 0 ${large} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 ${large} 0 ${p(r0, a0)}Z`;
}
function buildRing() {
  const face = document.createElementNS(SVG, "circle");
  face.setAttribute("r", "97"); face.setAttribute("class", "face");
  ring.append(face);
  M.TRACKS.forEach((t, r) => {
    const outer = 93 - r * 8.6, inner = outer - 6.6;
    arcs[r] = [];
    for (let s = 0; s < M.STEPS; s++) {
      const a0 = (s / M.STEPS) * 2 * Math.PI + 0.035, a1 = ((s + 1) / M.STEPS) * 2 * Math.PI - 0.035;
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", arcPath(inner, outer, a0, a1));
      path.setAttribute("class", `arc t-${t.id}`);
      ring.append(path);
      arcs[r][s] = path;
    }
  });
  hand = document.createElementNS(SVG, "line");
  hand.setAttribute("x1", "0"); hand.setAttribute("y1", "-38"); hand.setAttribute("x2", "0"); hand.setAttribute("y2", "-99");
  hand.setAttribute("class", "hand");
  ring.append(hand);
}

// ---------- render ----------

const sig = [];  // last rendered signature per cell
function render() {
  const ws = state.ws, p = M.current(ws);
  const d = ws.b ? M.diff(ws.a, ws.b) : null;
  M.TRACKS.forEach((t, r) => {
    heads[r].setAttribute("aria-pressed", String(engine.muted.has(t.id)));
    heads[r].closest(".row").classList.toggle("muted", engine.muted.has(t.id));
    for (let s = 0; s < M.STEPS; s++) {
      const cell = p.tracks[t.id][s];
      const changed = !!d && d.cells.has(t.id + ":" + s);
      const label = cellLabel(t, s, cell, p);
      const key = `${label}|${changed}|${cell ? cell.note : ""}`;
      const i = r * M.STEPS + s;
      if (sig[i] === key) continue;
      sig[i] = key;
      const b = cells[r][s];
      b.classList.toggle("on", !!cell);
      b.classList.toggle("accent", !!cell?.accent);
      b.classList.toggle("changed", changed);
      b.setAttribute("aria-pressed", String(!!cell));
      b.setAttribute("aria-label", label + (changed ? ", differs from A" : ""));
      b.style.setProperty("--pitch", cell ? String((cell.note - M.NOTE.min) / (M.NOTE.max - M.NOTE.min)) : "0.5");
      b.lastChild.textContent = cell && t.kind === "tone" ? M.noteName(p, cell.note, M.OCTAVE[t.id]).replace(/-?\d+$/, "") : "";
      const arc = arcs[r][s];
      arc.classList.toggle("on", !!cell);
      arc.classList.toggle("accent", !!cell?.accent);
    }
  });

  $("tempo").value = String(p.tempo);
  $("tempo-out").textContent = String(p.tempo);
  $("swing").value = String(Math.round(p.swing * 100));
  $("swing-out").textContent = Math.round(p.swing * 100) + "%";
  $("root").value = String(p.root);
  $("scale").value = p.scale;
  document.documentElement.style.setProperty("--beat", (60 / p.tempo).toFixed(3) + "s");
  if (document.activeElement !== $("name")) $("name").value = ws.name;

  const hasB = !!ws.b;
  document.body.dataset.slot = ws.active;
  document.body.classList.toggle("has-b", hasB);
  $("slot-a").setAttribute("aria-pressed", String(ws.active === "a"));
  $("slot-b").setAttribute("aria-pressed", String(ws.active === "b"));
  $("slot-b").hidden = !hasB;
  $("fork").hidden = hasB;
  $("ab-actions").hidden = !hasB;
  const same = hasB && M.samePattern(ws.a, ws.b);
  $("revert").disabled = $("keep").disabled = same;
  $("ab-note").textContent = !hasB
    ? "Fork to try an idea. A stays exactly as it is."
    : same ? "B is an exact copy of A. Change something, then flip between them, even while playing."
    : describeDiff(d) + (ws.active === "a" ? " Listening to A, the original." : " Editing B. A is untouched.");

  $("undo").disabled = !state.h.past.length;
  $("redo").disabled = !state.h.future.length;
  renderSaved();
  renderInspector();
  renderLibrary();
}

function describeDiff(d) {
  const parts = [];
  if (d.cells.size) parts.push(`${d.cells.size} step${d.cells.size === 1 ? "" : "s"}`);
  if (d.tempo) parts.push("tempo");
  if (d.swing) parts.push("swing");
  if (d.key) parts.push("key");
  return "B differs from A in " + parts.join(", ").replace(/, ([^,]*)$/, " and $1") + ".";
}

function renderSaved() {
  const el = $("saved");
  if (state.blocked) { el.textContent = "Saving unavailable"; el.dataset.state = "off"; return; }
  const dirty = L.unsaved(state.lib, state.ws);
  el.textContent = dirty ? (state.ws.composition ? "Unsaved changes" : "Not saved yet") : "Saved in this browser";
  el.dataset.state = dirty ? "dirty" : "clean";
}

function renderInspector() {
  const {track: r, step: s} = state.cursor;
  const t = M.TRACKS[r], p = M.current(state.ws), cell = p.tracks[t.id][s];
  const tone = t.kind === "tone";
  $("cell-info").textContent = `${t.name} · step ${s + 1}` + (cell
    ? (tone ? " · " + M.noteName(p, cell.note, M.OCTAVE[t.id]) : "") + (cell.accent ? " · accent" : "")
    : " · off");
  $("inspector").dataset.track = t.id;
  $("note-down").hidden = $("note-up").hidden = !tone;
  $("note-down").disabled = !cell || cell.note <= M.NOTE.min;
  $("note-up").disabled = !cell || cell.note >= M.NOTE.max;
  $("accent").disabled = !cell;
  $("accent").setAttribute("aria-pressed", String(!!cell?.accent));
  $("cell-toggle").textContent = cell ? "Clear" : "Add";
}

const fmt = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"});
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function button(text, fn, cls) {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
function renderLibrary() {
  const list = $("list");
  list.replaceChildren();
  $("empty").hidden = state.lib.compositions.length > 0;
  for (const c of state.lib.compositions) {
    const li = el("li", "item" + (c.id === state.ws.composition ? " current" : ""));
    const last = c.versions.at(-1);
    const info = el("div", "item-info");
    info.append(el("strong", "", c.name), el("span", "meta",
      `${c.versions.length} version${c.versions.length === 1 ? "" : "s"} · ${last.a.tempo} BPM${last.b ? " · has B" : ""} · ${fmt.format(last.at)}`));
    const actions = el("div", "item-actions");
    actions.append(button(c.id === state.ws.composition ? "Reopen" : "Open", () => openComposition(c.id)));
    const hist = button("History", () => { state.openHistory = state.openHistory === c.id ? null : c.id; renderLibrary(); });
    hist.setAttribute("aria-expanded", String(state.openHistory === c.id));
    actions.append(hist);
    const del = state.confirmDelete === c.id
      ? button("Confirm delete", () => deleteComposition(c.id), "danger")
      : button("Delete", () => { state.confirmDelete = c.id; renderLibrary(); setTimeout(() => { if (state.confirmDelete === c.id) { state.confirmDelete = null; renderLibrary(); } }, 4000); });
    del.setAttribute("aria-label", (state.confirmDelete === c.id ? "Confirm delete " : "Delete ") + c.name);
    actions.append(del);
    li.append(info, actions);
    if (state.openHistory === c.id) {
      const versions = el("ol", "versions");
      versions.reversed = true;
      c.versions.forEach((v, i) => {
        const row = el("li");
        row.append(el("span", "", `v${i + 1} · ${fmt.format(v.at)} · ${v.a.tempo} BPM${v.b ? " · A+B" : ""}`),
          button("Open this version", () => openComposition(c.id, i)));
        versions.prepend(row);
      });
      li.append(versions);
    }
    list.append(li);
  }
}

// ---------- library actions ----------

function persist(lib) {
  try {
    state.lib = L.persist(store, lib);
    return true;
  } catch (e) {
    showProblem(e.name === "QuotaExceededError" ? "This browser is out of space for saved loops. Delete an old loop or download a file." : "Could not save: " + e.message);
    return false;
  }
}
function save() {
  if (state.blocked) return showProblem("This browser blocks local storage, so saving is unavailable. Use Download file instead.");
  const r = L.save(state.lib, state.ws);
  if (!r.saved) return toast("Already saved. Nothing changed since the last version.");
  if (!persist(r.library)) return;
  state.ws = r.ws;
  L.saveDraft(store, state.ws);
  const c = state.lib.compositions.find(x => x.id === state.ws.composition);
  render();
  toast(`Saved “${c.name}” as version ${c.versions.length} in this browser`);
}
function openComposition(id, index = -1) {
  const ws = L.open(state.lib, id, index);
  commit(ws);
  toast(`Opened “${ws.name}”${index >= 0 ? " version " + (index + 1) : ""}. Undo returns to what you had.`);
}
function deleteComposition(id) {
  const c = state.lib.compositions.find(x => x.id === id);
  state.confirmDelete = null;
  if (!persist(L.remove(state.lib, id))) return;
  if (state.ws.composition === id) state.ws = {...state.ws, composition: null};
  render();
  toast(`Deleted “${c.name}” from this browser`);
}
function showProblem(text) {
  const p = $("problem");
  p.textContent = text;
  p.hidden = !text;
}

// ---------- files ----------

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$("export").addEventListener("click", () => {
  download(new Blob([L.toFile(state.ws)], {type: "application/json"}), L.fileName(state.ws.name) + ".loops.json");
  toast("Downloaded a Loops file with A" + (state.ws.b ? " and B" : ""));
});
$("import").addEventListener("change", async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    if (f.size > 200000) throw new Error("File is too large to be a Loops file");
    const ws = L.fromFile(await f.text());
    commit(ws);
    showProblem("");
    toast(`Opened “${ws.name}” from a file. Save a version to keep it here.`);
  } catch (err) {
    showProblem(`Could not open ${f.name}: ${err.message}`);
  }
});
$("wav").addEventListener("click", async e => {
  const b = e.currentTarget;
  b.disabled = true;
  const old = b.textContent;
  b.textContent = "Rendering…";
  try {
    const slot = state.ws.active.toUpperCase();
    download(await renderWav(M.current(state.ws), 4, 44100, engine.muted), `${L.fileName(state.ws.name)}-${slot}.wav`);
    toast(`Rendered four loops of ${slot} to WAV`);
  } catch (err) {
    showProblem("Could not render audio: " + err.message);
  } finally {
    b.disabled = false; b.textContent = old;
  }
});

// ---------- controls ----------

async function togglePlay() {
  if (engine.playing) {
    engine.stop();
  } else {
    try { await engine.start(); } catch (err) { return showProblem("Audio could not start: " + err.message); }
  }
  state.playing = engine.playing;
  const b = $("play");
  b.setAttribute("aria-pressed", String(state.playing));
  $("play-label").textContent = state.playing ? "Stop" : "Play";
  document.body.classList.toggle("playing", state.playing);
  if (state.playing) requestAnimationFrame(frame); else clearNow();
}

let nowStep = null, nowAt = 0;
function clearNow() {
  if (nowStep !== null) for (const row of cells) row[nowStep].classList.remove("now");
  nowStep = null;
  hand.removeAttribute("transform");
}
function frame() {
  if (!engine.playing) return;
  const hit = engine.now();
  if (hit) {
    if (nowStep !== null) for (const row of cells) row[nowStep].classList.remove("now");
    nowStep = hit.step; nowAt = hit.time;
    const p = M.current(state.ws);
    M.TRACKS.forEach((t, r) => {
      cells[r][nowStep].classList.add("now");
      if (p.tracks[t.id][nowStep] && !engine.muted.has(t.id) && !reducedMotion.matches) {
        for (const e of [cells[r][nowStep], arcs[r][nowStep]]) {
          e.classList.remove("hit");
          void e.getBoundingClientRect?.();
          e.classList.add("hit");
        }
      }
    });
  }
  if (nowStep !== null) {
    const p = M.current(state.ws);
    const frac = reducedMotion.matches ? 0 : Math.min(1, Math.max(0, (engine.ctx.currentTime - nowAt) / M.stepSeconds(p.tempo)));
    hand.setAttribute("transform", `rotate(${(((nowStep + frac + 0.5) / M.STEPS) * 360).toFixed(2)})`);
  }
  requestAnimationFrame(frame);
}

$("play").addEventListener("click", togglePlay);
$("tempo").addEventListener("input", e => editPattern(p => M.setTempo(p, +e.target.value), "tempo"));
$("swing").addEventListener("input", e => editPattern(p => M.setSwing(p, +e.target.value / 100), "swing"));
for (const [i, n] of M.ROOTS.entries()) $("root").append(new Option(n, String(i)));
for (const s of Object.keys(M.SCALES)) $("scale").append(new Option(s[0].toUpperCase() + s.slice(1), s));
$("root").addEventListener("change", e => editPattern(p => M.setKey(p, +e.target.value, p.scale)));
$("scale").addEventListener("change", e => editPattern(p => M.setKey(p, p.root, e.target.value)));
$("name").addEventListener("input", e => commit({...state.ws, name: M.cleanName(e.target.value)}, "name"));
$("name").addEventListener("blur", e => { e.target.value = state.ws.name; });
$("name").addEventListener("keydown", e => { if (e.key === "Enter") e.target.blur(); });

function fork() {
  if (state.ws.b) return;
  commit(M.fork(state.ws));
  toast("Forked B from A. Edit B freely; A stays exactly as it was.");
}
$("fork").addEventListener("click", fork);
$("slot-a").addEventListener("click", () => commit(M.select(state.ws, "a"), "slot"));
$("slot-b").addEventListener("click", () => commit(M.select(state.ws, "b"), "slot"));
$("revert").addEventListener("click", () => { commit(M.revert(state.ws)); toast("B reverted to an exact copy of A"); });
$("keep").addEventListener("click", () => { commit(M.keep(state.ws)); toast("B is now the original. Undo to get the old A back."); });
$("drop").addEventListener("click", () => { commit(M.discard(state.ws)); toast("Dropped B. Undo to bring it back."); });

const cursorCell = () => ({id: trackAt(state.cursor.track), s: state.cursor.step});
$("note-up").addEventListener("click", () => { const {id, s} = cursorCell(); editPattern(p => M.nudgeNote(p, id, s, 1)); });
$("note-down").addEventListener("click", () => { const {id, s} = cursorCell(); editPattern(p => M.nudgeNote(p, id, s, -1)); });
$("accent").addEventListener("click", () => { const {id, s} = cursorCell(); editPattern(p => M.toggleAccent(p, id, s)); });
$("cell-toggle").addEventListener("click", () => { const {id, s} = cursorCell(); editPattern(p => M.toggle(p, id, s)); });
$("undo").addEventListener("click", undo);
$("redo").addEventListener("click", redo);
$("clear").addEventListener("click", () => { editPattern(p => M.emptyPattern(p)); toast("Cleared every step. Undo brings them back."); });
$("save").addEventListener("click", save);
$("new").addEventListener("click", () => { commit(M.workspace()); toast("Fresh copy of Low Tide. Undo returns to what you had."); });

const typing = t => t instanceof HTMLInputElement && t.type === "text" || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
document.addEventListener("keydown", e => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
  if (typing(e.target)) return;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
  if (mod || e.altKey) return;
  const control = e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSummaryElement;
  if ((e.key === " " && !control) || e.key === "p" || e.key === "P") { e.preventDefault(); togglePlay(); }
  else if (e.key === "a" || e.key === "A") commit(M.select(state.ws, "a"), "slot");
  else if (e.key === "b" || e.key === "B") commit(M.select(state.ws, "b"), "slot");
  else if (e.key === "f" || e.key === "F") fork();
});

let toastTimer = 0;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

document.addEventListener("visibilitychange", () => { if (document.hidden) L.saveDraft(store, state.ws); });

buildGrid();
buildRing();
focusCell(0, 0, false);
if (loaded.problem) showProblem(loaded.problem);
render();
// Exposed for tests and the console only; the app never reads it back.
window.loops = {state, engine};
