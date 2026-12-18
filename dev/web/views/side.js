// Side pane: compiler checks and symbol lookups.

import { h, cmd, swap, rule, clock, modKey } from "../../../web/lib/dom.js";
import { ByteMap } from "../../../web/lib/text.js";
import { revChip } from "./masthead.js";
import { changesInventory, completeCoverage } from "../workspace.js";

export function createSide(ws, ui) {
  const el = h("div", { class: "view view-compiler", id: "hd-view-compiler", tabindex: "0" });

  function render(regions) {
    if (regions.has("all") || regions.has("side") || regions.has("check") || regions.has("center") || regions.has("center-head")) renderCompiler(ws, ui, el);
  }
  return { el, render };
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
  const paths = ws.dirtyPaths();
  const dirty = paths.length;
  const draft = ws.canCheckDraft(paths);
  const offline = s.connection.state !== "open";
  const parts = [
    rule("COMPILER"),
    h(
      "div",
      { class: "check-head" },
      c.status === "pending"
        ? cmd("STOP CHECK", () => ws.stopCheck(), { key: "run-check" })
        : [
          draft ? cmd("CHECK DRAFT", () => ws.check({draft: true}), {tone: "primary", key: "run-draft", disabled: offline}) : null,
          cmd("CHECK SAVED TIP", () => ws.check(), { tone: draft ? null : "primary", key: "run-check", disabled: offline }),
        ],
      revChip(o.pinned),
    ),
  ];
  if (ws.can("compiler.query")) parts.push(symbolLookup(ws, ui, o));
  if (c.draft) {
    const n = c.draft.count;
    parts.push(h("p", {class: "quiet-note draft-scope"}, `Draft · ${n} unsaved Hirsel file${n === 1 ? "" : "s"} · Nothing saved. Tests were not run.`));
  } else if (dirty) {
    const hint = draft ? "Check Draft sends unsaved Hirsel source to the attached compiler."
      : changesInventory(paths) ? "Save manifest or lock changes before checking a draft." : "";
    parts.push(h("p", {class: "quiet-note"}, `Saved checks exclude ${dirty} unsaved file${dirty === 1 ? "" : "s"}. ${hint}`));
  }
  if (c.status === "idle") parts.push(h("p", { class: "empty" }, "No saved tip check has run for this change in this session."));
  else if (c.status === "pending") {
    const p = c.progress;
    parts.push(h("p", { class: "pending", role: "status" }, "Checking ", revChip(c.rev),
      p ? h("span", { class: "check-progress", dataset: { index: p.index } },
        " · " + p.index + " of " + p.total + " · " + p.workspace) : null));
  } else if (c.status === "stopped") parts.push(h("p", { class: "quiet-note" }, "Check stopped. No verdict for ", revChip(c.rev), "."));
  else if (c.status === "error") parts.push(h("div", { class: "fail", role: "alert" }, h("p", null, c.error.message), cmd("RETRY", () => ws.check({draft: Boolean(c.draft)}), { key: "check-retry", disabled: offline })));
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
  const complete = completeCoverage(r);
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

function coverageTable({members, workspaces = []}) {
  const table = h("table", { class: "ledger coverage" },
    h("thead", null, h("tr", null, h("th", { scope: "col" }, "entry"), h("th", { scope: "col" }, "coverage"))));
  for (const [workspace, rows] of Map.groupBy(members, m => m.workspace)) {
    const body = h("tbody");
    const shared = workspace && rows.length > 1 && rows[0].reason &&
      rows.every(m => m.coverage === "unavailable" && m.reason === rows[0].reason);
    if (workspace) {
      const proof = workspaces.find(w => w.workspace === workspace);
      const title = proof && [proof.target, "Compiler " + proof.compiler, "Snapshot " + proof.snapshot, "Lock " + proof.lock].join("\n");
      body.append(h("tr", null, h("th", {scope: "rowgroup", colspan: 2, title},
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
  const r = c.report;
  const out = [];
  const current = ws.checkCurrent(c);
  if (!current) out.push(h("p", { class: "quiet-note warn" }, "This report is for ",
    c.proposal === null ? null : "proposal #" + c.proposal + " at ", revChip(c.tip), ". Check the current selection again."));
  const complete = completeCoverage(r);
  const counts = { error: 0, warning: 0, note: 0 };
  for (const d of r.diagnostics) counts[d.severity] = (counts[d.severity] || 0) + 1;
  let verdict;
  if (!r.diagnostics.length && complete && !current) verdict = h("p", { class: "verdict verdict-warn" }, "Only the previous revision or proposal passed this check.");
  else if (!r.diagnostics.length && complete) verdict = h("p", { class: "verdict verdict-ok" },
    c.draft ? "✓ No diagnostics in the checked draft workspaces." : "✓ No diagnostics. Every member was fully covered.");
  else if (!r.diagnostics.length) verdict = h("p", { class: "verdict verdict-warn" }, r.truncated
    ? "The report is incomplete. Some diagnostics were omitted."
    : "Coverage is incomplete. See the affected entries below.");
  else verdict = h("p", { class: `verdict ${counts.error ? "verdict-bad" : "verdict-warn"}` }, `${counts.error} error${counts.error === 1 ? "" : "s"} · ${counts.warning} warning${counts.warning === 1 ? "" : "s"} · ${counts.note} note${counts.note === 1 ? "" : "s"}`);
  out.push(verdict);
  if (r.truncated && r.diagnostics.length) out.push(h("p", { class: "quiet-note warn" }, "The report was truncated. More diagnostics exist."));

  const covered = r.members.filter(m => m.coverage === "complete").length;
  out.push(rule("COVERAGE", covered + " of " + r.members.length + " complete"));
  if (!r.members.length) out.push(h("p", { class: "quiet-note warn" }, "The report names no members."));
  else out.push(coverageTable(r));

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
  out.push(h("p", { class: "quiet-note" }, c.draft
    ? `Draft checked at ${clock(c.at)} · ${modKey()}S to save, then check the saved tip for review.`
    : `Saved tip checked at ${clock(c.at)} · ${r.diagnostics.length} diagnostics.`));
  return out;
}

function diagLocation(ws, d) {
  if (d.external) return "external";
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
  const check = ws.state.open.check;
  const sev = { error: "E", warning: "W", note: "N" }[d.severity] || "?";
  const exists = !d.external && ws.paths().includes(d.path);
  const fixes = (d.fixes || []).map((f, i) =>
    cmd(`FIX: ${f.title}`, async () => {
      const ok = await ws.applyFix(f, check);
      if (!ok) ws.notify("warn", "This fix no longer applies: a file it edits differs from the checked revision.");
    }, { key: `fix:${key}:${i}`, disabled: !ws.canChangeFiles() || !f.edits.every((e) => !ws.state.open.buffers.has(e.path) || ws.diagnosticsApply(e.path)) }),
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
        onClick: () => ui.jumpTo(d, check.rev, check),
      },
      h("span", { class: "diag-sev", "aria-label": d.severity }, `[${sev}]`),
      h("span", { class: "diag-msg" }, d.message),
      h("span", { class: "diag-loc" }, `${diagLocation(ws, d)}${d.code ? ` · ${d.code}` : ""}${d.package ? ` · ${d.package}` : ""}`),
    ),
    d.notes && d.notes.length ? h("ul", { class: "diag-notes" }, d.notes.map((n) => h("li", null, n.message, n.path ? h("span", { class: "diag-loc" }, ` ${n.path}`) : null))) : null,
    fixes.length ? h("div", { class: "diag-fixes" }, fixes) : null,
  );
}
