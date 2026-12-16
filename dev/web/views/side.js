// Side pane: the Lash thread and composer, and compiler details.

import { h, cmd, swap, rule, relTime, clock, modKey } from "../lib/dom.js";
import { ByteMap } from "../lib/text.js";
import { revChip } from "./masthead.js";
import { tabKeys } from "./center.js";

export function createSide(ws, ui) {
  const tabs = h("div", { class: "tabs side-tabs", role: "tablist", "aria-label": "Assistants" });
  const lash = h("div", { class: "view view-lash", role: "tabpanel", id: "hd-view-lash", "aria-labelledby": "hd-tab-lash" });
  const compiler = h("div", { class: "view view-compiler", role: "tabpanel", id: "hd-view-compiler", "aria-labelledby": "hd-tab-compiler", tabindex: "0" });
  const el = h("div", { class: "side-inner" }, tabs, lash, compiler);
  const lashParts = createLash(ws, ui, lash);

  function render(regions) {
    const all = regions.has("all") || regions.has("side");
    if (all) renderSideTabs(ws, ui, tabs);
    lash.hidden = ui.sideTab !== "lash";
    compiler.hidden = ui.sideTab !== "compiler";
    if (ui.sideTab === "lash" && (all || regions.has("lash") || regions.has("center"))) lashParts.render();
    if (ui.sideTab === "compiler" && (all || regions.has("check") || regions.has("center") || regions.has("center-head"))) renderCompiler(ws, ui, compiler);
  }
  return { el, render };
}

function renderSideTabs(ws, ui, el) {
  const o = ws.state.open;
  const defs = [["lash", "LASH"], ["compiler", "COMPILER"]];
  const buttons = defs.map(([id, label]) => {
    let suffix = "";
    if (id === "lash" && o && o.lash.convo && o.lash.convo.thread && o.lash.convo.thread.state === "working") suffix = " ◌";
    if (id === "compiler" && o && o.check.status === "ready") {
      const e = o.check.report.diagnostics.filter((d) => d.severity === "error").length;
      suffix = e ? ` ${e}E` : "";
    }
    return h(
      "button",
      {
        type: "button", role: "tab", class: "tab", id: `hd-tab-${id}`,
        "aria-selected": String(ui.sideTab === id), "aria-controls": `hd-view-${id}`,
        tabindex: ui.sideTab === id ? "0" : "-1", dataset: { focusKey: `stab:${id}` },
        onClick: () => ui.side(id),
      },
      label + suffix,
    );
  });
  el.onkeydown = (e) => tabKeys(e, buttons);
  swap(el, ...buttons);
}

// ── Lash ─────────────────────────────────────────────────────────────────
function richText(text) {
  const out = [];
  const parts = text.split(/```/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const nl = part.indexOf("\n");
      const body = nl >= 0 && /^[\w+-]*$/.test(part.slice(0, nl)) ? part.slice(nl + 1) : part;
      out.push(h("pre", { class: "msg-code" }, body.replace(/\n$/, "")));
      return;
    }
    for (const para of part.split(/\n{2,}/)) {
      if (!para.trim()) continue;
      const p = h("p", null);
      para.split(/(`[^`\n]+`)/).forEach((seg) => {
        if (seg.startsWith("`") && seg.endsWith("`") && seg.length > 2) p.append(h("code", null, seg.slice(1, -1)));
        else p.append(document.createTextNode(seg));
      });
      out.push(p);
    }
  });
  return out;
}

function createLash(ws, ui, el) {
  const threads = h("div", { class: "threads" });
  const log = h("div", { class: "log", role: "log", "aria-live": "polite", "aria-relevant": "additions text", "aria-label": "Conversation", tabindex: "0" });
  const chips = h("div", { class: "ctx" });
  const input = h("textarea", {
    class: "composer-input field",
    id: "hd-composer",
    rows: "3",
    placeholder: "Ask Lash about this change",
    "aria-describedby": "hd-composer-hint",
    dataset: { focusKey: "composer" },
  });
  const sendBtn = h("button", { type: "submit", class: "cmd cmd-primary", dataset: { focusKey: "send" } }, h("span", { class: "cmd-label" }, "SEND", h("kbd", { class: "cmd-hint", "aria-hidden": "true" }, "↵")));
  const stopSlot = h("span", { class: "stop-slot" });
  const composerHint = h("p", { class: "composer-hint", id: "hd-composer-hint" }, "Enter sends · Shift+Enter new line");
  const form = h(
    "form",
    { class: "composer", "aria-label": "Message Lash" },
    h("label", { class: "sr-only", for: "hd-composer" }, "Message"),
    chips,
    input,
    h("div", { class: "composer-foot" }, composerHint, stopSlot, sendBtn),
  );
  const empty = h("div", { class: "lash-empty" });
  el.append(threads, log, form, empty);

  input.addEventListener("input", () => {
    ws.setComposer(input.value);
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit", { cancelable: true })); }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!input.value.trim() || sendBtn.disabled || form.hidden) return;
    ws.send();
    input.style.height = "auto";
  });

  let stick = true;
  log.addEventListener("scroll", () => { stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40; });

  function render() {
    const s = ws.state;
    const o = s.open;
    const canRead = ws.can("lash.read");
    const canSend = ws.can("lash.send");
    if (!o || !canRead) {
      threads.hidden = log.hidden = form.hidden = true;
      empty.hidden = false;
      swap(empty, h("p", { class: "empty" }, !canRead && s.session ? "This sign-in does not include Lash." : "Open a change to work on it with Lash."));
      return;
    }
    empty.hidden = true;
    threads.hidden = log.hidden = false;
    form.hidden = !canSend || o.change.state === "landed";
    const l = o.lash;
    const op = l.operation;
    sendBtn.disabled = !ws.canSend();
    const stale = ws.staleSelections();
    composerHint.textContent = stale
      ? "Remove or reselect ranges from the previous tip."
      : "Enter sends · Shift+Enter new line";

    // threads strip
    const strip = [];
    if (l.threads.status === "pending" && !l.threads.list) strip.push(h("p", { class: "pending" }, "Reading threads"));
    else if (l.threads.status === "error") strip.push(h("div", { class: "fail", role: "alert" }, h("p", null, l.threads.error.message), cmd("RETRY", () => ws.loadThreads(), { key: "threads-retry" })));
    else {
      const list = l.threads.list || [];
      strip.push(
        h(
          "div",
          { class: "thread-row" },
          h("label", { class: "sr-only", for: "hd-thread-select" }, "Thread"),
          list.length
            ? h(
                "select",
                {
                  class: "field thread-select",
                  id: "hd-thread-select", disabled: Boolean(op),
                  dataset: { focusKey: "thread-select" },
                  onChange: (e) => (e.target.value === "" ? ws.newThread() : ws.openThread(e.target.value)),
                },
                list.map((t) => h("option", { value: t.id, selected: t.id === l.activeId ? "" : undefined }, `${t.state === "working" ? "◌ " : t.state === "failed" ? "× " : ""}${t.title}${t.updatedAt ? " · " + relTime(t.updatedAt) : ""}`)),
                canSend ? h("option", { value: "", selected: l.activeId ? undefined : "" }, "+ new thread") : null,
              )
            : h("span", { class: "thread-none" }, "No threads for this change yet."),
          canSend && l.activeId && !op && o.change.state !== "landed" ? cmd("NEW", () => { ws.newThread(); input.focus(); }, { key: "thread-new" }) : null,
        ),
      );
    }
    const selected = l.convo?.thread;
    if (op) {
      const fork = op.intent.kind === "fork";
      strip.push(op.status === "pending"
        ? h("p", { class: "pending", role: "status" }, fork ? "Opening fork" : "Removing session")
        : h("div", { class: "fail", role: "alert" },
          h("p", null, op.error.message),
          op.status === "unknown" || op.error.code === "unavailable"
            ? cmd(fork ? "RETRY SAME FORK" : "RETRY REMOVAL", () => ws.manageSession(op.intent), { key: "thread-retry-op" }) : null,
          cmd("RELOAD LIST", () => ws.dismissSessionAction(), { key: "thread-reload" })));
    } else if (selected?.birth && l.convo?.status === "ready" && (ws.can("lash.fork") || ws.can("lash.remove"))) {
      const disabled = selected.state === "working" || l.outbox.length > 0;
      strip.push(h("div", { class: "thread-actions" },
        h("span", { class: "thread-version", title: selected.birth }, selected.id.slice(-8), " · v", selected.version),
        ws.can("lash.fork") && o.change.state !== "landed"
          ? cmd("FORK", () => ui.confirmSession("fork"), { disabled, key: "thread-fork" }) : null,
        ws.can("lash.remove")
          ? cmd("REMOVE", () => ui.confirmSession("remove"), { disabled, key: "thread-remove" }) : null));
    }
    swap(threads, ...strip);

    // conversation
    const items = [];
    const c = l.convo;
    if (!c) {
      items.push(h("div", { class: "log-intro" }, h("p", { class: "eyebrow" }, "NEW THREAD"), h("p", null, `Lash reads the saved tip `, revChip(o.pinned), ` of ${o.name} and any ranges you attach. Lash can open a separate change and propose it for review. Only the project owner can land it.`)));
    } else if (c.status === "pending") items.push(h("p", { class: "pending" }, "Reading thread"));
    else if (c.status === "error") items.push(h("div", { class: "fail", role: "alert" }, h("p", null, c.error.message), cmd("RETRY", () => ws.openThread(l.activeId), { key: "thread-retry" })));
    else {
      if (!c.messages.length) items.push(h("p", { class: "empty" }, "No messages yet."));
      for (const m of c.messages) items.push(message(ws, ui, m));
      if (c.thread && c.thread.state === "failed") items.push(h("p", { class: "msg-fail" }, "The thread stopped with a failure. Send a message to continue."));
    }
    for (const it of l.outbox.filter((x) => (x.thread || null) === (l.activeId || null))) items.push(outboxItem(ws, it));
    swap(log, ...items);
    if (stick) log.scrollTop = log.scrollHeight;

    // composer
    if (input.value !== l.composer.text) input.value = l.composer.text;
    swap(
      chips,
      h("span", { class: "ctx-chip ctx-fixed", title: "Lash sees this saved tip" }, "@ ", revChip(o.pinned, { gen: false })),
      ...l.composer.selections.map((sel, i) =>
        h(
          "span",
          { class: "ctx-chip" },
          `${sel.path} ${stale || !ws.canLocate(sel.path, o.pinned.rev) ? `bytes ${sel.start}–${sel.end}` : rangeLabel(ws, sel)}`,
          h("button", { type: "button", class: "ctx-x", "aria-label": `Remove ${sel.path} range`, onClick: () => ws.detachSelection(i) }, "×"),
        ),
      ),
    );
    const working = c?.status === "ready" && c.thread?.state === "working";
    swap(stopSlot, working && canSend ? cmd("STOP", () => ws.interrupt(), { tone: "danger", key: "stop" }) : null);
  }
  return { render };
}

function rangeLabel(ws, sel) {
  const buf = ws.state.open.buffers.get(sel.path);
  if (!buf || !buf.doc || buf.doc.kind === "binary") return `bytes ${sel.start}–${sel.end}`;
  const map = new ByteMap(buf.doc, buf.text);
  const a = map.position(map.index(sel.start)).line, b = map.position(map.index(sel.end)).line;
  return a === b ? `L${a}` : `L${a}–${b}`;
}

function message(ws, ui, m) {
  const who = m.role === "user" ? "YOU" : m.role === "agent" ? "LASH" : `TOOL · ${m.tool ? m.tool.name : "call"}`;
  const body = [];
  if (m.role === "tool" && m.tool) {
    body.push(
      h(
        "p",
        { class: "tool-sum" },
        h("span", { class: `tool-outcome ${m.tool.outcome === "error" ? "is-bad" : "is-ok"}`, "aria-hidden": "true" }, m.tool.outcome === "error" ? "×" : "→"),
        " ",
        m.tool.summary,
      ),
    );
    if (m.tool.path && ws.state.open && ws.paths().includes(m.tool.path)) {
      body.push(h("button", { type: "button", class: "link", onClick: () => { ws.openFile(m.tool.path); ui.pane("code"); } }, m.tool.path));
    }
    if (m.tool.ref) body.push(h("p", { class: "tool-ref" }, "wrote ", revChip(m.tool.ref)));
  }
  if (m.text) body.push(...richText(m.text));
  if (m.state === "streaming") body.push(h("span", { class: "caret", "aria-hidden": "true" }, "▍"));
  if (m.state === "failed" || m.error) body.push(h("p", { class: "msg-fail" }, m.error || "This step failed."));
  return h(
    "article",
    { class: `msg msg-${m.role}` + (m.state === "pending" ? " is-pending" : ""), "aria-label": `${who}, ${clockOf(m.at)}` },
    h("header", { class: "msg-head" }, h("span", { class: "msg-who" }, who), h("time", { class: "msg-at", datetime: m.at }, clockOf(m.at))),
    h("div", { class: "msg-body" }, body),
  );
}

function clockOf(iso) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : clock(new Date(t));
}

function outboxItem(ws, it) {
  const status = it.status === "sending" ? "SENDING" : it.status === "unknown" ? "NOT CONFIRMED" : "NOT SENT";
  return h(
    "article",
    { class: "msg msg-user is-pending", "aria-label": `You, ${status.toLowerCase()}` },
    h("header", { class: "msg-head" }, h("span", { class: "msg-who" }, "YOU"), h("span", { class: `msg-at ${it.status === "sending" ? "" : "is-bad"}` }, status)),
    h("div", { class: "msg-body" }, richText(it.text)),
    it.error ? h("p", { class: "msg-fail" }, it.error.message) : null,
    it.status === "sending"
      ? null
      : h(
          "div",
          { class: "msg-cmds" },
          it.status === "unknown" ? cmd("RETRY SAME MESSAGE", () => ws.send(it.localId), { tone: "primary", key: `ob-retry:${it.localId}` }) : null,
          cmd("EDIT", () => ws.discardOutbox(it.localId, true), { key: `ob-edit:${it.localId}` }),
          cmd("DISCARD", () => ws.discardOutbox(it.localId, false), { key: `ob-discard:${it.localId}` }),
        ),
  );
}

// ── compiler ─────────────────────────────────────────────────────────────
function renderCompiler(ws, ui, el) {
  const s = ws.state;
  const o = s.open;
  if (!ws.can("compiler.check")) {
    swap(el, rule("COMPILER"), h("p", { class: "empty" }, "The compiler service is not connected to this workspace. Checks will appear here when it is granted."));
    return;
  }
  if (!o) { swap(el, rule("COMPILER"), h("p", { class: "empty" }, "Open a change to check it.")); return; }
  const c = o.check;
  const dirty = ws.dirtyPaths().length;
  const parts = [
    h(
      "div",
      { class: "check-head" },
      c.status === "pending"
        ? cmd("STOP CHECK", () => ws.stopCheck(), { key: "run-check" })
        : cmd("CHECK SAVED TIP", () => ws.check(), { tone: "primary", key: "run-check" }),
      revChip(o.pinned),
    ),
  ];
  if (ws.can("compiler.query")) parts.push(symbolLookup(ws, ui, o));
  if (dirty) parts.push(h("p", { class: "quiet-note" }, `${dirty} unsaved file${dirty === 1 ? "" : "s"} not included. Checks read saved revisions only.`));
  if (c.status === "idle") parts.push(h("p", { class: "empty" }, "No check has run for this change in this session."));
  else if (c.status === "pending") {
    const p = c.progress;
    parts.push(h("p", { class: "pending", role: "status" }, "Checking ", revChip(c.rev),
      p ? h("span", { class: "check-progress", dataset: { index: p.index } },
        " · " + p.index + " of " + p.total + " · " + p.workspace) : null));
  } else if (c.status === "stopped") parts.push(h("p", { class: "quiet-note" }, "Check stopped. No verdict for ", revChip(c.rev), "."));
  else if (c.status === "error") parts.push(h("div", { class: "fail", role: "alert" }, h("p", null, c.error.message), cmd("RETRY", () => ws.check(), { key: "check-retry" })));
  else parts.push(...reportView(ws, ui, c));
  swap(el, ...parts);
}

function symbolLookup(ws, ui, o) {
  const q = o.lookup;
  const path = o.active;
  const ready = path?.endsWith(".hirsel") && ws.canLocate(path, o.pinned.rev);
  const input = h("input", {
    type: "search", class: "field", value: o.symbol, "aria-label": "Symbol name",
    placeholder: "Type a name or select it in the editor",
    dataset: { focusKey: "symbol-search" },
    onInput: event => { o.symbol = event.target.value; },
    onKeydown: event => {
      if (event.key === "Enter" && ready && q.status !== "pending") {
        event.preventDefault();
        ws.lookup("References", ui.selection);
      }
    },
  });
  const commands = [["Definition", "DEFINITION HERE"], ["References", "REFERENCES"],
                    ["Dependents", "DEPENDENTS"], ["Authority", "AUTHORITY"]];
  const box = h("section", { class: "symbols", "aria-label": "Look up a symbol" },
    rule("SYMBOL", ready ? path.split("/").at(-1) : null),
    ready ? [
      input,
      h("div", { class: "symbol-actions" }, commands.map(([kind, label]) =>
        cmd(label, () => ws.lookup(kind, ui.selection), {
          key: "lookup-" + kind, disabled: q.status === "pending",
          title: kind === "Definition" ? "Find the definition at the editor cursor"
            : kind === "Dependents" ? "Find direct and transitive dependents" : undefined,
        }))),
    ] : h("p", { class: "quiet-note" }, "Open a saved .hirsel file to look up symbols in its workspace."),
  );
  if (q.status === "pending") box.append(h("p", { class: "pending", role: "status" }, "Looking up ", q.question.kind.toLowerCase(), "…"));
  if (q.status === "error") box.append(h("p", { class: "fail", role: "alert" }, q.error.message));
  if (q.status !== "ready") return box;

  const r = q.report;
  const current = o.pinned.rev === q.rev && o.treeRef.rev === q.rev && !o.onto;
  const gaps = r.members.filter(m => m.coverage !== "complete");
  const complete = r.members.length > 0 && !gaps.length && !r.truncated;
  const label = q.question.kind === "Definition" ? q.question.path + " · byte " + q.question.offset : q.question.symbol;
  const results = h("div", { class: "symbol-result" },
    rule(q.question.kind.toUpperCase(), q.rev.slice(0, 8)),
    h("strong", null, r.definition || label),
    h("p", { class: "quiet-note" }, r.workspace + " · " + r.resolution.toLowerCase()),
  );
  if (!current) results.append(h("p", { class: "quiet-note warn" }, "The saved tip moved. Run the query again."));
  if (!complete) results.append(h("p", { class: "quiet-note warn" },
    "Incomplete coverage. There may be more results.",
    gaps.map(m => h("span", { class: "symbol-gap" }, m.package + " · " + (m.reason || m.coverage)))));
  if (r.resolution === "Ambiguous") results.append(h("p", null, "Several definitions match. Use the full name."));
  if (q.question.kind === "Authority" && r.resolution === "Resolved") {
    if (!r.authority) results.append(h("p", null, "No authority information is available for this definition."));
    else {
      const a = r.authority;
      if (a.unresolved) results.append(h("p", { class: "quiet-note warn" }, a.unresolved));
      for (const [field, title] of [["kinds", "Reaches"], ["operations", "Operations"], ["takes", "Takes"],
        ["returns", "Returns"], ["provided", "Provides"], ["contained", "Contains"]]) {
        if (a[field].length) results.append(h("p", null, h("b", null, title + " "), a[field].join(", ")));
      }
      for (const w of a.witnesses) results.append(h("p", {class: "quiet-note"}, w.kind + " → " + w.path));
      if (!a.kinds.length && complete && !a.unresolved) results.append(h("p", null, "No capability operations reached."));
    }
  } else if (r.sites.length === 0 && r.resolution === "Resolved" && complete) {
    results.append(h("p", null, "No matching sites in this workspace."));
  }
  r.sites.forEach((site, index) => {
    const canJump = current && !site.external && (!o.buffers.has(site.path) || ws.canLocate(site.path, q.rev));
    results.append(h("button", {
      type: "button", class: "symbol-site", disabled: !canJump, dataset: {focusKey: "site-" + index},
      onClick: () => ui.jumpTo(site, q.rev),
    }, site.definition !== r.definition ? h("strong", null, site.definition) : null,
    h("span", null, site.path + " · byte " + site.start),
    site.external ? h("span", {class: "quiet-note"}, "Pinned library") : null));
  });
  box.append(results);
  return box;
}

function coverageTable(members) {
  const table = h("table", { class: "ledger coverage" },
    h("thead", null, h("tr", null, h("th", { scope: "col" }, "entry"), h("th", { scope: "col" }, "coverage"))));
  for (const [workspace, rows] of Map.groupBy(members, m => m.workspace)) {
    const body = h("tbody");
    const shared = workspace && rows.length > 1 && rows[0].reason &&
      rows.every(m => m.coverage === "unavailable" && m.reason === rows[0].reason);
    if (workspace) {
      body.append(h("tr", null, h("th", {scope: "rowgroup", colspan: 2},
        workspace, shared ? h("span", { class: "cov-reason" }, " · " + rows[0].reason) : null)));
    }
    for (const m of rows) {
      body.append(h("tr", null, h("td", null, m.package),
        h("td", { class: "cov cov-" + m.coverage }, m.coverage,
          !shared && m.reason ? h("span", { class: "cov-reason" }, " · " + m.reason) : null)));
    }
    table.append(body);
  }
  return table;
}

function reportView(ws, ui, c) {
  const o = ws.state.open;
  const r = c.report;
  const out = [];
  if (r.rev !== o.pinned.rev) out.push(h("p", { class: "quiet-note warn" }, "This report is for ", revChip(r.rev, { gen: false }), "; the tip has moved since. Run the check again."));
  const complete = r.members.length > 0 && r.members.every((m) => m.coverage === "complete") && !r.truncated;
  const counts = { error: 0, warning: 0, note: 0 };
  for (const d of r.diagnostics) counts[d.severity] = (counts[d.severity] || 0) + 1;
  let verdict;
  if (!r.diagnostics.length && complete) verdict = h("p", { class: "verdict verdict-ok" }, "✓ No diagnostics. Every member was fully covered.");
  else if (!r.diagnostics.length) verdict = h("p", { class: "verdict verdict-warn" }, r.truncated
    ? "The report is incomplete. Some diagnostics were omitted."
    : "Coverage is incomplete. See the affected entries below.");
  else verdict = h("p", { class: `verdict ${counts.error ? "verdict-bad" : "verdict-warn"}` }, `${counts.error} error${counts.error === 1 ? "" : "s"} · ${counts.warning} warning${counts.warning === 1 ? "" : "s"} · ${counts.note} note${counts.note === 1 ? "" : "s"}`);
  out.push(verdict);
  if (r.truncated && r.diagnostics.length) out.push(h("p", { class: "quiet-note warn" }, "The report was truncated. More diagnostics exist."));

  const covered = r.members.filter(m => m.coverage === "complete").length;
  out.push(rule("COVERAGE", covered + " of " + r.members.length + " complete"));
  if (!r.members.length) out.push(h("p", { class: "quiet-note warn" }, "The report names no members."));
  else out.push(coverageTable(r.members));

  if (r.diagnostics.length) {
    out.push(rule("DIAGNOSTICS", String(r.diagnostics.length)));
    const byPath = new Map();
    for (const d of r.diagnostics) {
      if (!byPath.has(d.path)) byPath.set(d.path, []);
      byPath.get(d.path).push(d);
    }
    for (const [path, list] of [...byPath].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      out.push(h("h4", { class: "diag-path" }, path));
      out.push(h("ul", { class: "diags", role: "list" }, list.sort((a, b) => a.start - b.start).map((d, i) => diagItem(ws, ui, d, `${path}:${i}`))));
    }
  }
  out.push(h("p", { class: "quiet-note" }, `Checked at ${clock(c.at)} · ${r.diagnostics.length} diagnostics · ${modKey()}S then CHECK to re-run after saving.`));
  return out;
}

function diagLocation(ws, d) {
  const o = ws.state.open;
  const buf = o.buffers.get(d.path);
  if (buf && ws.diagnosticsApply(d.path)) {
    const map = new ByteMap(buf.doc, buf.text);
    const p = map.position(map.index(d.start));
    return `L${p.line}:${p.column}`;
  }
  return `byte ${d.start}`;
}

function diagItem(ws, ui, d, key) {
  const sev = { error: "E", warning: "W", note: "N" }[d.severity] || "?";
  const exists = ws.paths().includes(d.path);
  const fixes = (d.fixes || []).map((f, i) =>
    cmd(`FIX: ${f.title}`, async () => {
      const ok = await ws.applyFix(f);
      if (!ok) ws.notify("warn", "This fix no longer applies: a file it edits differs from the checked revision.");
    }, { key: `fix:${key}:${i}`, disabled: !f.edits.every((e) => !ws.state.open.buffers.has(e.path) || ws.diagnosticsApply(e.path)) }),
  );
  return h(
    "li",
    { class: `diag diag-${d.severity}` },
    h(
      "button",
      {
        type: "button",
        class: "diag-jump",
        disabled: !exists,
        dataset: { focusKey: `diag:${key}` },
        onClick: () => ui.jumpTo(d),
      },
      h("span", { class: "diag-sev", "aria-label": d.severity }, `[${sev}]`),
      h("span", { class: "diag-msg" }, d.message),
      h("span", { class: "diag-loc" }, `${diagLocation(ws, d)}${d.code ? ` · ${d.code}` : ""}${d.package ? ` · ${d.package}` : ""}`),
    ),
    d.notes && d.notes.length ? h("ul", { class: "diag-notes" }, d.notes.map((n) => h("li", null, n.message, n.path ? h("span", { class: "diag-loc" }, ` ${n.path}`) : null))) : null,
    fixes.length ? h("div", { class: "diag-fixes" }, fixes) : null,
  );
}
