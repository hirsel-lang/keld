import {connect} from "./bindings/wire.js";
import {CELLS, COLOURS, KEEP, Session, WIDTH, earliest, line, plural, region, rewind} from "./model.js";

const NAMES = [
  "Bare", "Ink", "Chalk", "Poppy", "Tangerine", "Sun", "Leaf",
  "Pine", "Sky", "Cobalt", "Violet", "Blossom", "Clay",
];
const DEVICE_BYTES = 32;
const OPEN_TIMEOUT = 12000;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "="];

const ICONS = {
  brush: '<path d="M14.5 3.5l6 6-8.8 8.8a3 3 0 01-2.1.9H6v-3.6c0-.8.3-1.6.9-2.1z"/><path d="M12 6l6 6"/><path d="M3 21h4"/>',
  eraser: '<path d="M8.5 20H20"/><path d="M4.7 14.7l8.6-8.6a2 2 0 012.8 0l3.8 3.8a2 2 0 010 2.8L13 19.6a2 2 0 01-1.4.6H8.3a2 2 0 01-1.4-.6l-2.2-2.2a2 2 0 010-2.8z"/><path d="M9 10.4l5.6 5.6"/>',
  fill: '<path d="M5 11l7-7 8 8-7 7a2 2 0 01-2.8 0L5 13.8a2 2 0 010-2.8z"/><path d="M5 12h15"/><path d="M20 16s2 2.3 2 3.5a2 2 0 01-4 0c0-1.2 2-3.5 2-3.5z"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 000 11H13"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  pause: '<path d="M7 4h4v16H7zM13 4h4v16h-4z"/>',
  home: '<path d="M15 18l-6-6 6-6"/>',
};

function icon(name) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + ICONS[name] + "</svg>";
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

function remembered(key, fallback) {
  try { return globalThis.localStorage?.getItem("mosaic." + key) ?? fallback; } catch { return fallback; }
}

function remember(key, value) {
  try { globalThis.localStorage?.setItem("mosaic." + key, value); } catch { /* per-viewer only */ }
}

function guessDevice(nav) {
  const ua = nav?.userAgent ?? "";
  if (/iPad|Tablet/i.test(ua)) return "Tablet";
  if (/iPhone|Android|Mobile/i.test(ua)) return "Phone";
  return "Computer";
}

// Device labels are self-chosen and shown beside each stroke. They are bounded to the
// Place's 32 bytes and printable characters.
export function deviceLabel(text) {
  let out = "";
  const encoder = new TextEncoder();
  for (const ch of String(text).replace(/[\u0000-\u001f\u007f]/g, "").trim()) {
    if (encoder.encode(out + ch).length > DEVICE_BYTES) break;
    out += ch;
  }
  return out;
}

function homeLink(home) {
  const raw = typeof home === "string" ? home : home?.url ?? home?.view;
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch { return null; }
}

function ago(ms, now) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + " min ago";
  return Math.round(m / 60) + " h ago";
}

function ensureStyle(doc) {
  if (doc.getElementById("mosaic-style")) return;
  doc.head.append(el(doc, "link", {id: "mosaic-style", rel: "stylesheet", href: new URL("./app.css", import.meta.url).href}));
}

function gate(doc, root, {title, text, busy, retry}) {
  const card = el(doc, "div", {class: "mz-card"}, [
    busy ? el(doc, "div", {class: "mz-loader", "aria-hidden": "true"}, [el(doc, "i"), el(doc, "i"), el(doc, "i")]) : null,
    el(doc, "h2", {text: title}),
    el(doc, "p", {text}),
  ]);
  if (retry) {
    const button = el(doc, "button", {type: "button", text: "Try again"});
    button.addEventListener("click", retry, {once: true});
    card.append(button);
  }
  root.replaceChildren(el(doc, "div", {class: "mz"}, el(doc, "div", {class: "mz-gate", role: "status"}, card)));
}

async function opened(profile, sdk, device) {
  const target = profile?.mosaic;
  if (!target?.url || !target?.token) throw Object.assign(new Error("This launch has no Mosaic address."), {code: "invalid"});
  const wire = await connect(sdk.mosaic, "mosaic", target.url, target.token);
  const session = new Session(wire, {device});
  let timer;
  try {
    await Promise.race([
      session.open(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("The board did not finish loading."), {code: "unavailable"})), OPEN_TIMEOUT);
      }),
    ]);
    return session;
  } catch (error) {
    await session.close().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function mount(root, profile, sdk) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  ensureStyle(doc);
  let alive = true;
  let view = null;
  const device = deviceLabel(remembered("device", "") || guessDevice(win.navigator)) || "Device";

  const start = async () => {
    gate(doc, root, {title: "Opening the board", text: "Connecting to Mosaic…", busy: true});
    let session;
    try {
      session = await opened(profile, sdk, device);
    } catch (error) {
      if (!alive) return;
      gate(doc, root, {
        title: "Mosaic is not reachable",
        text: (typeof error?.code === "string" && error.message) || "Check the address and sign-in, then try again.",
        retry: start,
      });
      return;
    }
    if (!alive) { await session.close(); return; }
    view = board(doc, root, session, profile);
  };
  await start();
  return {
    unmount() {
      alive = false;
      view?.unmount();
      view = null;
      root.replaceChildren();
    },
  };
}

function board(doc, root, session, profile) {
  const win = doc.defaultView;
  const motion = !win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const stops = [];
  const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); stops.push(() => target.removeEventListener(type, fn, opts)); };

  let tool = "brush";
  let colour = Math.min(COLOURS, Math.max(1, Number(remembered("colour", "3")) || 3));
  let past = null;
  let playing = null;
  let drawing = null;
  let cursor = null;
  let marked = new Set();
  let markedBy = null;
  const draft = new Map();
  const shown = new Uint8Array(CELLS).fill(255);

  // Header
  const home = homeLink(profile?.home);
  const live = el(doc, "span", {class: "mz-live", role: "status", "aria-live": "polite"});
  const top = el(doc, "header", {class: "mz-top"}, [
    home ? el(doc, "a", {class: "mz-home", href: home, html: icon("home") + "<span>Home</span>"}) : null,
    el(doc, "h1", {class: "mz-mark"}, [el(doc, "span", {class: "mz-logo", "aria-hidden": "true"}, [el(doc, "i"), el(doc, "i"), el(doc, "i"), el(doc, "i")]), "Mosaic"]),
    live,
  ]);

  // Board
  const grid = el(doc, "div", {class: "mz-grid", role: "application", tabindex: "0",
    "aria-roledescription": "pixel board", "aria-describedby": "mz-board-help"});
  const tiles = [];
  for (let i = 0; i < CELLS; i++) {
    const tile = el(doc, "span", {class: "mz-tile", "data-c": "0"});
    tiles.push(tile);
    grid.append(tile);
  }
  const hint = el(doc, "div", {class: "mz-hint", hidden: true}, el(doc, "span", {text: "Tap or drag to lay tiles"}));
  const nowButton = el(doc, "button", {type: "button", class: "mz-now", text: "Now", "aria-label": "Back to now", hidden: true});
  const tray = el(doc, "div", {class: "mz-tray"}, [grid, hint]);
  const help = el(doc, "p", {id: "mz-board-help", class: "mz-sr",
    text: "24 by 18 tiles. Use arrow keys to move, Space to paint with the current tool. B brush, E eraser, F fill, number keys pick colours."});

  const playButton = el(doc, "button", {type: "button", class: "mz-btn mz-play", "aria-label": "Play the recent history", html: icon("play")});
  const slider = el(doc, "input", {type: "range", min: "0", max: "0", step: "1", value: "0", "aria-label": "Board version"});
  const sliderOut = el(doc, "output");
  const scrub = el(doc, "div", {class: "mz-scrub mz-card"}, [playButton, slider, sliderOut, nowButton]);
  const boardArea = el(doc, "section", {class: "mz-board", "aria-label": "Board"}, [tray, help, scrub]);

  // Controls
  const toolButtons = {};
  const tools = el(doc, "div", {class: "mz-seg", role: "group", "aria-label": "Tool"});
  for (const [name, label, key] of [["brush", "Brush", "B"], ["eraser", "Eraser", "E"], ["fill", "Fill", "F"]]) {
    const b = el(doc, "button", {type: "button", class: "mz-btn", "aria-pressed": "false", title: label + " (" + key + ")",
      html: icon(name) + '<span class="mz-label">' + label + "</span>"});
    on(b, "click", () => setTool(name));
    toolButtons[name] = b;
    tools.append(b);
  }
  const undoButton = el(doc, "button", {type: "button", class: "mz-btn", title: "Undo your last stroke (Ctrl+Z)", "aria-label": "Undo", html: icon("undo")});
  const redoButton = el(doc, "button", {type: "button", class: "mz-btn", title: "Redo (Ctrl+Shift+Z)", "aria-label": "Redo", html: icon("redo")});
  const palette = el(doc, "div", {class: "mz-palette", role: "radiogroup", "aria-label": "Colour"});
  const swatches = [];
  for (let c = 1; c <= COLOURS; c++) {
    const s = el(doc, "button", {type: "button", class: "mz-swatch", role: "radio", "aria-checked": "false",
      "aria-label": NAMES[c], title: NAMES[c] + " (" + KEYS[c - 1] + ")", "data-sw": c});
    on(s, "click", () => { setColour(c); if (tool === "eraser") setTool("brush"); });
    swatches[c] = s;
    palette.append(s);
  }
  const deviceInput = el(doc, "input", {type: "text", value: session.device, maxlength: "32", "aria-label": "This device's name", autocomplete: "off", spellcheck: "false"});
  const notice = el(doc, "p", {class: "mz-notice", role: "status", "aria-live": "polite"});
  const controls = el(doc, "section", {class: "mz-card mz-controls", "aria-label": "Tools"}, [
    el(doc, "div", {class: "mz-row"}, [tools, el(doc, "div", {class: "mz-history-btns"}, [undoButton, redoButton])]),
    palette,
    el(doc, "label", {class: "mz-device"}, [el(doc, "span", {text: "Strokes from"}), deviceInput]),
    notice,
  ]);

  // History
  const list = el(doc, "ol", {class: "mz-list", "aria-label": "Recent strokes, newest first"});
  const empty = el(doc, "p", {class: "mz-empty", text: "Nothing painted yet. Every stroke shows up here, from every device."});
  const historyNote = el(doc, "small");
  const history = el(doc, "section", {class: "mz-card mz-history", "aria-label": "Recent changes"}, [
    el(doc, "header", {}, [el(doc, "h2", {text: "Recent changes"}), historyNote]),
    empty, list,
  ]);
  const side = el(doc, "div", {class: "mz-side"}, [controls, history]);
  root.replaceChildren(el(doc, "div", {class: "mz"}, [top, el(doc, "div", {class: "mz-stage"}, [boardArea, side])]));

  // State helpers
  function setTool(name) {
    tool = name;
    for (const [n, b] of Object.entries(toolButtons)) b.setAttribute("aria-pressed", String(n === name));
    grid.dataset.tool = name;
    palette.dataset.off = String(name === "eraser");
  }

  function setColour(c) {
    colour = c;
    remember("colour", String(c));
    swatches.forEach((s, i) => s && s.setAttribute("aria-checked", String(i === c)));
  }

  let noticeTimer;
  function say(text, tone = "info") {
    notice.textContent = text;
    notice.dataset.tone = tone;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.textContent = ""; }, 6000);
  }

  function pulse(cells, token) {
    if (!motion) return;
    const colourVar = win.getComputedStyle(grid).getPropertyValue(token).trim() || "currentColor";
    for (const at of cells) {
      tiles[at].animate?.([
        {boxShadow: "0 0 0 0 " + colourVar, transform: "scale(1.18)"},
        {boxShadow: "0 0 0 6px transparent", transform: "scale(1)"},
      ], {duration: 700, easing: "cubic-bezier(.2,.8,.2,1)"});
    }
  }

  function current() {
    if (past !== null) return rewind(session.cells, session.version, session.strokes, past) ?? session.display();
    const cells = session.display();
    for (const p of draft.values()) cells[p.at] = p.to;
    return cells;
  }

  function paintTiles() {
    const cells = current();
    const first = shown[0] === 255;
    for (let i = 0; i < CELLS; i++) {
      if (shown[i] === cells[i]) continue;
      const before = shown[i];
      shown[i] = cells[i];
      tiles[i].dataset.c = String(cells[i]);
      if (!first && motion && past === null && before !== 255) {
        tiles[i].animate?.([{transform: "scale(.78)"}, {transform: "scale(1.06)", offset: .7}, {transform: "scale(1)"}],
          {duration: 180, easing: "ease-out"});
      }
    }
    hint.hidden = !(past === null && session.version === 0 && !session.pending() && !draft.size);
  }

  function paintMarks() {
    tiles.forEach((t, i) => {
      t.classList.toggle("is-marked", marked.has(i));
      t.classList.toggle("is-cursor", cursor === i);
    });
  }

  function paintStatus() {
    const state = session.connection;
    live.dataset.state = state;
    const label = state === "open" ? "Live" : state === "reconnecting" ? "Reconnecting…" : "Offline";
    const pending = session.pending();
    live.replaceChildren(el(doc, "strong", {text: label}),
      " · v" + session.version + (pending ? " · " + pending + " sending" : ""));
    undoButton.disabled = !session.mine.length || past !== null;
    redoButton.disabled = !session.redos.length || past !== null;
  }

  function paintScrub() {
    const low = earliest(session.version, session.strokes);
    scrub.hidden = session.version === 0;
    slider.min = String(low);
    slider.max = String(session.version);
    slider.value = String(past ?? session.version);
    sliderOut.textContent = past === null ? "Now · v" + session.version : "v" + past + " of " + session.version;
    grid.dataset.mode = past === null ? "now" : "past";
    tray.dataset.mode = grid.dataset.mode;
    nowButton.hidden = past === null;
    playButton.innerHTML = icon(playing ? "pause" : "play");
    playButton.setAttribute("aria-label", playing ? "Stop playback" : "Play the recent history");
    playButton.disabled = low >= session.version && !playing;
  }

  function strokeRow(s, fresh) {
    const colours = [...new Set(s.pixels.map(p => p.to))].slice(0, 4);
    const sw = el(doc, "span", {class: "mz-h-sw", "aria-hidden": "true"},
      colours.map(c => el(doc, "i", {class: c === 0 ? "is-bare" : null, "data-sw": c || null})));
    const erased = s.pixels.every(p => p.to === 0);
    const verb = s.undoes !== null ? "Undid v" + (s.undoes + 1) + " ·" : erased ? "Erased" : "Painted";
    const who = (s.device || "Unnamed device") + (s.own ? " (this tab)" : "");
    const when = s.seenAt ? " · " + ago(s.seenAt, Date.now()) : "";
    const main = el(doc, "span", {class: "mz-h-main"}, [
      el(doc, "strong", {text: verb + " " + plural(s.pixels.length, "tile", "tiles")}),
      el(doc, "small", {text: "v" + s.version + " · " + who + when + (s.undoneBy !== null ? " · undone" : "")}),
    ]);
    const row = el(doc, "li", {class: "mz-h-row" + (s.undoneBy !== null ? " is-undone" : "") + (fresh ? " is-new" : ""),
      tabindex: "0", "data-stroke": String(s.id)}, [sw, main]);
    if (s.undoneBy === null) {
      const redo = s.undoes !== null;
      const b = el(doc, "button", {type: "button", class: "mz-h-undo", text: redo ? "Redo" : "Undo",
        "aria-label": redo ? "Bring back v" + (s.undoes + 1) : "Undo v" + s.version});
      b.addEventListener("click", event => { event.stopPropagation(); session.undo(s.id); });
      row.append(b);
    }
    const show = () => mark(s.id, s.pixels.map(p => p.at));
    row.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") show(); });
    row.addEventListener("focus", show);
    row.addEventListener("pointerleave", event => { if (event.pointerType === "mouse") mark(null); });
    row.addEventListener("blur", () => mark(null));
    row.addEventListener("click", () => (markedBy === s.id ? mark(null) : show()));
    return row;
  }

  let listed = new Set();
  function paintHistory(arrived = []) {
    const fresh = new Set(arrived.map(s => s.id));
    const rows = session.strokes.slice().reverse();
    empty.hidden = rows.length > 0;
    historyNote.textContent = rows.length ? "last " + Math.min(rows.length, KEEP) + " strokes · live" : "";
    const focused = doc.activeElement?.closest?.(".mz-h-row")?.dataset.stroke;
    const marking = markedBy;
    list.replaceChildren(...rows.map(s => strokeRow(s, fresh.has(s.id) || (listed.size && !listed.has(s.id)))));
    listed = new Set(rows.map(s => s.id));
    if (focused !== undefined) list.querySelector('[data-stroke="' + focused + '"]')?.focus({preventScroll: true});
    const still = session.strokes.find(s => s.id === marking);
    if (still) mark(still.id, still.pixels.map(p => p.at));
    else if (marking !== null) mark(null);
  }

  function mark(id, cells = []) {
    markedBy = id;
    marked = new Set(cells);
    for (const row of list.children) row.classList.toggle("is-marked", row.dataset.stroke === String(id));
    paintMarks();
  }

  function render() {
    paintTiles();
    paintStatus();
    paintScrub();
  }

  // Drawing
  function cellAt(event, clamp) {
    const r = grid.getBoundingClientRect();
    let x = Math.floor((event.clientX - r.left) / r.width * WIDTH);
    let y = Math.floor((event.clientY - r.top) / r.height * (CELLS / WIDTH));
    if (!clamp && (x < 0 || y < 0 || x >= WIDTH || y >= CELLS / WIDTH)) return -1;
    x = Math.max(0, Math.min(WIDTH - 1, x));
    y = Math.max(0, Math.min(CELLS / WIDTH - 1, y));
    return y * WIDTH + x;
  }

  function ink() { return tool === "eraser" ? 0 : colour; }

  function touch(cells) {
    const base = session.display();
    const to = ink();
    for (const at of cells) {
      if (draft.has(at) || base[at] === to) continue;
      draft.set(at, {at, from: base[at], to});
    }
    paintTiles();
  }

  function commit() {
    if (!draft.size) return;
    const pixels = [...draft.values()].sort((p, q) => p.at - q.at);
    draft.clear();
    session.paint(pixels);
    render();
  }

  function fill(at) {
    const base = session.display();
    const to = ink();
    if (base[at] === to) return;
    session.paint(region(base, at).map(i => ({at: i, from: base[i], to})));
    render();
  }

  function apply(at) {
    if (past !== null) return;
    if (tool === "fill") fill(at);
    else { touch([at]); commit(); }
  }

  on(grid, "pointerdown", event => {
    if (past !== null || (event.pointerType === "mouse" && event.button !== 0)) return;
    const at = cellAt(event, false);
    if (at < 0) return;
    event.preventDefault();
    grid.focus({preventScroll: true});
    cursor = null;
    paintMarks();
    if (tool === "fill") { fill(at); return; }
    grid.setPointerCapture?.(event.pointerId);
    drawing = {id: event.pointerId, last: at};
    touch([at]);
  });
  on(grid, "pointermove", event => {
    if (!drawing || event.pointerId !== drawing.id) return;
    const samples = event.getCoalescedEvents?.() ?? [event];
    const cells = [];
    for (const sample of samples.length ? samples : [event]) {
      const at = cellAt(sample, true);
      if (at === drawing.last) continue;
      cells.push(...line(drawing.last, at));
      drawing.last = at;
    }
    if (cells.length) touch(cells);
  });
  const finish = event => {
    if (!drawing || event.pointerId !== drawing.id) return;
    drawing = null;
    commit();
  };
  on(grid, "pointerup", finish);
  on(grid, "pointercancel", finish);
  on(grid, "lostpointercapture", finish);

  on(grid, "keydown", event => {
    const moves = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -WIDTH, ArrowDown: WIDTH};
    if (event.key in moves) {
      event.preventDefault();
      const from = cursor ?? Math.floor(CELLS / 2) + WIDTH / 2;
      const x = from % WIDTH;
      let next = from + moves[event.key];
      if ((event.key === "ArrowLeft" && x === 0) || (event.key === "ArrowRight" && x === WIDTH - 1) || next < 0 || next >= CELLS) next = from;
      cursor = next;
      paintMarks();
    } else if ((event.key === " " || event.key === "Enter") && cursor !== null) {
      event.preventDefault();
      apply(cursor);
    }
  });
  on(grid, "blur", () => { cursor = null; paintMarks(); });

  on(win, "keydown", event => {
    if (event.target instanceof win.HTMLInputElement || event.altKey) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (past !== null) return;
      if (event.shiftKey ? !session.redoLast() : !session.undoLast()) say(event.shiftKey ? "Nothing to redo." : "Nothing of yours to undo in this tab.");
      return;
    }
    if (mod) return;
    const k = event.key.toLowerCase();
    if (k === "b") setTool("brush");
    else if (k === "e") setTool("eraser");
    else if (k === "f") setTool("fill");
    else if (KEYS.includes(event.key)) { setColour(KEYS.indexOf(event.key) + 1); if (tool === "eraser") setTool("brush"); }
  });

  on(undoButton, "click", () => { if (!session.undoLast()) say("Nothing of yours to undo in this tab."); });
  on(redoButton, "click", () => { if (!session.redoLast()) say("Nothing to redo."); });

  on(deviceInput, "change", () => {
    const label = deviceLabel(deviceInput.value) || session.device;
    deviceInput.value = label;
    session.device = label;
    remember("device", label);
  });

  // History scrubbing and playback
  function stopPlaying() {
    if (playing) clearInterval(playing);
    playing = null;
  }
  function seek(v) {
    past = v >= session.version ? null : v;
    mark(null);
    render();
  }
  on(slider, "input", () => { stopPlaying(); seek(Number(slider.value)); });
  on(nowButton, "click", () => { stopPlaying(); seek(session.version); });
  on(playButton, "click", () => {
    if (playing) { stopPlaying(); render(); return; }
    let v = earliest(session.version, session.strokes);
    seek(v);
    playing = setInterval(() => {
      v += 1;
      if (v >= session.version) { stopPlaying(); seek(session.version); return; }
      seek(v);
    }, Math.max(60, Math.min(220, 6000 / Math.max(1, session.version - v))));
    render();
  });

  // Session events
  stops.push(session.subscribe(event => {
    switch (event.type) {
      case "board":
      case "pending":
        render();
        break;
      case "history":
        paintHistory(event.arrived);
        if (past === null) for (const s of event.arrived) pulse(s.pixels.map(p => p.at), "--accent");
        render();
        break;
      case "clash":
        pulse(event.cells, "--warn");
        break;
      case "notice":
        say(event.text, event.tone);
        break;
      case "connection":
        render();
        if (event.state === "closed") say(event.detail || "Mosaic disconnected. Reopen it from your launcher to keep painting.", "warn");
        break;
    }
  }));
  const tick = setInterval(() => paintHistory(), 30000);

  setTool("brush");
  setColour(colour);
  paintHistory();
  render();

  return {
    unmount() {
      stopPlaying();
      clearInterval(tick);
      clearTimeout(noticeTimer);
      for (const stop of stops.splice(0)) stop();
      session.close();
    },
  };
}
