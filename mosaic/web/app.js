import {connect} from "./bindings/wire.js";
import {COLOURS, GuestSession, Session, earliest, line, region, rewind} from "./model.js";

const DEVICE_BYTES = 32;
const OPEN_TIMEOUT = 12000;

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

async function artist(profile, sdk, device) {
  const target = profile?.mosaic;
  if (!target?.url || !target?.token) throw Object.assign(new Error("This launch has no Mosaic address."), {code: "invalid"});
  const wire = await connect(sdk.mosaic, "mosaic", target.url, target.token);
  return new Session(wire, {device});
}

async function opened(session) {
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

const asset = path => new URL("./ui/" + path, import.meta.url).href;

export function mount(root, profile, sdk) {
  return mountBoard(root, profile, device => artist(profile, sdk, device));
}

// The issuer opens the accepted board. No launch URL, invitation or credential
// is interpreted as permission to draw.
export function mountGuest(root, {url, home, open}) {
  const board = new URL(url);
  if (board.search || board.hash || board.username || board.password) {
    throw new Error("Supply a public board address without invitation data.");
  }
  return mountBoard(root, {mosaic: {url: board.href}, home}, async device =>
    new GuestSession(await open(), {device}));
}

async function mountBoard(root, profile, create) {
  const doc = root.ownerDocument;
  const device = deviceLabel(remembered("device", "") || guessDevice(doc.defaultView.navigator)) || "Device";
  let alive = true;
  let board;
  if (!doc.getElementById("mosaic-style")) {
    const link = doc.createElement("link");
    link.id = "mosaic-style";
    link.rel = "stylesheet";
    link.href = new URL("./app.css", import.meta.url).href;
    doc.head.append(link);
  }

  async function start() {
    const status = doc.createElement("article");
    status.setAttribute("role", "status");
    status.textContent = "Opening the board…";
    root.replaceChildren(status);
    let session;
    try {
      session = await opened(await create(device));
      if (!alive) return await session.close();
      board = await showBoard(root, session, profile);
      if (!alive) { board.unmount(); root.replaceChildren(); }
    } catch (error) {
      await session?.close().catch(() => {});
      if (!alive) return;
      const title = doc.createElement("h2");
      title.textContent = session ? "Mosaic could not start" : "Mosaic is not reachable";
      const text = doc.createElement("p");
      text.textContent = session ? "Check that the web view and its assets are installed and graphics are available."
        : (error?.code && error.message) || "Check the address and sign-in, then try again.";
      const retry = doc.createElement("button");
      retry.textContent = "Try again";
      retry.addEventListener("click", start, {once: true});
      status.replaceChildren(title, text, retry);
      root.replaceChildren(status);
      if (session) console.error(error);
    }
  }

  await start();
  return {unmount() {
    alive = false;
    board?.unmount();
    root.replaceChildren();
  }};
}

async function showBoard(root, session, profile) {
  const [compute, {mountHirselApp}, {unwrapOutcome}] = await Promise.all([
    import("./ui/sdk/index.js"), import("./ui/ui_host_web/web/host.js"), import("./ui/ui_host_web/web/outcome.js"),
  ]);
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const canvas = doc.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "application");
  canvas.setAttribute("aria-label", "Mosaic board");
  canvas.setAttribute("aria-description", "24 by 18. Use arrows to move and Space to paint. B brush, E eraser, F fill. 1–9, 0, minus and equals choose colours.");
  const a11yRoot = doc.createElement("div");
  a11yRoot.id = "mosaic-semantics";
  const imeInput = doc.createElement("textarea");
  imeInput.tabIndex = -1;
  imeInput.setAttribute("aria-hidden", "true");
  const stage = doc.createElement("div");
  stage.className = "mosaic-stage";
  stage.append(canvas, a11yRoot, imeInput);
  root.replaceChildren(stage);

  const home = homeLink(profile.home);
  const dark = win.matchMedia("(prefers-color-scheme: dark)");
  const calm = win.matchMedia("(prefers-reduced-motion: reduce)");
  const choice = Number(remembered("colour", "3"));
  const viewKey = "view." + new URL(profile.mosaic.url).href;
  let prefs = {
    grid: remembered(viewKey + ".grid", "false") === "true",
    accessible: remembered(viewKey + ".accessible", "false") === "true",
    colour: Number.isInteger(choice) && choice > 0 && choice <= COLOURS ? choice : 3,
  };
  const draft = new Map();
  let last = null, past = null, playing = null;
  let flash = [], notice = "", warning = false;
  let noticeTimer, flashTimer, limits, app;
  let dirty = false, disposed = false;

  function snapshot() {
    const low = earliest(session.version, session.strokes);
    if (past !== null && (past < low || past >= session.version)) seek(null);
    const cells = past === null ? session.display() : rewind(session.cells, session.version, session.strokes, past);
    if (past === null) for (const p of draft.values()) cells[p.at] = p.to;
    const now = Date.now();
    return {
      cells, version: BigInt(session.version), shown: BigInt(past ?? session.version), earliest: BigInt(low),
      playing: playing !== null, connected: session.connection === "open", reconnecting: session.connection === "reconnecting",
      pending: session.pending() + session.landed.length, history: session.hasHistory,
      undo: !!session.mine.length, redo: !!session.redos.length,
      device: session.device, home: !!home, dark: dark.matches, notice, warning, flash,
      changes: session.strokes.toReversed().map(s => ({
        id: BigInt(s.id), version: BigInt(s.version), device: s.device || "Unnamed device", own: s.own,
        age: s.seenAt ? " · " + ago(s.seenAt, now) : "",
        undoes: s.undoes === null ? 0n : BigInt(s.undoes) + 1n, undone: s.undoneBy !== null,
        cells: s.pixels.map(p => p.at), colour: s.pixels[0]?.to ?? 0, erased: s.pixels.every(p => p.to === 0),
      })),
    };
  }

  function refresh() {
    if (dirty || disposed || !app) return;
    dirty = true;
    queueMicrotask(() => {
      dirty = false;
      if (disposed) return;
      unwrapOutcome("sync", app.web.sync(snapshot(), prefs, limits));
      app.schedule();
    });
  }

  function trace(at, to, fill) {
    if (past !== null || session.connection === "closed" || at === last) return;
    const base = session.display();
    const points = fill ? region(base, at) : line(last ?? at, at);
    last = at;
    for (const i of points) {
      if (!draft.has(i) && base[i] !== to) draft.set(i, {at: i, from: base[i], to});
    }
  }

  function end(commit) {
    const pixels = [...draft.values()].sort((a, b) => a.at - b.at);
    last = null;
    draft.clear();
    if (commit && pixels.length && past === null && session.connection !== "closed") session.paint(pixels);
  }

  function seek(version) {
    clearInterval(playing);
    playing = null;
    past = version !== null && version < session.version ? version : null;
    end(false);
  }

  function playback() {
    if (playing !== null) return seek(past);
    seek(earliest(session.version, session.strokes));
    if (past === null) return;
    playing = setInterval(() => {
      if (++past >= session.version) seek(null);
      refresh();
    }, Math.max(60, Math.min(220, 6000 / (session.version - past))));
  }

  function apply(action) {
    const {value} = action;
    switch (action.tag) {
      case "Trace": trace(value.at, value.colour, value.fill); break;
      case "Cancel": end(false); break;
      case "Commit": end(true); break;
      case "Remember":
        prefs = value;
        remember(viewKey + ".grid", String(value.grid));
        remember(viewKey + ".accessible", String(value.accessible));
        remember("colour", String(value.colour));
        break;
      case "Rename":
        session.device = deviceLabel(value) || session.device;
        remember("device", session.device);
        break;
      case "UndoLast": if (past === null && session.connection === "open") session.undoLast(); break;
      case "RedoLast": if (past === null && session.connection === "open") session.redoLast(); break;
      case "UndoStroke": if (past === null && session.connection === "open") session.undo(Number(value)); break;
      case "Seek": seek(Number(value)); break;
      case "Playback": playback(); break;
      case "GoHome": if (home) win.location.assign(home); break;
      default: throw new Error("Unknown Mosaic action " + action.tag);
    }
  }

  app = await mountHirselApp({
    canvas, a11yRoot, imeInput, sdkModule: compute,
    wasmUrl: asset("sdk/compute.wasm"),
    shaderBaseUrl: asset("ui_host_web/web/shaders"),
    fonts: ["Geist-Regular.ttf", "Geist-SemiBold.ttf"].map(name => asset("fonts/" + name)),
    setup(web, given) {
      limits = given;
      return web.sync(snapshot(), prefs, limits);
    },
    afterStep(web) {
      const actions = unwrapOutcome("take_actions", web.take_actions(limits));
      for (const action of actions) apply(action);
      if (actions.length) refresh();
    },
    onStatus(message) {
      if (message.startsWith("Stopped:")) {
        const error = doc.createElement("article");
        error.setAttribute("role", "alert");
        error.textContent = "The board stopped. Reopen Mosaic to reconnect.";
        root.replaceChildren(error);
        unmount();
      }
    },
  });

  function pulse(indices) {
    if (calm.matches || past !== null || !indices.length) return;
    flash = indices;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flash = []; refresh(); }, 650);
  }

  const stop = session.subscribe(event => {
    if (event.type === "history") pulse(event.arrived.flatMap(s => s.pixels.map(p => p.at)));
    if (event.type === "clash") pulse(event.cells);
    if (event.submitted) {
      clearTimeout(noticeTimer);
      notice = "";
      warning = false;
    }
    if (event.type === "notice" || event.state === "closed") {
      warning = event.tone === "warn" || event.state === "closed";
      notice = event.type === "notice" ? event.text : "Mosaic disconnected. Reopen the board to reconnect.";
      clearTimeout(noticeTimer);
      if (event.state === "closed") end(false);
      else noticeTimer = setTimeout(() => { notice = ""; warning = false; refresh(); }, 6000);
    }
    refresh();
  });
  const clock = setInterval(refresh, 30000);
  dark.addEventListener("change", refresh);
  refresh();

  function unmount() {
    if (disposed) return;
    disposed = true;
    stop();
    app.dispose();
    dark.removeEventListener("change", refresh);
    clearInterval(clock);
    clearInterval(playing);
    clearTimeout(noticeTimer);
    clearTimeout(flashTimer);
    void session.close();
  }
  return {unmount};
}
