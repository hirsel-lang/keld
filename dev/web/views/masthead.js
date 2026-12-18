// The masthead: identity line and the change deck with its revision rail and commands.

import { h, cmd, swap, modKey } from "../../../web/lib/dom.js";
import { sigil, short, sameRef } from "../../../web/lib/digest.js";

export function revChip(ref, opts = {}) {
  if (!ref) return h("span", { class: "rev rev-none" }, "none");
  const hex = typeof ref === "string" ? ref : ref.rev;
  const gen = typeof ref === "string" ? null : ref.generation;
  return h(
    "span",
    { class: "rev" + (opts.tone ? ` rev-${opts.tone}` : ""), title: hex + (gen !== null ? ` · generation ${gen}` : "") },
    h("span", { class: "sigil", "aria-hidden": "true" }, sigil(hex)),
    h("span", { class: "rev-id" }, short(hex)),
    gen !== null && opts.gen !== false ? h("span", { class: "rev-gen" }, `g${gen}`) : null,
  );
}

const CONN = {
  open: { glyph: "●", label: "LIVE", tone: "ok" },
  reconnecting: { glyph: "◌", label: "RECONNECTING", tone: "warn" },
  closed: { glyph: "○", label: "OFFLINE", tone: "bad" },
};

export function renderMast(ws, el, ui) {
  const s = ws.state;
  const o = s.open;
  const conn = CONN[s.connection.state] || CONN.closed;

  const ident = h(
    "div",
    { class: "mast-ident" },
    h(
      "a",
      { class: "mark", href: "#", "aria-label": "Hirsel Dev, close the open change", onClick: (e) => { e.preventDefault(); ui.home(); } },
      h("span", { class: "mark-sigil", "aria-hidden": "true", title: "The sigil of the empty tree" }, ui.emptySigil || "    "),
      h("span", { class: "mark-word" }, "HIRSEL", h("span", { class: "mark-slash", "aria-hidden": "true" }, "/"), "DEV"),
    ),
    h("span", { class: "mast-sep", "aria-hidden": "true" }, "·"),
    h("span", { class: "mast-project" }, s.session ? s.session.project : s.boot.status === "error" ? "not connected" : "connecting"),
  );

  const meta = h(
    "div",
    { class: "mast-meta" },
    h(
      "span",
      { class: `conn conn-${conn.tone}`, role: "status", title: s.connection.detail || "" },
      h("span", { class: "conn-glyph", "aria-hidden": "true" }, conn.glyph),
      h("span", null, conn.label),
      s.connection.detail && s.connection.state !== "open" ? h("span", { class: "conn-detail" }, s.connection.detail) : null,
    ),
    s.session ? h("span", { class: "principal", title: "Signed-in principal" }, s.session.principal) : null,
    cmd(`THEME ${ui.theme.toUpperCase()}`, () => ui.cycleTheme(), { key: "theme", title: "Cycle theme: auto, light, dark" }),
    cmd("KEYS", () => ui.showKeys(), { key: "keys", hint: "?", keys: "?" }),
  );

  const top = h("div", { class: "mast-top" }, ident, meta);

  let deck;
  if (!o) {
    deck = h(
      "div",
      { class: "mast-deck mast-deck-empty" },
      h("div", { class: "deck-title" }, h("span", { class: "eyebrow" }, "WORKBENCH"), h("h1", { class: "deck-name" }, s.session ? s.session.project : "Hirsel Dev")),
      h("p", { class: "deck-lede" }, s.boot.status !== "ready" ? " " : ws.can("codebase.open_change")
        ? "Choose a change, or open a new one against a target." : "Choose a change to read its source and review its edits."),
    );
  } else {
    const c = o.change;
    const target = s.targets.get(c.target);
    const dirty = ws.dirtyPaths();
    const landed = c.state === "landed" && target?.head.rev === o.pinned.rev;
    const moved = target && !landed && !sameRef(target.head, c.base);
    const title = h(
      "div",
      { class: "deck-title" },
      h("span", { class: "eyebrow" }, "CHANGE", h("span", { class: `state state-${c.state}` }, c.state.toUpperCase())),
      h("h1", { class: "deck-name" }, c.name),
      h("span", { class: "deck-by" }, `by ${c.author} → ${c.target}`),
    );

    const rail = h(
      "div",
      { class: "rail", role: "group", "aria-label": "Revisions" },
      h("span", { class: "rail-node" }, h("span", { class: "rail-label" }, "BASE"), revChip(c.base)),
      h("span", { class: "rail-track", "aria-hidden": "true" }),
      h(
        "span",
        { class: "rail-node rail-tip" },
        h("span", { class: "rail-label" }, o.onto ? "REBASING" : "TIP"),
        revChip(o.pinned, { tone: dirty.length ? "dirty" : null }),
        dirty.length ? h("span", { class: "rail-dirty" }, `+${dirty.length} unsaved`) : null,
      ),
      target
        ? h(
            "span",
            { class: "rail-node rail-head" + (moved ? " is-moved" : "") },
            h("span", { class: "rail-label" }, `${target.name.toUpperCase()} HEAD`),
            revChip(target.head),
            h("span", { class: "rail-note" }, landed ? "= landed tip" : moved ? "moved since base" : "= base"),
          )
        : null,
    );

    const cmds = h("div", { class: "deck-cmds" });
    if (ws.can("codebase.write") && c.state !== "landed") {
      const pending = o.write && o.write.status === "pending";
      cmds.append(
        cmd(pending ? "SAVING" : o.onto && !dirty.length ? "SAVE REBASE" : dirty.length ? `SAVE ${dirty.length}` : "NO EDITS", () => ws.save(), {
          tone: dirty.length || o.onto ? "primary" : null,
          disabled: !ws.canSave(),
          hint: `${modKey()}S`,
          keys: "Control+S Meta+S",
          key: "save",
        }),
      );
    }
    if (ws.can("compiler.check")) {
      const draft = ws.canCheckDraft(dirty);
      cmds.append(cmd(o.check.status === "pending" ? "CHECKING" : draft ? "CHECK DRAFT" : "CHECK",
        () => { ui.side(); ws.check({draft}); }, {
          disabled: o.check.status === "pending" || ws.state.connection.state !== "open",
          title: draft ? "Check unsaved Hirsel source with the attached compiler" : "Check the saved tip", key: "check",
        }));
    }
    const p = ws.proposal();
    const pending = ws.pendingReviews().length;
    if (pending) cmds.append(cmd("REVIEWS " + pending, ui.home, {key: "reviews"}));
    const frozen = p && p.state === "pending" && sameRef(p.tip, o.pinned);
    const busy = o.action && o.action.status === "pending";
    if (ws.can("codebase.propose") && c.state !== "landed" && !frozen) {
      cmds.append(cmd(busy && o.action.kind === "propose" ? "PROPOSING" : "PROPOSE", () => ws.propose(), {
        disabled: !ws.canPropose(),
        title: dirty.length ? "Save your edits first" : "Freeze this tip for review and landing",
        key: "propose",
      }));
    }
    if (ws.can("codebase.land") && frozen) {
      if (moved) cmds.append(cmd(`REBASE ONTO ${c.target.toUpperCase()}`, () => ws.rebaseOntoTarget(), { disabled: dirty.length > 0 || Boolean(o.recovery), key: "rebase" }));
      else cmds.append(cmd(busy && o.action.kind === "land" ? "LANDING" : `LAND → ${c.target.toUpperCase()}`, () => ui.confirmLand(), { tone: "primary", disabled: !ws.canLand(), title: dirty.length ? "Save or discard your edits before landing" : undefined, key: "land" }));
    }
    if (ui.conversationView) {
      const ask = ws.agentContext();
      const unsaved = ask.unsaved ? `. ${ask.unsaved} unsaved file${ask.unsaved === 1 ? " is" : "s are"} not included` : "";
      cmds.append(cmd("ASK AN AGENT", () => ui.askAgent(false), {
        disabled: Boolean(ask.problem),
        hint: "↗",
        title: ask.problem || `Open Conversation in a new tab with the saved tip ${o.pinned.rev.slice(0, 8)}${unsaved}. Nothing is sent until you write there.`,
        key: "ask-agent",
      }));
    }
    deck = h("div", { class: "mast-deck" }, title, rail, cmds);
  }

  swap(el, top, deck);
}
