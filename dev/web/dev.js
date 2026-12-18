// Hirsel Dev web workbench. See API.md for the client interface.
//
//   import { mount } from "./dev.js";
//   const app = mount(element, client, { conversationView });
//   app.unmount();

import { h, cmd, swap, modKey } from "../../web/lib/dom.js";
import { ByteMap } from "../../web/lib/text.js";
import { sigil, emptyTreeDigest, hasDigest } from "../../web/lib/digest.js";
import { Workspace, isTextDoc } from "./workspace.js";
import { conversationLink } from "../../web/lib/comparison.js";
import { renderMast, revChip } from "./views/masthead.js";
import { renderNav } from "./views/nav.js";
import { createCenter } from "./views/center.js";
import { createSide } from "./views/side.js";

const STYLE_ID = "hirsel-dev-style";
const NARROW = "(max-width: 899px)";
const THEMES = ["auto", "light", "dark"];

function ensureStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const link = doc.createElement("link");
  link.id = STYLE_ID;
  link.rel = "stylesheet";
  link.href = new URL("./dev.css", import.meta.url).href;
  doc.head.appendChild(link);
}

function safeStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function mount(element, client, { conversationView = null, review = null } = {}) {
  if (!element || !client) throw new TypeError("mount(element, client) needs both arguments");
  ensureStyle(element.ownerDocument);
  const storage = safeStorage();
  const ws = new Workspace(client, { storage, review });
  const cleanups = [];

  // ── shell ──
  const mast = h("header", { class: "mast", role: "banner" });
  const nav = h("nav", { class: "pane pane-nav", id: "hd-pane-nav", "aria-label": "Changes and files", tabindex: "-1" });
  const main = h("main", { class: "pane pane-center", id: "hd-pane-center", "aria-label": "Editor", tabindex: "-1" });
  const side = h("aside", { class: "pane pane-side", id: "hd-pane-side", "aria-label": "Compiler", tabindex: "-1" });
  const splitA = h("div", { class: "split", role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": "Resize navigator", "aria-controls": "hd-pane-nav" });
  const splitB = h("div", { class: "split", role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": "Resize side pane", "aria-controls": "hd-pane-side" });
  const work = h("div", { class: "work" }, nav, splitA, main, splitB, side);
  const status = h("footer", { class: "status" });
  const switcher = h("nav", { class: "switcher", "aria-label": "Panes" });
  const live = h("div", { class: "sr-only", "aria-live": "polite", role: "status" });
  const dialog = h("dialog", { class: "dlg", "aria-labelledby": "hd-dlg-title" });
  const bootPanel = h("div", { class: "boot" });
  const root = h("div", { class: "hd" }, mast, work, status, switcher, live, dialog);
  element.replaceChildren(root);

  const ui = {
    root,
    theme: THEMES.includes(read("theme")) ? read("theme") : "auto",
    activePane: "code",
    filter: "",
    selection: null,
    newChange: null,
    newFile: null,
    emptySigil: "",
    repaint: (...r) => paint(new Set(r)),
    home: () => leaveTo(null),
    leaveTo,
    cycleTheme() {
      ui.theme = THEMES[(THEMES.indexOf(ui.theme) + 1) % THEMES.length];
      write("theme", ui.theme);
      applyTheme();
      paint(new Set(["mast"]));
    },
    showKeys,
    confirmLand,
    confirmDiscard,
    side() { if (narrow() && !side.hidden) ui.pane("side"); },
    pane(name) {
      if (!narrow()) return;
      ui.activePane = name;
      root.dataset.pane = name;
      paintSwitcher();
    },
    focusLater(key) { queueMicrotask(() => { const t = root.querySelector(`[data-focus-key="${CSS.escape(key)}"]`); if (t) t.focus(); }); },
    focusEditorLater() { setTimeout(() => center.editor.focus(), 0); },
    conversationView,
    askAgent,
    jumpTo,
  };

  function read(k) { try { return storage ? storage.getItem(`hirsel-dev:${k}`) : null; } catch { return null; } }
  function write(k, v) { try { if (storage) storage.setItem(`hirsel-dev:${k}`, v); } catch { /* ignore */ } }

  function applyTheme() {
    if (ui.theme === "auto") delete root.dataset.theme;
    else root.dataset.theme = ui.theme;
  }
  applyTheme();

  const center = createCenter(ws, ui);
  const sidePane = createSide(ws, ui);
  main.append(bootPanel, center.el);
  side.append(sidePane.el);

  // ── widths and splitters ──
  const widths = { nav: clampNum(Number(read("nav-w")) || 272, 200, 480), side: clampNum(Number(read("side-w")) || 400, 300, 640) };
  function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function applyWidths() {
    root.style.setProperty("--nav-w", `${widths.nav}px`);
    root.style.setProperty("--side-w", `${widths.side}px`);
    splitA.setAttribute("aria-valuenow", String(widths.nav)); splitA.setAttribute("aria-valuemin", "200"); splitA.setAttribute("aria-valuemax", "480");
    splitB.setAttribute("aria-valuenow", String(widths.side)); splitB.setAttribute("aria-valuemin", "300"); splitB.setAttribute("aria-valuemax", "640");
  }
  applyWidths();
  function splitter(el, which, sign, lo, hi) {
    el.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 64 : 16;
      let v = widths[which];
      if (e.key === "ArrowLeft") v -= step * sign;
      else if (e.key === "ArrowRight") v += step * sign;
      else if (e.key === "Home") v = lo;
      else if (e.key === "End") v = hi;
      else return;
      e.preventDefault();
      widths[which] = clampNum(v, lo, hi);
      applyWidths();
      write(`${which}-w`, String(widths[which]));
    });
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      el.setPointerCapture && el.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = widths[which];
      root.classList.add("is-resizing");
      const move = (ev) => { widths[which] = clampNum(w0 + (ev.clientX - x0) * sign, lo, hi); applyWidths(); };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        root.classList.remove("is-resizing");
        write(`${which}-w`, String(widths[which]));
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
  }
  splitter(splitA, "nav", 1, 200, 480);
  splitter(splitB, "side", -1, 300, 640);

  // ── narrow layout ──
  const mq = globalThis.matchMedia ? globalThis.matchMedia(NARROW) : null;
  function narrow() { return Boolean(mq && mq.matches); }
  function applyNarrow() {
    if (narrow()) { root.dataset.narrow = ""; root.dataset.pane = ui.activePane; }
    else { delete root.dataset.narrow; delete root.dataset.pane; }
    paintSwitcher();
  }
  if (mq) {
    const onMq = () => applyNarrow();
    mq.addEventListener ? mq.addEventListener("change", onMq) : mq.addListener(onMq);
    cleanups.push(() => (mq.removeEventListener ? mq.removeEventListener("change", onMq) : mq.removeListener(onMq)));
  }
  function paintSwitcher() {
    const o = ws.state.open;
    const dirty = o ? ws.dirtyPaths().length : 0;
    const items = [["nav", "FILES"], ["code", dirty ? `CODE ●${dirty}` : "CODE"]];
    if (!side.hidden) items.push(["side", "CHECK"]);
    swap(
      switcher,
      ...items.map(([id, label]) =>
        cmd(label, () => ui.pane(id), { pressed: ui.activePane === id, key: `sw:${id}` }),
      ),
    );
    switcher.hidden = !narrow();
  }

  // ── status bar ──
  function paintStatus() {
    const s = ws.state;
    const o = s.open;
    const left = [];
    if (o) {
      const w = o.write;
      const dirty = ws.dirtyPaths().length;
      if (w && w.status === "pending") left.push(h("span", { class: "st st-busy" }, `◌ WRITING ${w.request.writes.length} FILE${w.request.writes.length === 1 ? "" : "S"}`));
      else if (w && w.status === "unknown") left.push(h("span", { class: "st st-warn" }, "? SAVE OUTCOME UNKNOWN"));
      else if (w && (w.status === "failed" || w.status === "mismatch")) left.push(h("span", { class: "st st-bad" }, "× NOT SAVED"));
      else if (dirty) left.push(h("span", { class: "st st-dirty" }, `● ${dirty} UNSAVED`));
      else if (o.lastSave) {
        left.push(h("span", { class: "st st-ok" }, `✓ SAVED ${o.lastSave.at.toTimeString().slice(0, 8)} · ${o.lastSave.tip.rev.slice(0, 8)}`), h("span", { class: "st-sub" }, "DIGEST VERIFIED"));
      } else left.push(h("span", { class: "st" }, `NO EDITS · ${o.pinned.rev.slice(0, 8)}`));
      if (o.check.status === "pending") left.push(h("span", { class: "st st-busy" }, "◌ CHECKING"));
    } else if (s.boot.status === "ready") left.push(h("span", { class: "st" }, "NO CHANGE OPEN"));
    if (s.notice) left.push(h("span", { class: `st st-${s.notice.tone}` }, s.notice.text));

    const mid = [];
    const right = [];
    const buf = o && o.active ? o.buffers.get(o.active) : null;
    if (buf && buf.status === "ready" && isTextDoc(buf.doc) && !buf.deleted) {
      mid.push(h("span", { class: "st" }, buf.path));
      const sel = ui.selection && ui.selection.path === buf.path ? ui.selection : { start: 0, end: 0 };
      const text = center.editor.value();
      if (text.length <= 2_000_000) {
        const map = new ByteMap(buf.doc, text);
        const p = map.position(sel.end);
        const bytes = sel.end !== sel.start ? ` · ${Math.abs(map.byte(sel.end) - map.byte(sel.start))} B selected` : "";
        right.push(h("span", { class: "st" }, `L${p.line}:${p.column} · byte ${map.byte(sel.end)}${bytes}`));
      }
    }
    swap(status, h("div", { class: "st-left" }, left), h("div", { class: "st-mid" }, mid), h("div", { class: "st-right" }, right));
  }

  // ── boot panel ──
  function paintBoot() {
    const b = ws.state.boot;
    bootPanel.hidden = b.status === "ready";
    center.el.hidden = b.status !== "ready";
    if (b.status === "pending") swap(bootPanel, h("p", { class: "pending boot-msg" }, "Connecting to the workspace"));
    else if (b.status === "error") {
      swap(
        bootPanel,
        h(
          "div",
          { class: "boot-fail", role: "alert" },
          h("p", { class: "eyebrow" }, b.error.code === "forbidden" ? "NOT AUTHORIZED" : "NOT CONNECTED"),
          h("h2", { class: "hero-title" }, "The workspace did not answer."),
          h("p", { class: "hero-text" }, b.error.message),
          cmd("RETRY", () => ws.boot(), { tone: "primary", key: "boot-retry" }),
        ),
      );
    }
  }

  // ── paint ──
  function paint(regions) {
    const all = regions.has("all");
    if (all) {
      side.hidden = splitB.hidden = !ws.can("compiler.check");
      work.classList.toggle("no-side", side.hidden);
      if (side.hidden && ui.activePane === "side") ui.activePane = "code";
      paintBoot();
      applyNarrow();
    }
    if (all || regions.has("mast")) renderMast(ws, mast, ui);
    if (all || regions.has("nav")) renderNav(ws, nav, ui);
    if (ws.state.boot.status === "ready") center.render(regions);
    if (!side.hidden) sidePane.render(regions);
    if (all || regions.has("status") || regions.has("center-head") || regions.has("editor") || regions.has("cursor")) paintStatus();
    if (regions.has("nav") || regions.has("status")) paintSwitcher();
    if (regions.has("announce")) { live.textContent = ""; live.textContent = ws.state.announce; }
  }
  cleanups.push(ws.on(paint));

  // ── dialogs ──
  function openDialog(title, body, actions) {
    const close = () => { if (dialog.open) dialog.close ? dialog.close() : dialog.removeAttribute("open"); if (opener && opener.isConnected) opener.focus(); };
    const opener = element.ownerDocument.activeElement;
    swap(
      dialog,
      h("h2", { class: "dlg-title", id: "hd-dlg-title" }, title),
      h("div", { class: "dlg-body" }, body),
      h("div", { class: "dlg-cmds" }, actions(close)),
    );
    if (typeof dialog.showModal === "function") { try { dialog.showModal(); } catch { dialog.setAttribute("open", ""); } }
    else dialog.setAttribute("open", "");
    const first = dialog.querySelector("button");
    if (first) first.focus();
    return close;
  }
  dialog.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dialog.close) dialog.removeAttribute("open"); });

  function showKeys() {
    const rows = [
      ...(ws.can("codebase.write") ? [[`${modKey()}S`, "Save unsaved edits as a guarded write"]] : []),
      [`${modKey()}K`, "Filter files"],
      side.hidden ? ["Alt+1 / 2", "Focus navigator or source"] : ["Alt+1 / 2 / 3", "Focus navigator, editor, compiler"],
      ["↑ ↓ ← → Home End", "Move in the file tree; open and close folders"],
      ...(ws.can("codebase.write") ? [["Tab · Shift+Tab", "Indent or outdent in the editor"]] : []),
      ["Esc then Tab", "Leave the editor with the keyboard"],
      ["← → on a divider", "Resize panes (Shift for larger steps)"],
      ["?", "This list"],
    ];
    openDialog("Keys", h("dl", { class: "keys" }, rows.map(([k, v]) => [h("dt", null, h("kbd", null, k)), h("dd", null, v)])), (close) => [cmd("CLOSE", close, { tone: "primary", key: "dlg-close" })]);
  }

  function confirmLand(retry = null) {
    const o = ws.state.open;
    const p = ws.proposal();
    const t = o && ws.state.targets.get(o.change.target);
    const review = ws.reviewLanding(retry);
    if (!review) return;
    openDialog(
      `Land ${o.change.name} on ${t.name}?`,
      [
        h("p", null, `${t.name} moves from ${t.head.rev.slice(0, 8)} to the proposed tip ${p.tip.rev.slice(0, 8)}, only if its head is still ${t.head.rev.slice(0, 8)} (generation ${t.head.generation}) when the Codebase commits.`),
        h("p", { class: "quiet-note" }, `Proposal #${p.id} by ${p.proposer}.`),
        h("p", { class: "review-check" }, ws.checkSummary()),
        h("p", { class: "quiet-note" }, "This updates Codebase only. Dev has no verified test run for this proposal."),
      ],
      (close) => [
        cmd("CANCEL", close, { key: "dlg-cancel" }),
        cmd(`LAND → ${t.name.toUpperCase()}`, () => { close(); ws.land(review); }, { tone: "primary", key: "dlg-land" }),
      ],
    );
  }

  function confirmDiscard() {
    const o = ws.state.open;
    if (!o) return;
    const n = ws.dirtyPaths().length;
    openDialog(
      o.onto ? "Cancel the rebase?" : "Discard unsaved edits?",
      h("p", null, `${n} unsaved file${n === 1 ? "" : "s"} will be dropped${o.moved ? ` and the view will follow tip ${o.moved.rev.slice(0, 8)}` : ""}. Saved revisions and retained trees are not affected.`),
      (close) => [
        cmd("DISCARD", () => { close(); ws.discardEdits(); }, { tone: "danger", key: "dlg-discard" }),
        cmd("KEEP EDITING", close, { key: "dlg-keep" }),
      ],
    );
  }

  /** Open another change (or none) without silently dropping work in the current one. */
  function leaveTo(name) {
    const o = ws.state.open;
    const go = () => {
      if (name === null) ws.closeChange();
      else ws.openChange(name);
      ui.pane("code");
    };
    if (o && o.name === name) { ui.pane("code"); return; }
    if (!o && name === null) return;
    const risk = ws.leaveRisk();
    if (!risk) { go(); return; }
    openDialog(
      `Leave ${o.change.name}?`,
      [
        h("p", null, `This change has ${risk.join(", ")}. Leaving drops ${risk.length === 1 ? "it" : "them"} from this window.`),
        h("p", { class: "quiet-note" }, "Saved revisions and retained conflict trees stay in the Codebase."),
      ],
      (close) => [
        cmd("STAY", close, { tone: "primary", key: "dlg-stay" }),
        cmd("LEAVE AND DROP", () => { close(); go(); }, { tone: "danger", key: "dlg-leave" }),
      ],
    );
  }

  // ── cross-pane actions ──
  /** Open Conversation in a separate browsing context with the saved context only. Never sends a message. */
  function askAgent(withSelection) {
    if (!ui.conversationView) return;
    const o = ws.state.open;
    let selection = null;
    if (withSelection) {
      const buf = o && o.active ? o.buffers.get(o.active) : null;
      if (!buf || buf.status !== "ready" || !isTextDoc(buf.doc)) return;
      const sel = center.editor.selection();
      const map = new ByteMap(buf.doc, buf.text);
      selection = { path: buf.path, start: map.byte(Math.min(sel.start, sel.end)), end: map.byte(Math.max(sel.start, sel.end)) };
    }
    const found = ws.agentContext(selection);
    if (found.problem) { ws.notify("warn", found.problem); return; }
    const { context, unsaved } = found;
    if (!unsaved) { openConversation(context); return; }
    openDialog(
      "Ask about the saved tip?",
      [
        h("p", null, `${unsaved} unsaved file${unsaved === 1 ? " is" : "s are"} not included. The agent reads ${context.change} at the saved tip `, revChip(o.pinned), "."),
        h("p", { class: "quiet-note" }, "Save first if the agent should see your edits."),
      ],
      (close) => [
        cmd("OPEN CONVERSATION", () => { close(); openConversation(context); }, { tone: "primary", hint: "↗", key: "dlg-conversation" }),
        cmd("KEEP EDITING", close, { key: "dlg-keep" }),
      ],
    );
  }

  function openConversation(context) {
    const n = context.selections.length;
    element.ownerDocument.defaultView.open(conversationLink(ui.conversationView, context), "_blank", "noopener,noreferrer");
    ws.say(`Opened Conversation in a new tab with ${context.change} at ${context.tip.rev.slice(0, 8)}${n ? " and the selected range" : ""}. Nothing was sent.`);
  }

  async function jumpTo(d, rev, check = null) {
    const opened = ws.state.open;
    await ws.openFile(d.path);
    if (!opened || ws.state.open !== opened || opened.active !== d.path) return;
    ui.pane("code");
    paint(new Set(["center", "editor"]));
    const o = ws.state.open;
    const buf = o.buffers.get(d.path);
    if (buf && (check ? o.check === check && ws.diagnosticsApply(d.path) : ws.canLocate(d.path, rev))) {
      const map = new ByteMap(buf.doc, buf.text);
      center.editor.reveal(map.index(d.start), map.index(d.end));
    } else {
      ws.notify("warn", "Opened the file, but it differs from the checked revision, so the range is not shown.");
    }
  }

  // ── keyboard ──
  const doc = element.ownerDocument;
  const onKey = (e) => {
    if (!root.isConnected) return;
    if (!(root.contains(e.target) || e.target === doc.body || e.target === doc.documentElement)) return;
    const mod = e.ctrlKey || e.metaKey;
    const typing = e.target.closest && e.target.closest("input, textarea, select, [contenteditable]");
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") { e.preventDefault(); ws.save(); return; }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      ui.pane("nav");
      const f = root.querySelector("#hd-file-filter");
      if (f) f.focus();
      return;
    }
    if (e.altKey && !mod && ["1", "2", "3"].includes(e.key)) {
      if (e.key === "3" && side.hidden) return;
      e.preventDefault();
      if (e.key === "1") { ui.pane("nav"); (nav.querySelector(".tree [tabindex='0']") || nav.querySelector("button, input") || nav).focus(); }
      if (e.key === "2") { ui.pane("code"); if (!center.editor.el.hidden && ws.state.open && ws.state.open.view === "source") center.editor.focus(); else main.focus(); }
      if (e.key === "3") { ui.pane("side"); (side.querySelector("[data-focus-key=run-check]") || side).focus(); }
      return;
    }
    if (e.key === "?" && !typing && !mod) { e.preventDefault(); showKeys(); }
  };
  doc.addEventListener("keydown", onKey);
  cleanups.push(() => doc.removeEventListener("keydown", onKey));

  const win = doc.defaultView;
  const onUnload = (e) => {
    const o = ws.state.open;
    if (o && ws.leaveRisk()) { e.preventDefault(); e.returnValue = ""; }
  };
  if (win) { win.addEventListener("beforeunload", onUnload); cleanups.push(() => win.removeEventListener("beforeunload", onUnload)); }

  // ── start ──
  if (hasDigest()) emptyTreeDigest().then((d) => { ui.emptySigil = sigil(d); paint(new Set(["mast"])); }).catch(() => {});
  paint(new Set(["all"]));
  ws.boot();

  return {
    unmount() {
      for (const c of cleanups.splice(0)) try { c(); } catch { /* ignore */ }
      ws.dispose();
      if (dialog.open && dialog.close) dialog.close();
      element.replaceChildren();
    },
  };
}
