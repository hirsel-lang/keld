// Center pane: source editor, review (diffs and landing), and conflict recovery.

import { h, cmd, swap, rule, modKey } from "../lib/dom.js";
import { decode, ByteMap, formatBytes } from "../lib/text.js";
import { hunks, countChanges } from "../lib/diff.js";
import { languageOf } from "../lib/hirsel.js";
import { sameRef } from "../lib/digest.js";
import { createEditor, highlightHTML } from "./editor.js";
import { revChip } from "./masthead.js";
import { isTextDoc, resolvedLines } from "../workspace.js";

export function createCenter(ws, ui) {
  const tabs = h("div", { class: "tabs center-tabs", role: "tablist", "aria-label": "Workspace views" });
  const bar = h("div", { class: "center-bar", "aria-live": "polite" });
  const fileHead = h("div", { class: "file-head" });
  const fileNote = h("div", { class: "file-note" });
  const hint = h("p", { class: "sr-only", id: "hd-editor-hint" }, "Tab indents. Press Escape, then Tab, to move focus out of the editor.");
  const editor = createEditor({
    hintId: "hd-editor-hint",
    onInput: (text) => { const o = ws.state.open; if (o && o.active) ws.edit(o.active, text); },
    onSelect: (sel) => {
      const prev = ui.selection;
      ui.selection = { path: ws.state.open && ws.state.open.active, ...sel };
      if (prev && prev.path === ui.selection.path && prev.start === sel.start && prev.end === sel.end) return;
      ui.repaint("cursor");
    },
  });
  ui.editor = editor;
  const sourceEmpty = h("div", { class: "source-empty" });
  const source = h("div", { class: "view view-source", role: "tabpanel", id: "hd-view-source", "aria-labelledby": "hd-tab-source" }, fileHead, fileNote, hint, editor.el, sourceEmpty);
  const review = h("div", { class: "view view-review", role: "tabpanel", id: "hd-view-review", "aria-labelledby": "hd-tab-review", tabindex: "0" });
  const recovery = h("div", { class: "view view-recovery", role: "tabpanel", id: "hd-view-recovery", "aria-labelledby": "hd-tab-recovery" });
  const body = h("div", { class: "center-body" }, source, review, recovery);
  const el = h("div", { class: "center-inner" }, tabs, bar, body);

  const state = { path: null, buf: null, doc: null };

  function paintEditor(force) {
    const o = ws.state.open;
    const buf = o && o.active ? o.buffers.get(o.active) : null;
    const showEditor = Boolean(buf && buf.status === "ready" && isTextDoc(buf.doc) && !buf.deleted);
    editor.el.hidden = !showEditor;
    if (!showEditor) { state.path = null; state.buf = null; return; }
    const readOnly = !buf.doc.editable || !ws.canEdit();
    if (force || state.buf !== buf || state.doc !== buf.doc || state.readOnly !== readOnly || editor.value() !== buf.text) {
      const samePath = state.path === buf.path;
      state.readOnly = readOnly;
      state.path = buf.path; state.buf = buf; state.doc = buf.doc;
      editor.setDoc({ text: buf.text, readOnly, language: languageOf(buf.path), label: `Source of ${buf.path}${readOnly ? ", read only" : ""}`, keepScroll: samePath });
    }
    editor.setMarks(diagnosticMarks(ws, buf));
  }

  function render(regions) {
    const o = ws.state.open;
    if (state.change !== o) {
      state.change = o;
      ui.reviewMode = "change";
      ui.reviewOpen = new Map();
    }
    const all = regions.has("all") || regions.has("center");
    if (all || regions.has("center-head")) {
      renderTabs(ws, ui, tabs);
    }
    if (all || regions.has("center-head") || regions.has("check")) renderBar(ws, ui, bar);
    const view = o ? o.view : "source";
    source.hidden = view !== "source";
    review.hidden = view !== "review";
    recovery.hidden = view !== "recovery";
    if (view === "source") {
      if (all || regions.has("center-head") || regions.has("editor") || regions.has("check") || regions.has("cursor")) renderFileHead(ws, ui, fileHead, fileNote, sourceEmpty);
      // center-head fires when a buffer turns dirty or clean, which decides whether ranges are drawn.
      if (all || regions.has("editor") || regions.has("check") || regions.has("center-head")) paintEditor(regions.has("editor"));
    } else if (view === "review" && (all || regions.has("check"))) renderReview(ws, ui, review);
    else if (view === "recovery" && all) renderRecovery(ws, ui, recovery);
  }

  return { el, render, editor };
}

function diagnosticMarks(ws, buf) {
  const o = ws.state.open;
  if (!ws.diagnosticsApply(buf.path)) return [];
  const map = new ByteMap(buf.doc, buf.text);
  return o.check.report.diagnostics
    .filter((d) => !d.external && d.path === buf.path)
    .map((d) => {
      const start = map.index(d.start);
      return { start, end: map.index(d.end), cls: d.severity, line: map.position(start).line };
    });
}

// ── tabs and change bar ──────────────────────────────────────────────────
function renderTabs(ws, ui, el) {
  const o = ws.state.open;
  if (!o) { swap(el); el.hidden = true; return; }
  el.hidden = false;
  const dirty = ws.dirtyPaths().length;
  const defs = [
    ["source", "SOURCE"],
    ["review", dirty ? `REVIEW ●${dirty}` : "REVIEW"],
  ];
  if (o.recovery) defs.push(["recovery", "RECOVERY"]);
  const buttons = defs.map(([id, label]) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        class: "tab" + (id === "recovery" ? " tab-alert" : ""),
        id: `hd-tab-${id}`,
        "aria-selected": String(o.view === id),
        "aria-controls": `hd-view-${id}`,
        tabindex: o.view === id ? "0" : "-1",
        dataset: { focusKey: `tab:${id}` },
        onClick: () => { o.view = id; ui.repaint("center", "all-center"); },
      },
      label,
    ),
  );
  el.onkeydown = (e) => tabKeys(e, buttons);
  swap(el, ...buttons);
}

export function tabKeys(e, buttons) {
  const i = buttons.indexOf(document.activeElement);
  if (i < 0) return;
  let j = null;
  if (e.key === "ArrowRight") j = (i + 1) % buttons.length;
  if (e.key === "ArrowLeft") j = (i - 1 + buttons.length) % buttons.length;
  if (e.key === "Home") j = 0;
  if (e.key === "End") j = buttons.length - 1;
  if (j === null) return;
  e.preventDefault();
  buttons[j].focus();
  buttons[j].click();
}

function banner(tone, title, text, ...actions) {
  return h(
    "div",
    { class: `banner banner-${tone}`, role: tone === "bad" ? "alert" : "status" },
    h("div", { class: "banner-text" }, h("strong", { class: "banner-title" }, title), text ? h("span", null, " ", text) : null),
    actions.length ? h("div", { class: "banner-cmds" }, actions) : null,
  );
}

function renderBar(ws, ui, el) {
  const o = ws.state.open;
  const out = [];
  if (o) {
    const w = o.write;
    if (w && w.status === "unknown") {
      out.push(banner("warn", "Save outcome unknown.", `${w.error.message} Your edits are still here. Reconcile reads the change and either confirms the save by digest, resends the same request, or opens recovery.`,
        cmd("RECONCILE", () => ws.reconcileWrite(), { tone: "primary", key: "reconcile" }),
        cmd("SET ASIDE", () => ws.setAsideWrite(), { key: "set-aside" })));
    } else if (w && w.status === "failed") {
      out.push(banner("bad", "Save refused.", `${w.error.message} Nothing was saved; your edits are still here.`, cmd("DISMISS", () => ws.setAsideWrite(), { key: "dismiss-write" })));
    } else if (w && w.status === "mismatch") {
      out.push(banner("bad", "Save not verified.", w.error.message,
        cmd("MERGE WITH REPORTED TIP", () => { o.write = null; ws.startRecovery({ kind: "tip", theirs: w.got }); }, { tone: "primary", key: "mismatch-merge" }),
        cmd("SET ASIDE", () => ws.setAsideWrite(), { key: "set-aside" })));
    }
    if (o.moved && !o.recovery && w?.status !== "pending" && w?.status !== "unknown") {
      out.push(banner("warn", "The draft moved.", `Someone saved ${o.moved.rev.slice(0, 8)} (g${o.moved.generation}) while you edited ${o.pinned.rev.slice(0, 8)}.`,
        ws.can("codebase.write") ? cmd("MERGE INTO MY EDITS", () => ws.startRecovery({ kind: "tip", theirs: o.moved }), { tone: "primary", key: "moved-merge" }) : null,
        cmd("DISCARD MY EDITS", () => ui.confirmDiscard(), { tone: "danger", key: "moved-discard" })));
    }
    if (o.onto && !o.recovery) {
      out.push(banner("info", `Rebased onto ${o.change.target}.`, `Edits now sit on ${o.onto.rev.slice(0, 8)}. Saving writes them with the new base; nothing is written until then.`,
        cmd("CANCEL REBASE", () => ui.confirmDiscard(), { key: "cancel-rebase" })));
    }
    if (o.action && (o.action.status === "failed" || o.action.status === "unknown")) {
      const what = o.action.kind === "land" ? "Landing" : "Proposal";
      const msg = o.action.error.code === "moved"
        ? `${o.change.target} moved to ${o.action.error.current ? o.action.error.current.rev.slice(0, 8) : "a new head"}. Rebase onto it, propose again, then land.`
        : o.action.error.message;
      const { review, request } = o.action;
      const retry = () => {
        if (!review) return ws.propose(request);
        if (review.check !== o.check) return ui.confirmLand(review);
        return ws.land(review);
      };
      out.push(banner(o.action.status === "unknown" ? "warn" : "bad", o.action.status === "unknown" ? `${what} outcome unknown.` : `${what} refused.`, msg,
        o.action.status === "unknown" ? cmd("RETRY SAME REQUEST", retry, {
          disabled: review ? !ws.canLand(review) : !ws.canPropose(request), tone: "primary", key: "action-retry",
        }) : null,
        cmd("DISMISS", () => { o.action = null; ui.repaint("center", "mast"); }, { key: "action-dismiss" })));
    }
    if (o.change.state === "landed") out.push(banner("info", "Landed.", `This change is part of ${o.change.target}. It no longer accepts writes.`));
  }
  swap(el, ...out);
  el.hidden = out.length === 0;
}

// ── source ───────────────────────────────────────────────────────────────
function crumbs(path) {
  const parts = path.split("/");
  return h("span", { class: "crumbs" }, parts.slice(0, -1).map((p) => h("span", { class: "crumb-dir" }, p, h("span", { class: "crumb-sep", "aria-hidden": "true" }, "/"))), h("span", { class: "crumb-file" }, parts[parts.length - 1]));
}

function renderFileHead(ws, ui, head, note, empty) {
  const o = ws.state.open;
  const buf = o && o.active ? o.buffers.get(o.active) : null;
  empty.hidden = Boolean(buf);
  if (!buf) {
    swap(head); swap(note); head.hidden = true; note.hidden = true;
    renderSourceEmpty(ws, ui, empty);
    return;
  }
  head.hidden = false;
  const dirty = ws.isDirty(buf);
  const canWrite = ws.canChangeFiles();
  const badges = [];
  if (buf.status === "ready" && buf.doc) {
    if (isTextDoc(buf.doc)) badges.push(`UTF-8${buf.doc.bom ? "+BOM" : ""}`, buf.doc.eol.toUpperCase());
    if (buf.doc.kind === "binary") badges.push("BINARY");
    if (buf.kind === "executable") badges.push("EXEC");
    if (buf.kind === "symlink") badges.push("SYMLINK");
    if (!dirty && buf.entry) badges.push(formatBytes(buf.entry.size));
  }
  const sel = ui.selection && ui.selection.path === buf.path ? ui.selection : null;
  const actions = [];
  if (ui.agentsView && buf.status === "ready" && isTextDoc(buf.doc) && !buf.deleted) {
    const saved = ws.canLocate(buf.path, o.pinned.rev);
    actions.push(cmd("ASK ABOUT SELECTION", () => ui.askAgent(true), {
      disabled: !sel || sel.start === sel.end || !saved,
      hint: "↗",
      title: !saved ? "Save first: agents read saved revisions"
        : "Open Agents in a new tab with this saved range. Nothing is sent until you write there.",
      key: "ask-selection",
    }));
  }
  if (canWrite && buf.status === "ready") {
    if (dirty && !buf.deleted) actions.push(cmd(buf.entry ? "REVERT" : "DISCARD", () => ws.revertFile(buf.path), { key: "revert" }));
    if (buf.deleted) actions.push(cmd("RESTORE", () => ws.restoreFile(buf.path), { key: "restore" }));
    else if (buf.kind !== "symlink") actions.push(cmd("DELETE", () => ws.deleteFile(buf.path), { tone: "danger", key: "delete" }));
  }
  swap(
    head,
    h("div", { class: "file-title" }, crumbs(buf.path), dirty ? h("span", { class: "file-dirty", title: "Unsaved edits" }, buf.deleted ? "deleted · unsaved" : buf.entry ? "edited" : "new") : null),
    h("div", { class: "file-meta" }, badges.map((b) => h("span", { class: "badge" }, b)), actions),
  );

  // notes under the head
  const notes = [];
  if (buf.status === "loading") notes.push(h("p", { class: "pending" }, "Reading ", h("code", null, buf.path)));
  else if (buf.status === "error") notes.push(banner("bad", "Could not read this file.", buf.error.message, cmd("RETRY", () => ws.retryFile(buf.path), { key: "file-retry" })));
  else if (buf.deleted) notes.push(h("div", { class: "deleted-note" }, h("p", null, "Marked for deletion. Saving removes it from the change."), canWrite ? cmd("RESTORE", () => ws.restoreFile(buf.path), { key: "restore-2" }) : null));
  else if (buf.doc.kind === "binary") notes.push(h("div", { class: "binary-note" }, h("p", { class: "binary-big" }, formatBytes(buf.doc.size ?? (buf.original ? buf.original.length : 0))), h("p", null, `${buf.doc.reason}. Shown as bytes only; it is kept exactly.`)));
  else if (buf.doc.kind === "mixed") notes.push(banner("info", "Read only.", `${buf.doc.reason}. Editing would change bytes you did not touch.`, canWrite && buf.kind !== "symlink" ? cmd("NORMALIZE TO LF", () => ws.normalize(buf.path), { key: "normalize" }) : null));
  else if (!buf.doc.editable) notes.push(banner("info", "Read only.", buf.doc.reason));
  else if (!ws.can("codebase.write") && o.change.state !== "landed") notes.push(h("p", { class: "quiet-note" }, "Read only. You can review this change."));

  if (o.check.status === "ready" && buf.status === "ready" && isTextDoc(buf.doc)) {
    const count = o.check.report.diagnostics.filter((d) => !d.external && d.path === buf.path).length;
    if (count && !ws.diagnosticsApply(buf.path)) notes.push(h("p", { class: "quiet-note" }, `${count} diagnostic${count === 1 ? "" : "s"} from the check of ${o.check.rev.slice(0, 8)} are not drawn: this buffer differs from that revision.`));
  }
  swap(note, ...notes);
  note.hidden = notes.length === 0;
}

function renderSourceEmpty(ws, ui, el) {
  const s = ws.state;
  const o = s.open;
  if (s.boot.status !== "ready") { swap(el); return; }
  if (!o) {
    const pending = ws.pendingReviews();
    swap(
      el,
      h(
        "div",
        { class: "hero" },
        s.reviewError ? h("p", { class: "fail", role: "alert" }, s.reviewError) : null,
        pending.length ? [
          h("h2", { class: "hero-title" }, "Pending review"),
          pending.map(c => {
            const p = s.proposals.get(c.proposal);
            const target = s.targets.get(p.target);
            return h("button", {type: "button", class: "pending-review", dataset: {focusKey: "proposal-" + p.id},
              onClick: () => ws.openChange(c.name, {review: true})},
              h("strong", null, "#" + p.id + " · " + c.name), revChip(p.tip),
              h("span", null, p.proposer + " → " + p.target,
                !target ? " · target unavailable" : sameRef(target.head, p.base) ? "" : " · target moved"));
          }),
        ] : [
          h("p", { class: "hero-orn", "aria-hidden": "true" }, "─── ✳ ───"),
          h("h2", { class: "hero-title" }, "Open a change to start."),
          h("p", { class: "hero-text" }, ws.can("codebase.write")
            ? "Each change has its own draft. Save a revision, then review the edits before landing them."
            : "Select a change in Files to browse its saved source or compare it with its base revision."),
        ],
        h(
          "dl",
          { class: "keys-inline" },
          [
            ...(ws.can("codebase.write") ? [[`${modKey()}S`, "save the open change"]] : []),
            [`${modKey()}K`, "filter files"],
            ws.can("compiler.check") ? ["Alt+1 2 3", "files · editor · compiler"] : ["Alt+1 2", "files · source"],
            ["?", "all keys"],
          ].map(([k, v]) => [h("dt", null, h("kbd", null, k)), h("dd", null, v)]),
        ),
      ),
    );
    return;
  }
  const marks = { add: 0, mod: 0, del: 0 };
  if (o.tree.status === "ready" && o.baseTree.status === "ready" && !o.onto) {
    const base = new Map(o.baseTree.entries.map((e) => [e.path, e]));
    const tip = new Map(o.tree.entries.map((e) => [e.path, e]));
    for (const [p, e] of tip) { const b = base.get(p); if (!b) marks.add++; else if (b.file !== e.file || b.kind !== e.kind) marks.mod++; }
    for (const p of base.keys()) if (!tip.has(p)) marks.del++;
  }
  const dirty = ws.dirtyPaths();
  const p = ws.proposal();
  swap(
    el,
    h(
      "div",
      { class: "summary" },
      h("div", { class: "summary-head" }, h("span", { class: "eyebrow" }, "SUMMARY"), h("h2", { class: "summary-title" }, o.change.name)),
      h(
        "table",
        { class: "ledger" },
        h("tbody", null,
          row("target", o.change.target),
          row("author", o.change.author),
          row("state", o.change.state),
          row("base", revChip(o.change.base)),
          row("tip", revChip(o.pinned)),
          row("vs base", o.onto ? "rebase pending" : `${marks.add} added · ${marks.mod} modified · ${marks.del} removed`),
          row("unsaved", dirty.length ? `${dirty.length} file${dirty.length === 1 ? "" : "s"}` : "none"),
          row("proposal", p ? `#${p.id} ${p.state}${sameRef(p.tip, o.pinned) ? "" : " (older tip)"}` : "none"),
        ),
      ),
      h("p", { class: "summary-hint" }, "Choose a file in the navigator, or open ", h("button", { type: "button", class: "link", onClick: () => { o.view = "review"; ui.repaint("center"); } }, "the review"), "."),
    ),
  );
}

function row(k, v) {
  return h("tr", null, h("th", { scope: "row" }, k), h("td", null, v));
}

// ── review ───────────────────────────────────────────────────────────────
function changedBetween(fromEntries, toEntries) {
  const from = new Map(fromEntries.map((e) => [e.path, e]));
  const to = new Map(toEntries.map((e) => [e.path, e]));
  const out = [];
  for (const [p, e] of to) {
    const f = from.get(p);
    if (!f) out.push({ path: p, status: "+", a: null, b: e });
    else if (f.file !== e.file || f.kind !== e.kind) out.push({ path: p, status: "M", a: f, b: e });
  }
  for (const [p, f] of from) if (!to.has(p)) out.push({ path: p, status: "−", a: f, b: null });
  return out.sort((x, y) => (x.path < y.path ? -1 : 1));
}

function renderReview(ws, ui, el) {
  const o = ws.state.open;
  const dirty = ws.dirtyPaths();
  if (o.onto) ui.reviewMode = "unsaved";
  const modes = h(
    "div",
    { class: "seg", role: "group", "aria-label": "Compare" },
    o.onto ? null : cmd("CHANGE: BASE → TIP", () => { ui.reviewMode = "change"; ui.repaint("center"); }, { pressed: ui.reviewMode === "change", key: "rv-change" }),
    cmd(`UNSAVED${dirty.length ? ` ${dirty.length}` : ""}`, () => { ui.reviewMode = "unsaved"; ui.repaint("center"); }, { pressed: ui.reviewMode === "unsaved", key: "rv-unsaved" }),
  );
  const parts = [h("div", { class: "review-head" }, modes)];
  if (ui.reviewMode === "change") {
    parts.push(landingPanel(ws, ui));
    if (o.tree.status !== "ready" || o.baseTree.status !== "ready") {
      parts.push(o.tree.status === "error" ? h("p", { class: "fail" }, o.tree.error.message) : h("p", { class: "pending" }, "Reading trees"));
    } else {
      const files = changedBetween(o.baseTree.entries, o.tree.entries);
      parts.push(rule("FILES CHANGED", String(files.length)));
      if (!files.length) parts.push(h("p", { class: "empty" }, "The tip equals the base. Nothing to review yet."));
      files.forEach((f, i) => parts.push(diffFile(ws, ui, f, i, "change")));
    }
  } else {
    parts.push(rule("UNSAVED FILES", String(dirty.length)));
    if (!dirty.length) parts.push(h("p", { class: "empty" }, o.onto ? "The rebase produced no differences from the new head. Saving moves the base only." : "No unsaved edits."));
    dirty.forEach((p, i) => {
      const b = o.buffers.get(p);
      parts.push(diffFile(ws, ui, { path: p, status: b.deleted ? "−" : b.entry ? "M" : "+", buf: b }, i, "unsaved"));
    });
  }
  swap(el, ...parts);
}

function landingPanel(ws, ui) {
  const o = ws.state.open;
  const target = ws.state.targets.get(o.change.target);
  const p = ws.proposal();
  const moved = target && !sameRef(target.head, o.change.base);
  const dirty = ws.dirtyPaths().length;
  const lines = [];
  if (o.reviewMoved) lines.push(h("p", {class: "warn", role: "alert"}, "The linked review changed. You are viewing the current change."));
  lines.push(h("p", {class: "review-check"}, ws.checkSummary()),
    h("p", {class: "quiet-note"}, "Dev has no verified test run for this revision."));
  if (ws.can("compiler.check")) lines.push(cmd("CHECK THIS TIP", () => ws.check(), {
    disabled: o.check.status === "pending" || ws.state.connection.state !== "open", key: "rv-check",
  }));
  if (o.change.state === "landed") lines.push(h("p", null, `Landed on ${o.change.target}.`));
  else {
    if (!p || p.state !== "pending") {
      lines.push(h("p", null, p ? `Proposal #${p.id} is ${p.state}. ` : "No proposal yet. ", "Proposing freezes the base and tip for landing; a later save supersedes it."));
      if (ws.can("codebase.propose")) lines.push(cmd("PROPOSE THIS TIP", () => ws.propose(), { disabled: !ws.canPropose(), title: dirty ? "Save your edits first" : undefined, key: "rv-propose" }));
    } else {
      const current = sameRef(p.tip, o.pinned);
      lines.push(h("p", null, `Proposal #${p.id} pending, by ${p.proposer}. Frozen tip `, revChip(p.tip), current ? " is the tip you see." : " is older than the tip you see; propose again."));
    }
    if (target) {
      lines.push(h("p", null, `${target.name} head `, revChip(target.head), moved ? " has moved since this change's base." : " equals this change's base."));
      if (moved && ws.can("codebase.write")) lines.push(cmd(`REBASE ONTO ${target.name.toUpperCase()}`, () => ws.rebaseOntoTarget(), { disabled: dirty > 0 || Boolean(o.recovery), title: dirty ? "Save or revert your edits first" : undefined, key: "rv-rebase" }));
      if (!moved && p && p.state === "pending" && sameRef(p.tip, o.pinned) && ws.can("codebase.land")) lines.push(cmd(`LAND → ${target.name.toUpperCase()}`, () => ui.confirmLand(), { tone: "primary", disabled: !ws.canLand(), key: "rv-land" }));
      if (!moved && p && p.state === "pending" && !ws.can("codebase.land")) lines.push(h("p", { class: "quiet-note" }, "Only the Codebase owner can land."));
    }
  }
  return h("section", { class: "panel landing", "aria-label": "Proposal and landing" }, h("h3", { class: "panel-title" }, "PROPOSAL & LANDING"), lines);
}

function diffFile(ws, ui, f, index, mode) {
  const key = `${mode}:${f.path}`;
  if (!ui.reviewOpen) ui.reviewOpen = new Map();
  const open = ui.reviewOpen.has(key) ? ui.reviewOpen.get(key) : index < 6;
  const statusName = f.status === "+" ? "added" : f.status === "M" ? "modified" : "removed";
  const bodyId = `hd-diff-${mode}-${index}`;
  const diff = open ? computeDiff(ws, ui, f, mode) : null;
  const head = h(
    "div",
    { class: "diff-head" },
    h(
      "button",
      {
        type: "button",
        class: "diff-toggle",
        "aria-expanded": String(open),
        "aria-controls": bodyId,
        dataset: { focusKey: `diff:${key}` },
        onClick: () => { ui.reviewOpen.set(key, !open); ui.repaint("center"); },
      },
      h("span", { class: "tree-twist", "aria-hidden": "true" }, open ? "▾" : "▸"),
      h("span", { class: `tm tm-${f.status === "+" ? "add" : f.status === "M" ? "mod" : "del"}`, "aria-label": statusName }, f.status),
      h("span", { class: "diff-path" }, f.path),
    ),
    diff && diff.counts ? h("span", { class: "diff-counts" }, h("span", { class: "add" }, `+${diff.counts.add}`), " ", h("span", { class: "del" }, `−${diff.counts.del}`)) : null,
    f.status !== "−" || mode === "unsaved" ? cmd("OPEN", () => { ws.openFile(f.path); ui.pane("code"); }, { key: `diff-open:${key}`, disabled: f.status === "−" && mode === "change" }) : null,
  );
  let body = null;
  if (open) {
    if (!diff || diff.status === "pending") body = h("p", { class: "pending" }, "Reading both sides");
    else if (diff.status === "error") body = h("p", { class: "fail" }, diff.error.message,
      cmd("RETRY", () => { ui.diffCache.delete(diff.key); ui.repaint("center"); }, {key: "retry-" + key}));
    else if (diff.summary) body = h("p", { class: "quiet-note" }, diff.summary);
    else body = renderHunks(diff, f.path);
  }
  const before = f.buf ? f.buf.entry?.kind : f.a?.kind;
  const after = f.buf ? (f.buf.deleted ? null : f.buf.kind) : f.b?.kind;
  const kind = before && after ? (before === after ? "" : before + " → " + after) : before || after;
  const note = kind && kind !== "file" ? h("p", { class: "quiet-note" }, kind) : null;
  return h("article", { class: "diff" }, head, open ? h("div", { class: "diff-body", id: bodyId }, note, body) : null);
}

function computeDiff(ws, ui, f, mode) {
  if (!ui.diffCache) ui.diffCache = new Map();
  if (mode === "unsaved") {
    const b = f.buf;
    if (!b.unloaded) {
      const aBytes = b.original || new Uint8Array(0);
      const bBytes = b.deleted ? new Uint8Array(0) : ws.encoded(b);
      return diffBytes(aBytes, bBytes);
    }
    f = { a: b.entry, b: null };
  }
  const key = `${f.a ? f.a.file : "-"}:${f.b ? f.b.file : "-"}`;
  const hit = ui.diffCache.get(key);
  if (hit) return hit;
  const entry = { status: "pending" };
  ui.diffCache.set(key, entry);
  Promise.all([f.a ? ws.fileBytes(f.a.file) : new Uint8Array(0), f.b ? ws.fileBytes(f.b.file) : new Uint8Array(0)])
    .then(([a, b]) => { ui.diffCache.set(key, diffBytes(a, b)); })
    .catch((e) => { ui.diffCache.set(key, { status: "error", error: e, key }); })
    .finally(() => ui.repaint("center"));
  return entry;
}

function reviewLines(text, limit) {
  const lines = [];
  for (const [line] of text.matchAll(/[^\r\n]*(?:\r\n|[\r\n])|[^\r\n]+$/g)) {
    if (lines.length === limit) return null;
    lines.push(line);
  }
  return lines;
}

function diffBytes(a, b) {
  const size = formatBytes(a.length) + " → " + formatBytes(b.length) + ".";
  const large = { status: "ready", summary: "Change too large for inline review. " + size };
  if (a.length + b.length > 2 * 1024 * 1024) return large;
  const da = decode(a, { preserveEndings: true }), db = decode(b, { preserveEndings: true });
  if (!isTextDoc(da) || !isTextDoc(db)) return { status: "ready", summary: "Binary content. " + size };
  const al = reviewLines(da.text, 40000);
  const bl = al && reviewLines(db.text, 40000 - al.length);
  if (!bl) return large;
  const hs = hunks(al, bl, 3);
  const counts = countChanges(hs);
  if (hs.reduce((n, group) => n + group.lines.length, 0) > 4000) return { ...large, counts };
  const spelling = da.bom !== db.bom ? (db.bom ? "Added UTF-8 BOM." : "Removed UTF-8 BOM.") : null;
  const showEndings = da.eol !== db.eol || da.eol === "mixed";
  return { status: "ready", al, bl, hunks: hs, counts, spelling, showEndings };
}

function renderHunks(d, path) {
  const lang = languageOf(path);
  const out = [];
  if (d.spelling) out.push(h("p", { class: "quiet-note" }, d.spelling));
  if (!d.hunks.length && !d.spelling) out.push(h("p", { class: "quiet-note" }, "No line changes."));
  for (const hk of d.hunks) {
    out.push(h("div", { class: "hunk-head" }, `@@ −${hk.aStart},${hk.aLen} +${hk.bStart},${hk.bLen} @@`));
    const lines = h("div", { class: "hunk", role: "table", "aria-label": `Lines ${hk.bStart} to ${hk.bStart + Math.max(0, hk.bLen - 1)}` });
    for (const op of hk.lines) {
      const raw = op.op === "+" ? d.bl[op.b] : d.al[op.a];
      const ending = raw.match(/(\r\n|[\n\r])$/)?.[0];
      const text = ending ? raw.slice(0, -ending.length) : raw;
      const code = h("span", { class: "dl-text" });
      code.innerHTML = highlightHTML(text, lang) || " ";
      if (!ending || d.showEndings) {
        const label = ending === "\r\n" ? "CRLF" : ending === "\n" ? "LF" : ending === "\r" ? "CR" : "No final newline";
        code.append(h("span", { class: "dl-ending" }, label));
      }
      lines.append(
        h(
          "div",
          { class: `dl dl-${op.op === "+" ? "add" : op.op === "-" ? "del" : "ctx"}`, role: "row" },
          h("span", { class: "dl-n", role: "cell", "aria-label": op.a !== undefined ? `old ${op.a + 1}` : "added" }, op.a !== undefined ? String(op.a + 1) : ""),
          h("span", { class: "dl-n", role: "cell", "aria-label": op.b !== undefined ? `new ${op.b + 1}` : "removed" }, op.b !== undefined ? String(op.b + 1) : ""),
          h("span", { class: "dl-sign", role: "cell", "aria-hidden": "true" }, op.op === "=" ? " " : op.op === "-" ? "−" : "+"),
          h("span", { role: "cell" }, code),
        ),
      );
    }
    out.push(lines);
  }
  return out;
}

// ── recovery ─────────────────────────────────────────────────────────────
function renderRecovery(ws, ui, el) {
  const o = ws.state.open;
  const r = o.recovery;
  if (!r) { swap(el); return; }
  const intro = {
    tip: r.conflict !== null && r.conflict !== undefined
      ? `Another writer saved this change while you were editing. Your tree is retained as conflict #${r.conflict}, so nothing is lost. Merge your edits onto their tip.`
      : "The draft moved past the revision you were editing. Merge your edits onto the newer tip.",
    target: `Rebase this change's edits onto the current head of ${r.target}. Where both sides touched the same lines, choose.`,
    restore: `Bring retained tree #${r.conflict} back as unsaved edits on the tip you see.`,
  }[r.kind];
  const parts = [
    h(
      "div",
      { class: "recovery-head" },
      h("span", { class: "eyebrow" }, r.kind === "target" ? "REBASE" : r.kind === "restore" ? "RESTORE" : "CONFLICT RECOVERY"),
      h("p", { class: "recovery-lede" }, intro),
      h("p", { class: "recovery-refs" }, "onto ", revChip(r.theirs)),
    ),
  ];
  if (r.status === "loading") parts.push(h("p", { class: "pending" }, "Reading the three trees"));
  else if (r.status === "applying") {
    parts.push(h("p", { class: "pending" }, "Reading the saved files for your merge"),
      cmd("CANCEL", () => ws.cancelRecovery(), { key: "rec-cancel" }));
  } else if (r.status === "error") {
    parts.push(banner("bad", "Recovery could not start.", r.error.message, cmd("RETRY", () => ws.startRecovery({ kind: r.kind, theirs: r.theirs, conflict: r.conflict, conflictRec: ws.state.conflicts.find((c) => c.id === r.conflict) }), { key: "rec-retry" }), cmd("CLOSE", () => ws.cancelRecovery(), { key: "rec-close" })));
  } else {
    if (r.error) parts.push(banner("bad", "The merge could not be loaded.", r.error.message + " Your edits and choices are intact. Apply again to retry."));
    const unresolved = r.files.filter((f) => !ws.fileResolved(f)).length;
    const list = h(
      "ul",
      { class: "rec-files", role: "list", "aria-label": "Files to merge" },
      r.files.map((f, i) =>
        h(
          "li",
          null,
          h(
            "button",
            {
              type: "button",
              class: "rec-file" + (i === r.activeIndex ? " is-active" : ""),
              "aria-current": i === r.activeIndex ? "true" : undefined,
              dataset: { focusKey: `rec-file:${i}` },
              onClick: () => ws.focusRecoveryFile(i),
            },
            h("span", { class: `rec-state ${ws.fileResolved(f) ? "is-ok" : "is-open"}`, "aria-hidden": "true" }, ws.fileResolved(f) ? "✓" : "!"),
            h("span", { class: "rec-path" }, f.path),
            h("span", { class: "rec-why" }, f.why),
          ),
        ),
      ),
    );
    const f = r.files[r.activeIndex];
    const detail = f ? recoveryDetail(ws, r, f, r.activeIndex) : h("p", { class: "empty" }, "No files to merge.");
    parts.push(h("div", { class: "rec-grid" }, h("div", { class: "rec-side" }, rule("FILES", `${r.files.length - unresolved}/${r.files.length}`), list), h("div", { class: "rec-detail" }, detail)));
    parts.push(
      h(
        "div",
        { class: "rec-foot" },
        h("p", { class: "quiet-note" }, unresolved ? `${unresolved} file${unresolved === 1 ? "" : "s"} need a decision.` : "Applying loads the result as unsaved edits. Nothing is written until you save."),
        cmd("APPLY AS UNSAVED EDITS", () => ws.applyRecovery(), { tone: "primary", disabled: unresolved > 0, key: "rec-apply" }),
        cmd("CANCEL", () => ws.cancelRecovery(), { key: "rec-cancel" }),
      ),
    );
  }
  swap(el, ...parts);
}

function describe(side) {
  if (side.deleted) return "deleted";
  const d = decode(side.bytes);
  const detail = isTextDoc(d) ? "text" : "binary";
  return `${side.kind} · ${detail} · ${formatBytes(side.bytes.length)}`;
}

function recoveryDetail(ws, r, f, fi) {
  const lang = languageOf(f.path);
  if (f.mode === "auto") {
    return h("div", { class: "rec-auto" }, h("h3", { class: "panel-title" }, f.path), h("p", null, `${f.why}. No decision needed.`));
  }
  if (f.mode === "file") {
    const opt = (choice, label, side) =>
      h(
        "label",
        { class: "choice" + (f.choice === choice ? " is-chosen" : "") },
        h("input", { type: "radio", name: `rec-${fi}`, checked: f.choice === choice, onChange: () => ws.choose(fi, 0, choice) }),
        h("span", { class: "choice-label" }, label),
        h("span", { class: "choice-desc" }, describe(side)),
      );
    return h(
      "fieldset",
      { class: "rec-whole" },
      h("legend", { class: "panel-title" }, `${f.path}: ${f.why}`),
      opt("mine", "KEEP MINE", f.mine),
      opt("theirs", r.kind === "target" ? `KEEP ${r.target.toUpperCase()}` : "TAKE THEIRS", f.theirs),
    );
  }
  const theirsName = r.kind === "target" ? r.target.toUpperCase() : r.kind === "restore" ? "CURRENT TIP" : "THEIRS";
  const mineName = r.kind === "restore" ? "RETAINED" : "MINE";
  const blocks = [];
  let conflictNo = 0;
  const total = f.regions.filter((x) => x.conflict).length;
  f.regions.forEach((reg, ri) => {
    if (reg.ok) {
      const n = reg.ok.length;
      const show = n <= 6 ? reg.ok : reg.ok.slice(0, 3).concat([null], reg.ok.slice(-3));
      blocks.push(h("div", { class: "rec-ok" }, show.map((line) => (line === null ? h("div", { class: "rec-fold" }, `··· ${n - 6} unchanged lines ···`) : codeLine(line, lang)))));
      return;
    }
    conflictNo++;
    const c = reg.conflict;
    const choice = f.choices[ri];
    const name = `rec-${fi}-${ri}`;
    const radio = (val, label) =>
      h("label", { class: "chip" + (choice === val ? " is-chosen" : "") }, h("input", { type: "radio", name, checked: choice === val, onChange: () => ws.choose(fi, ri, val) }), h("span", null, label));
    blocks.push(
      h(
        "fieldset",
        { class: "rec-conflict" + (choice ? " is-resolved" : "") },
        h("legend", { class: "rec-conflict-title" }, `OVERLAP ${conflictNo}/${total}`),
        h(
          "div",
          { class: "rec-sides" },
          h("div", { class: "rec-pane rec-mine" }, h("div", { class: "rec-pane-label" }, mineName), c.mine.length ? c.mine.map((l) => codeLine(l, lang)) : h("p", { class: "quiet-note" }, "(removed these lines)")),
          h("div", { class: "rec-pane rec-theirs" }, h("div", { class: "rec-pane-label" }, theirsName), c.theirs.length ? c.theirs.map((l) => codeLine(l, lang)) : h("p", { class: "quiet-note" }, "(removed these lines)")),
        ),
        h("div", { class: "rec-choose", role: "radiogroup", "aria-label": `Resolve overlap ${conflictNo}` }, radio("mine", `KEEP ${mineName}`), radio("theirs", `KEEP ${theirsName}`), radio("both", "BOTH, MINE FIRST")),
      ),
    );
  });
  const resolved = ws.fileResolved(f);
  return h(
    "div",
    { class: "rec-text" },
    h("h3", { class: "panel-title" }, `${f.path}: ${f.why}`),
    blocks,
    resolved ? h("p", { class: "quiet-note" }, `Result: ${resolvedLines(f).length} lines. You can still edit after applying.`) : null,
  );
}

function codeLine(text, lang) {
  const el = h("div", { class: "code-line" });
  el.innerHTML = highlightHTML(text, lang) || " ";
  return el;
}
