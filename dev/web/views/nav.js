// Navigator: changes, files of the open change, and retained trees.

import { h, cmd, swap, rule, relTime } from "../lib/dom.js";
import { revChip } from "./masthead.js";

const STATE_GLYPH = { open: "○", proposed: "◐", landed: "●" };

export function fileMarks(ws) {
  const o = ws.state.open;
  const marks = new Map(); // path → {change: "+"|"M"|"−"|null, unsaved: bool, deleted: bool}
  if (!o || o.tree.status !== "ready") return marks;
  const base = new Map(o.baseTree.entries.map((e) => [e.path, e]));
  const rebasing = Boolean(o.onto);
  for (const e of o.tree.entries) {
    const b = base.get(e.path);
    const change = rebasing ? null : !b ? "+" : b.file !== e.file || b.kind !== e.kind ? "M" : null;
    marks.set(e.path, { change, unsaved: false, deleted: false });
  }
  if (!rebasing) for (const b of o.baseTree.entries) if (!marks.has(b.path)) marks.set(b.path, { change: "−", unsaved: false, deleted: false, ghost: true });
  for (const [p, buf] of o.buffers) {
    if (!ws.isDirty(buf)) continue;
    const m = marks.get(p) || { change: null };
    marks.set(p, { ...m, unsaved: true, deleted: buf.deleted, created: !buf.entry });
  }
  return marks;
}

function buildTree(paths) {
  const root = { name: "", path: "", dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const dp = parts.slice(0, i + 1).join("/");
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path: dp, dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push({ name: parts[parts.length - 1], path: p });
  }
  return root;
}

function flatten(node, expanded, level, out) {
  const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dirs) {
    const open = expanded.has(d.path);
    out.push({ type: "dir", path: d.path, name: d.name, level, open });
    if (open) flatten(d, expanded, level + 1, out);
  }
  for (const f of node.files.sort((a, b) => a.name.localeCompare(b.name))) out.push({ type: "file", path: f.path, name: f.name, level });
  return out;
}

function parentOf(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function renderNav(ws, el, ui) {
  const s = ws.state;
  const parts = [];

  // ── changes
  const list = [...s.changes.values()].sort((a, b) => {
    const rank = (c) => (c.state === "landed" ? 1 : 0);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
  const canOpen = ws.can("codebase.open_change");
  parts.push(rule("CHANGES", s.lists.status === "ready" || s.lists.status === "refreshing" ? String(list.length) : null));

  if (s.lists.status === "pending") parts.push(h("p", { class: "pending" }, "Reading changes"));
  else if (s.lists.status === "error") {
    parts.push(h("div", { class: "fail", role: "alert" }, h("p", null, s.lists.error.message), cmd("RETRY", () => ws.refreshLists(), { key: "lists-retry" })));
  } else {
    if (!list.length) {
      parts.push(
        h(
          "p",
          { class: "empty" },
          s.targets.size
            ? canOpen ? "No changes yet. Open one to start editing." : "No changes yet."
            : "No targets exist yet. The Codebase owner creates one (for example main) before changes can be opened.",
        ),
      );
    }
    if (list.length) {
      parts.push(
        h(
          "ul",
          { class: "changes", role: "list" },
          list.map((c) =>
            h(
              "li",
              null,
              h(
                "button",
                {
                  type: "button",
                  class: "change-row" + (s.open && s.open.name === c.name ? " is-active" : ""),
                  "aria-current": s.open && s.open.name === c.name ? "true" : undefined,
                  dataset: { focusKey: `change:${c.name}` },
                  onClick: () => ui.leaveTo(c.name),
                },
                h("span", { class: `change-glyph state-${c.state}`, "aria-hidden": "true" }, STATE_GLYPH[c.state] || "○"),
                h("span", { class: "change-name" }, c.name),
                h("span", { class: "change-meta" }, `${c.target} · ${c.state} · ${c.author}`),
              ),
            ),
          ),
        ),
      );
    }
    if (canOpen && s.targets.size) parts.push(newChangeForm(ws, ui));
  }

  // ── files
  const o = s.open;
  if (o) {
    const marks = fileMarks(ws);
    const counts = { change: 0, unsaved: 0 };
    for (const m of marks.values()) { if (m.change) counts.change++; if (m.unsaved) counts.unsaved++; }
    parts.push(rule("FILES", o.tree.status === "ready" ? `${o.tree.entries.length}${counts.change ? ` · ${counts.change}Δ` : ""}${counts.unsaved ? ` · ${counts.unsaved}●` : ""}` : null));
    if (o.tree.status === "pending") parts.push(h("p", { class: "pending" }, "Reading tree ", revChip(o.treeRef, { gen: false })));
    else if (o.tree.status === "error") {
      parts.push(h("div", { class: "fail", role: "alert" }, h("p", null, o.tree.error.message), cmd("RETRY", () => ws.loadTrees(), { key: "tree-retry" })));
    } else {
      parts.push(fileFilter(ws, ui));
      const all = [...new Set([...ws.paths(), ...[...marks.entries()].filter(([, m]) => m.ghost).map(([p]) => p)])];
      if (!all.length) parts.push(h("p", { class: "empty" }, "This revision has no files."));
      else parts.push(fileTree(ws, ui, all, marks));
      if (ws.can("codebase.write") && o.change.state !== "landed") parts.push(newFileForm(ws, ui));
    }

    // ── retained trees
    const retained = s.conflicts.filter((c) => c.change === o.name).sort((a, b) => b.id - a.id);
    if (retained.length) {
      parts.push(rule("RETAINED", String(retained.length)));
      parts.push(
        h(
          "ul",
          { class: "retained", role: "list" },
          retained.map((c) =>
            h(
              "li",
              { class: "retained-row" },
              h("span", { class: "retained-id" }, `#${c.id}`),
              h("span", { class: "retained-who" }, c.writer),
              revChip(c.tree),
              ws.can("codebase.write") && o.change.state !== "landed"
                ? cmd("RESTORE", () => ws.restoreConflict(c.id), {
                    disabled: ws.dirtyPaths().length > 0 || Boolean(o.recovery),
                    title: ws.dirtyPaths().length ? "Save or revert your edits first" : "Merge this retained tree into the current tip as unsaved edits",
                    key: `restore:${c.id}`,
                  })
                : null,
            ),
          ),
        ),
      );
    }
  }

  swap(el, ...parts);
}

function newChangeForm(ws, ui) {
  const s = ws.state;
  if (!ui.newChange) {
    return h("div", { class: "nav-actions" }, cmd("OPEN CHANGE", () => { ui.newChange = { name: "", target: [...s.targets.keys()][0], error: null, busy: false }; ui.repaint("nav"); ui.focusLater("new-change-name"); }, { key: "new-change" }));
  }
  const f = ui.newChange;
  const errId = "hd-new-change-err";
  const name = h("input", {
    class: "field",
    id: "hd-new-change-name",
    value: f.name,
    placeholder: "retire-old-save",
    autocomplete: "off",
    spellcheck: "false",
    "aria-invalid": f.error ? "true" : undefined,
    "aria-describedby": f.error ? errId : undefined,
    dataset: { focusKey: "new-change-name" },
    onInput: (e) => { f.name = e.target.value; },
  });
  const target = h(
    "select",
    { class: "field", id: "hd-new-change-target", dataset: { focusKey: "new-change-target" }, onChange: (e) => { f.target = e.target.value; } },
    [...s.targets.keys()].map((t) => h("option", { value: t, selected: t === f.target ? "" : undefined }, t)),
  );
  const submit = async (e) => {
    e.preventDefault();
    const nm = f.name.trim();
    if (!nm) { f.error = "Name the change."; ui.repaint("nav"); return; }
    if (new TextEncoder().encode(nm).length > 128) { f.error = "Names are at most 128 bytes."; ui.repaint("nav"); return; }
    f.busy = true; f.error = null; ui.repaint("nav");
    try {
      await ws.createChange(nm, f.target, { open: false });
      ui.newChange = null;
      ui.leaveTo(nm);
    } catch (err) {
      f.busy = false;
      f.error = err.code === "exists" ? `A change named ${nm} already exists.` : err.message;
    }
    ui.repaint("nav");
  };
  return h(
    "form",
    { class: "nav-form", onSubmit: submit, "aria-label": "Open a change" },
    h("label", { class: "field-label", for: "hd-new-change-name" }, "NAME"),
    name,
    h("label", { class: "field-label", for: "hd-new-change-target" }, "TARGET"),
    target,
    f.error ? h("p", { class: "field-error", id: errId, role: "alert" }, f.error) : null,
    h(
      "div",
      { class: "form-cmds" },
      h("button", { type: "submit", class: "cmd cmd-primary", disabled: f.busy, dataset: { focusKey: "new-change-submit" } }, h("span", { class: "cmd-label" }, f.busy ? "OPENING" : "OPEN")),
      cmd("CANCEL", () => { ui.newChange = null; ui.repaint("nav"); ui.focusLater("new-change"); }, { key: "new-change-cancel" }),
    ),
  );
}

function newFileForm(ws, ui) {
  if (!ui.newFile) {
    return h("div", { class: "nav-actions" }, cmd("NEW FILE", () => { ui.newFile = { path: ui.newFileDir || "", error: null }; ui.repaint("nav"); ui.focusLater("new-file-path"); }, { key: "new-file" }));
  }
  const f = ui.newFile;
  const errId = "hd-new-file-err";
  const submit = (e) => {
    e.preventDefault();
    const problem = ws.createFile(f.path.trim());
    if (problem) { f.error = problem; ui.repaint("nav"); return; }
    ui.newFile = null;
    ui.pane("code");
    ui.repaint("nav");
    ui.focusEditorLater();
  };
  return h(
    "form",
    { class: "nav-form", onSubmit: submit, "aria-label": "New file" },
    h("label", { class: "field-label", for: "hd-new-file-path" }, "PATH"),
    h("input", {
      class: "field", id: "hd-new-file-path", value: f.path, placeholder: "src/new.hirsel", autocomplete: "off", spellcheck: "false",
      "aria-invalid": f.error ? "true" : undefined, "aria-describedby": f.error ? errId : undefined,
      dataset: { focusKey: "new-file-path" }, onInput: (e) => { f.path = e.target.value; },
    }),
    f.error ? h("p", { class: "field-error", id: errId, role: "alert" }, f.error) : null,
    h(
      "div",
      { class: "form-cmds" },
      h("button", { type: "submit", class: "cmd cmd-primary", dataset: { focusKey: "new-file-submit" } }, h("span", { class: "cmd-label" }, "CREATE")),
      cmd("CANCEL", () => { ui.newFile = null; ui.repaint("nav"); ui.focusLater("new-file"); }, { key: "new-file-cancel" }),
    ),
  );
}

function fileFilter(ws, ui) {
  return h(
    "div",
    { class: "filter" },
    h("label", { class: "sr-only", for: "hd-file-filter" }, "Filter files"),
    h("span", { class: "filter-glyph", "aria-hidden": "true" }, "/"),
    h("input", {
      class: "field filter-input",
      id: "hd-file-filter",
      type: "search",
      placeholder: "filter files",
      value: ui.filter,
      autocomplete: "off",
      spellcheck: "false",
      dataset: { focusKey: "file-filter" },
      onInput: (e) => { ui.filter = e.target.value; ui.repaint("nav"); },
      onKeydown: (e) => {
        if (e.key === "ArrowDown") { e.preventDefault(); const first = ui.root.querySelector(".tree [role=treeitem]"); if (first) first.focus(); }
        if (e.key === "Escape" && ui.filter) { ui.filter = ""; ui.repaint("nav"); }
      },
    }),
  );
}

function fileTree(ws, ui, paths, marks) {
  const o = ws.state.open;
  const q = ui.filter.trim().toLowerCase();
  let rows;
  if (q) {
    const terms = q.split(/\s+/);
    rows = paths.filter((p) => terms.every(term => p.toLowerCase().includes(term))).sort().map((p) => ({ type: "file", path: p, name: p, level: 1 }));
    if (!rows.length) return h("p", { class: "empty" }, `No files match “${ui.filter}”.`);
  } else {
    if (!ui.expandedFor || ui.expandedFor !== o.name) {
      ui.expandedFor = o.name;
      ui.expanded = new Set();
      const small = paths.length <= 300;
      for (const p of paths) {
        const m = marks.get(p);
        if (!small && !(m && (m.change || m.unsaved))) continue;
        let d = parentOf(p);
        while (d) { ui.expanded.add(d); d = parentOf(d); }
      }
    }
    if (o.active) { let d = parentOf(o.active); while (d) { ui.expanded.add(d); d = parentOf(d); } }
    rows = flatten(buildTree(paths), ui.expanded, 1, []);
  }
  const focusKey = ui.treeFocus && rows.some((r) => r.path === ui.treeFocus) ? ui.treeFocus : o.active && rows.some((r) => r.path === o.active) ? o.active : rows[0].path;

  const items = rows.map((r) => {
    const m = marks.get(r.path);
    const isFile = r.type === "file";
    const active = isFile && o.active === r.path;
    const ghost = m && m.ghost;
    const label = [];
    if (isFile && m && m.change) label.push(m.change === "+" ? "added in this change" : m.change === "M" ? "modified in this change" : "removed in this change");
    if (m && m.unsaved) label.push(m.deleted ? "deleted, unsaved" : m.created ? "new, unsaved" : "unsaved edits");
    return h(
      "li",
      {
        role: "treeitem",
        class: `tree-row tree-${r.type}` + (active ? " is-active" : "") + (ghost ? " is-ghost" : "") + (m && m.deleted ? " is-deleted" : ""),
        "aria-level": String(r.level),
        "aria-expanded": isFile ? undefined : String(r.open),
        "aria-selected": isFile ? String(active) : undefined,
        "aria-label": `${r.name}${label.length ? `, ${label.join(", ")}` : ""}`,
        "aria-disabled": ghost ? "true" : undefined,
        tabindex: r.path === focusKey ? "0" : "-1",
        style: { "--level": String(r.level - 1) },
        dataset: { path: r.path, type: r.type, focusKey: `tree:${r.path}` },
      },
      h("span", { class: "tree-twist", "aria-hidden": "true" }, isFile ? "" : r.open ? "▾" : "▸"),
      h("span", { class: "tree-name" }, r.name, isFile ? null : "/"),
      h(
        "span",
        { class: "tree-marks", "aria-hidden": "true" },
        m && m.change ? h("span", { class: `tm tm-${m.change === "+" ? "add" : m.change === "M" ? "mod" : "del"}` }, m.change) : null,
        m && m.unsaved ? h("span", { class: "tm tm-unsaved" }, "●") : null,
      ),
    );
  });
  const tree = h("ul", { class: "tree", role: "tree", "aria-label": `Files at ${o.onto ? "rebase target" : "tip"} ${o.treeRef.rev.slice(0, 8)}` }, items);

  const activate = (li) => {
    if (!li) return;
    const path = li.dataset.path;
    ui.treeFocus = path;
    if (li.dataset.type === "dir") {
      if (ui.expanded.has(path)) ui.expanded.delete(path); else ui.expanded.add(path);
      ui.repaint("nav");
    } else if (li.getAttribute("aria-disabled") !== "true") {
      ws.openFile(path);
      ui.pane("code");
    }
  };
  tree.addEventListener("click", (e) => activate(e.target.closest("[role=treeitem]")));
  tree.addEventListener("keydown", (e) => {
    const li = e.target.closest("[role=treeitem]");
    if (!li) return;
    const all = [...tree.querySelectorAll("[role=treeitem]")];
    const i = all.indexOf(li);
    const move = (j) => { const t = all[Math.max(0, Math.min(all.length - 1, j))]; li.tabIndex = -1; t.tabIndex = 0; t.focus(); ui.treeFocus = t.dataset.path; };
    const path = li.dataset.path;
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); move(i + 1); break;
      case "ArrowUp": e.preventDefault(); move(i - 1); break;
      case "Home": e.preventDefault(); move(0); break;
      case "End": e.preventDefault(); move(all.length - 1); break;
      case "ArrowRight":
        e.preventDefault();
        if (li.dataset.type === "dir") { if (!ui.expanded.has(path)) { ui.expanded.add(path); ui.treeFocus = path; ui.repaint("nav"); } else move(i + 1); }
        break;
      case "ArrowLeft": {
        e.preventDefault();
        if (li.dataset.type === "dir" && ui.expanded.has(path)) { ui.expanded.delete(path); ui.treeFocus = path; ui.repaint("nav"); break; }
        const parent = parentOf(path);
        const pi = all.findIndex((x) => x.dataset.path === parent && x.dataset.type === "dir");
        if (pi >= 0) move(pi);
        break;
      }
      case "Enter":
      case " ":
        e.preventDefault();
        activate(li);
        break;
      default:
        if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const k = e.key.toLowerCase();
          const next = all.slice(i + 1).concat(all.slice(0, i + 1)).find((x) => (x.querySelector(".tree-name").textContent || "").toLowerCase().startsWith(k));
          if (next) move(all.indexOf(next));
        }
    }
  });
  return tree;
}

export { relTime };
