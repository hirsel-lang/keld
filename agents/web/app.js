// Hirsel Agents. mount(root, profile, sdk) opens the agent manager and
// Accounts, then renders the agent list, transcript, plan and composer.
// Credentials stay in memory; nothing is written to browser storage.
import {Agents} from "./client.js";
import {
  DEFAULT_MODEL, INSTRUCTIONS_MAX, SCOPE_LABEL, SCOPES, baseOf, bytes, contextLabel, displayName, explain, inDoubt, labels, parseContext, phase, slug,
  some, suggest, validModel, viewLink,
} from "./model.js";

const emptyDraft = () => ({text: "", context: null, scope: "Chat"});

const NARROW = "(max-width: 759px)";

// These are editable starting points. Only the text the user reviews is saved.
const STARTERS = [
  ["Reviewer", "Review the work I share. Start with the most important problem, cite the evidence and suggest a way to verify each fix."],
  ["Planner", "Turn my goal into a short plan. Identify dependencies, call out decisions I need to make and finish with the first concrete step."],
  ["Editor", "Edit for clarity while keeping my voice. Show a revised draft, then explain the most important change."],
];

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

const icon = {
  plus: "M7 2v10M2 7h10",
  back: "M9 2 4 7l5 5",
  stop: "M3.5 3.5h7v7h-7z",
  fork: "M4 2v4a3 3 0 0 0 3 3h0a3 3 0 0 1 3 3v0M10 2v4M4 9v3",
  trash: "M2.5 4h9M5.5 4V2.5h3V4M3.5 4l.6 8h5.8l.6-8",
  refresh: "M11.5 5A5 5 0 1 0 12 8M11.5 2v3h-3",
  close: "M3 3l8 8M11 3l-8 8",
  out: "M8 2h4v4M12 2 6.5 7.5M10 8.5V12H2V4h3.5",
};

function glyph(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "glyph");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", icon[name]);
  svg.append(path);
  return svg;
}

const button = (label, attrs = {}, name) => h("button", {type: "button", "aria-label": label, ...attrs}, name && glyph(name), h("span", {}, label));

class View {
  constructor(root, profile) {
    this.root = root;
    this.profile = profile;
    this.links = {
      home: viewLink(profile.home), dev: viewLink(profile.devView), accounts: viewLink(profile.accountsView),
    };
    this.project = typeof profile.project === "string" && profile.project.trim() ? profile.project.trim() : null;
    this.selected = null;     // session name, "new" for a draft, or null
    // Each open agent keeps its own unsent text, Dev context and access, in
    // memory only. A fork or a reused name is a new row with an empty draft.
    this.drafts = new WeakMap();
    this.fresh = {...emptyDraft(), name: "", model: "", instructions: ""};
    this.labels = new Map();
    this.loose = null;        // Dev context not yet claimed by an agent
    this.notices = [];
    this.busy = new Set();
    this.drawnLog = "";
    this.narrow = window.matchMedia?.(NARROW);
    this.build();
  }

  build() {
    const nav = h("nav", {class: "links", "aria-label": "Hirsel"},
      this.links.home && h("a", {href: this.links.home, rel: "noopener noreferrer"}, "Home"),
      this.links.dev && h("a", {href: this.links.dev, target: "_blank", rel: "noopener noreferrer"}, "Dev"),
      h("span", {class: "current", "aria-current": "page"}, "Agents"),
      this.links.accounts && h("a", {href: this.links.accounts, target: "_blank", rel: "noopener noreferrer"}, "Accounts"));
    this.account = h("div", {class: "account", role: "status"});
    this.connection = h("span", {class: "conn", hidden: true});
    this.header = h("header", {class: "top"},
      h("div", {class: "brand"}, h("i", {class: "logo", "aria-hidden": "true"}), h("span", {}, "HIRSEL")),
      nav, this.connection, this.account);
    this.list = h("div", {class: "list"});
    this.rail = h("aside", {class: "rail", "aria-label": "Agents"},
      h("div", {class: "rail-head"}, h("h2", {}, "Agents"),
        button("New agent", {class: "primary", onclick: () => this.select("new")}, "plus")),
      this.list);
    this.pane = h("section", {class: "pane", "aria-live": "polite"});
    this.toasts = h("div", {class: "toasts", role: "alert", "aria-live": "assertive"});
    this.dialog = h("dialog", {class: "dialog"});
    this.root.replaceChildren(this.header, this.toasts, h("div", {class: "shell"}, this.rail, this.pane), this.dialog);
    this.root.classList.add("agents");
    this.buildComposer();
    this.pane.append(h("div", {class: "empty"}, h("p", {class: "sub"}, "Connecting…")));
  }

  buildComposer() {
    this.input = h("textarea", {
      rows: 3, maxlength: 16384, "aria-label": "Message", placeholder: "Ask the agent…",
      oninput: () => { if (this.draft) this.draft.text = this.input.value; this.refreshComposer(); },
      onkeydown: e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.submit(); } },
    });
    this.scopes = h("div", {class: "scopes", role: "radiogroup", "aria-label": "Access for this message"});
    for (const scope of SCOPES) {
      const radio = h("input", {type: "radio", name: "scope", value: scope,
        onchange: () => { if (this.draft) this.draft.scope = scope; this.refreshComposer(); }});
      this.scopes.append(h("label", {class: "scope", "data-scope": scope}, radio, h("span", {}, SCOPE_LABEL[scope])));
    }
    this.model = h("input", {class: "model", type: "text", spellcheck: false, autocomplete: "off", "aria-label": "Model",
      oninput: () => { this.fresh.model = this.model.value; this.refreshComposer(); }});
    this.modelRow = h("label", {class: "model-row"}, h("span", {}, "Model"), this.model);
    // Enter in the name field never creates (and so never sends).
    this.nameInput = h("input", {class: "name", type: "text", spellcheck: false, autocomplete: "off", maxlength: 64,
      oninput: () => { this.fresh.name = this.nameInput.value; this.refreshComposer(); },
      onkeydown: e => { if (e.key === "Enter") e.preventDefault(); }});
    this.draftHead = h("div", {class: "head"}, this.back(), h("div", {class: "head-text"},
      h("p", {class: "kicker"}, "New agent"),
      h("h1", {}, "Set up an agent"),
      this.draftSub = h("p", {class: "sub"}),
      h("label", {class: "name-row"}, h("span", {}, "Name"), this.nameInput,
        h("span", {class: "muted"}, "optional"))));
    this.instructions = h("textarea", {class: "instructions", rows: 4, autocomplete: "off", spellcheck: true,
      "aria-label": "Instructions", "aria-describedby": "instruction-note",
      placeholder: "How should this agent work? Leave blank for the default assistant.",
      oninput: () => { this.fresh.instructions = this.instructions.value; this.refreshComposer(); }});
    this.starters = h("div", {class: "starters", role: "group", "aria-label": "Instruction ideas"},
      ...STARTERS.map(([name, text]) => button(name, {class: "secondary", onclick: () => {
        if (this.instructions.value.trim() || this.instructions.disabled) return;
        this.fresh.instructions = this.instructions.value = text;
        if (!this.nameInput.value.trim()) this.fresh.name = this.nameInput.value = name;
        this.refreshComposer();
        this.instructions.focus();
      }})));
    this.draftHint = h("p", {class: "sub hint"});
    this.draftLog = h("div", {class: "log draft"},
      h("div", {class: "setup"},
        h("div", {class: "instruction-title"}, h("strong", {}, "Instructions"), h("span", {class: "muted"}, "optional")),
        this.starters, this.instructions,
        h("p", {id: "instruction-note", class: "sub"},
          this.project ? "Saved with the agent. Choose project access separately for each message."
            : "Saved with the agent. You can change the text here before you create it.")),
      this.draftHint);
    this.chip = h("div", {class: "chips"});
    this.reason = h("p", {class: "reason"});
    this.send = h("button", {type: "submit", class: "primary send"});
    this.composer = h("form", {class: "composer", onsubmit: e => { e.preventDefault(); this.submit(); }},
      this.chip, this.input,
      h("div", {class: "composer-foot"}, this.scopes, this.modelRow, h("div", {class: "send-wrap"}, this.reason, this.send)));
  }

  // ---------- state ----------

  bind(agents) {
    this.agents = agents;
    this.off = agents.on(() => this.render());
  }

  get row() {
    return this.selected && this.selected !== "new" ? this.agents?.rows.get(this.selected) ?? null : null;
  }

  // Errors stay until dismissed; plain information fades.
  notify(error) {
    const info = typeof error === "string";
    const text = info ? error : explain(error);
    const note = {text, info, error};
    this.notices = [...this.notices.filter(n => n.text !== text), note].slice(-3);
    if (info) setTimeout(() => this.dismiss(note), 5000);
    this.renderToasts();
  }

  dismiss(note) {
    this.notices = this.notices.filter(n => n !== note);
    this.renderToasts();
  }

  async act(key, fn) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    this.render();
    try { return await fn(); }
    catch (error) { this.notify(error); }
    finally { this.busy.delete(key); this.render(); }
  }

  draftOf(row) {
    let draft = this.drafts.get(row);
    if (!draft) this.drafts.set(row, draft = emptyDraft());
    return draft;
  }

  get draft() {
    if (this.selected === "new") return this.fresh;
    const row = this.row;
    return row ? this.draftOf(row) : null;
  }

  // Draft → composer. Called on selection and when code changes a draft.
  loadComposer() {
    const draft = this.draft;
    this.input.value = draft?.text ?? "";
    this.model.value = this.fresh.model;
    this.nameInput.value = this.fresh.name;
    this.instructions.value = this.fresh.instructions;
    this.refreshComposer();
  }

  changed(draft) {
    if (draft === this.draft) this.loadComposer();
  }

  labelOf(row) {
    return this.labels.get(row.name) ?? displayName(row.name);
  }

  // The name base for a new agent or fork: the typed name, or a suggestion
  // no listed agent uses. Null when the typed name has nothing usable.
  baseFor(typed, fallback) {
    if (typed.trim()) return slug(typed) || null;
    return suggest(fallback, this.agents.rows.keys());
  }

  // What the user reviewed before a send. Usage alone may change.
  reviewed() {
    const a = this.agents.allowance();
    return [a.kind, a.model, a.generation, a.limit].join("|");
  }

  takeContext(hash) {
    try {
      const context = parseContext(hash);
      if (!context) return;
      // With no agent open, the context waits in the new-agent draft until the
      // user opens an agent, then belongs to that agent's draft only.
      if (!this.draft) { this.selected = "new"; this.loose = context; }
      this.draft.context = context;
      this.loadComposer();
      this.notify("Added context from Dev. Nothing was sent.");
    } catch (error) {
      this.notify(error);
    } finally {
      if (hash && /^#?context=/.test(hash)) history.replaceState(null, "", location.pathname + location.search);
    }
    this.render();
  }

  select(name) {
    this.selected = name;
    this.drawnLog = "";
    const row = this.row;
    if (row && this.loose) {
      if (this.fresh.context === this.loose) {
        this.fresh.context = null;
        this.draftOf(row).context ??= this.loose;
      }
      this.loose = null;
    }
    if (row && !row.loaded) this.act("load:" + row.name, () => this.agents.load(row));
    if (name === "new" && !this.fresh.model) this.fresh.model = this.agents?.allowance().model ?? DEFAULT_MODEL;
    this.loadComposer();
    this.render();
    if (name) queueMicrotask(() => this.input.focus({preventScroll: true}));
  }

  submit() {
    if (this.selected === "new") return this.start();
    const row = this.row;
    if (!row) return;
    const draft = this.draftOf(row);
    const message = {text: draft.text, context: draft.context, scope: draft.scope};
    if (this.agents.blocked(row, message.text, message.scope)) return;
    return this.act("send:" + row.name, () => this.sendFrom(row, draft, message));
  }

  // Sends from one agent's draft. Only a definite failure returns the text to
  // that draft; an unconfirmed one stays in the transcript with its exact retry.
  async sendFrom(row, draft, message) {
    draft.text = "";
    draft.context = null;
    this.changed(draft);
    try { await this.agents.send(row, message); }
    catch (error) {
      if (!inDoubt(error) && !draft.text) {
        draft.text = message.text;
        draft.context ??= message.context;
        this.changed(draft);
      }
      throw error;
    }
  }

  // The new-agent draft moves to the agent it created, so nothing typed is lost.
  adopt(row) {
    const moved = {text: this.fresh.text, context: this.fresh.context, scope: this.fresh.scope};
    this.drafts.set(row, moved);
    Object.assign(this.fresh, emptyDraft(), {name: "", instructions: ""});
    this.loose = null;
    this.select(row.name);
    return moved;
  }

  // A new agent is created first (free). "Start" also sends, but only if the
  // message, its access and the reviewed allowance are unchanged once the
  // agent exists; otherwise the message waits in the new agent's composer.
  get pendingCreate() {
    return this.agents.unconfirmed.find(request => request.kind === "create");
  }

  retry(request) {
    return this.act("retry", async () => {
      const row = await this.agents.retry(request);
      const note = this.notices.find(n => n.error === request.error);
      if (note) this.dismiss(note);
      if (request.kind === "create") this.adopt(row);
      else this.select(row.name);
    });
  }

  start() {
    if (this.busy.has("retry")) return;
    if (this.pendingCreate) return this.retry(this.pendingCreate);
    const draft = this.fresh;
    const model = draft.model.trim();
    const base = this.baseFor(draft.name, "agent");
    const instructions = draft.instructions;
    if (!base || bytes(instructions) > INSTRUCTIONS_MAX) return;
    const message = {text: draft.text, context: draft.context, scope: draft.scope};
    const trial = {name: "new", model, status: null, pendingSend: null};
    const sending = Boolean(message.text.trim()) && !this.agents.blocked(trial, message.text, message.scope);
    const reviewed = this.reviewed();
    return this.act("create", async () => {
      const row = await this.agents.create({model, base, instructions});
      const moved = this.adopt(row);
      if (!sending) return;
      const same = moved.text === message.text && moved.context === message.context && moved.scope === message.scope;
      if (!same || this.reviewed() !== reviewed || this.agents.blocked(row, message.text, message.scope)) {
        this.notify("Created. Your message wasn't sent because it, its access or your allowance changed. Review it and send.");
        return;
      }
      await this.sendFrom(row, moved, message);
    });
  }

  // ---------- rendering ----------

  render() {
    if (!this.agents) return;
    this.labels = labels(this.agents.rows.keys());
    this.renderAccount();
    this.renderList();
    this.renderPane();
    this.refreshComposer();
    this.root.dataset.view = this.selected ? "detail" : "list";
  }

  renderAccount() {
    const a = this.agents.allowance();
    const manage = this.links.accounts && h("a", {href: this.links.accounts, target: "_blank", rel: "noopener noreferrer", class: "manage"}, "View access");
    const refresh = h("button", {type: "button", class: "icon", title: "Check allowance", "aria-label": "Check allowance",
      onclick: () => this.act("account", () => this.agents.refreshAccount())}, glyph("refresh"));
    const short = a.ready ? a.text : {offline: "Accounts unavailable", loading: "Checking…", disconnected: "Model off",
      paused: "Paused", spent: "Allowance used"}[a.kind];
    this.account.replaceChildren(
      h("i", {class: "dot " + a.kind, "aria-hidden": "true"}),
      h("span", {class: "allow", title: a.text}, short),
      ...(a.ready && a.model ? [h("code", {class: "offer", title: "Model covered by your allowance"}, a.model)] : []),
      refresh, ...(manage ? [manage] : []));
  }

  renderList() {
    const {agents} = this;
    const rows = [...agents.rows.values()];
    const items = [];
    if (agents.unconfirmed.length) {
      items.push(h("p", {class: "kicker"}, "Needs you"));
      for (const request of agents.unconfirmed) {
        const {name, from} = request.argument;
        const label = request.kind === "create" ? "New agent “" + displayName(name) + "”"
          : "Fork of " + (this.labels.get(from) ?? displayName(from)) + " as “" + displayName(name) + "”";
        items.push(h("div", {class: "doubt"},
          h("b", {}, label), h("span", {}, "Not confirmed. Retrying repeats the same request."),
          h("div", {class: "row-actions"},
            button("Retry", {class: "secondary", disabled: this.busy.has("retry"),
              onclick: () => this.retry(request)}),
            button("Dismiss", {class: "ghost", disabled: this.busy.has("retry"), onclick: () => agents.release(request)}))));
      }
    }
    if (agents.listError) {
      items.push(h("div", {class: "inline-error"}, h("p", {}, explain(agents.listError)),
        button("Try again", {class: "secondary", onclick: () => this.act("list", () => agents.list())})));
    }
    if (!agents.listed && !agents.listError) items.push(h("p", {class: "sub pad"}, "Loading agents…"));
    if (agents.listed && !rows.length && !agents.listError) {
      items.push(h("div", {class: "rail-empty"}, h("p", {}, "No agents yet."),
        h("p", {class: "sub"}, "Create a named agent with its own instructions. Drafts stay in this tab.")));
    }
    const groups = [["Working", r => phase(r.status).kind === "working" || r.pendingSend],
      ["Agents", () => true]];
    const placed = new Set();
    for (const [title, test] of groups) {
      const group = rows.filter(r => !placed.has(r) && test(r)).sort((a, b) => this.labelOf(a).localeCompare(this.labelOf(b)));
      if (!group.length) continue;
      items.push(h("p", {class: "kicker"}, title));
      for (const row of group) {
        placed.add(row);
        const p = row.error && !row.status ? {kind: "failed", label: "Unavailable"} : phase(row.status);
        const doubt = row.pendingSend?.state === "doubt";
        items.push(h("button", {type: "button", class: "ticket " + p.kind, "data-name": row.name,
          "aria-current": this.selected === row.name ? "true" : null, onclick: () => this.select(row.name)},
          h("span", {class: "title"}, this.labelOf(row)),
          row.title && h("span", {class: "first"}, row.title),
          h("span", {class: "meta"}, h("i", {class: "dot " + (doubt ? "unsure" : p.kind), "aria-hidden": "true"}),
            doubt ? "Unconfirmed message" : p.label, row.model && h("span", {class: "muted"}, "· " + row.model))));
      }
    }
    this.list.replaceChildren(...items);
  }

  renderPane() {
    const row = this.row;
    if (this.selected && this.selected !== "new" && !row) this.selected = null;
    if (this.selected === "new") return this.renderDraft();
    if (!row) return this.renderWelcome();
    this.renderSession(row);
  }

  back() {
    return h("button", {type: "button", class: "icon back", "aria-label": "All agents", onclick: () => this.select(null)}, glyph("back"));
  }

  renderWelcome() {
    const listed = this.agents.listed;
    this.pane.replaceChildren(h("div", {class: "empty"},
      h("p", {class: "kicker"}, "Agents"),
      h("h1", {}, listed && !this.agents.rows.size ? "Start your first agent" : "Choose an agent"),
      h("p", {class: "sub"}, "Give an agent a name and instructions. Each agent keeps its own conversation and plan."),
      h("div", {class: "row-actions"},
        button("New agent", {class: "primary", onclick: () => this.select("new")}, "plus"),
        this.links.accounts && h("a", {class: "secondary", href: this.links.accounts, target: "_blank", rel: "noopener noreferrer"}, "Open Accounts")),
      h("p", {class: "sub hint"}, this.agents.allowance().ready
        ? "Creating an agent is free. Sending a message uses your allowance."
        : "You can create agents and write drafts now. Sending needs a model allowance.")));
  }

  // The draft's nodes are kept, so a re-render never drops focus from the name.
  renderDraft() {
    this.draftSub.textContent = this.project
      ? "Chat by default. You can let it read " + this.project + " or propose changes for each message."
      : "Chat only. No project is linked to Agents.";
    this.nameInput.placeholder = displayName(suggest("agent", this.agents.rows.keys()));
    const request = this.pendingCreate;
    this.instructions.disabled = this.nameInput.disabled = this.model.disabled = Boolean(request) || this.busy.has("create");
    if (request) {
      this.draftHint.replaceChildren("We couldn't confirm “" + displayName(request.argument.name)
        + "”. Retry uses the same name, instructions and model. Your message stays in the draft. ",
        button("Dismiss request", {class: "link", disabled: this.busy.has("retry"), onclick: () => this.agents.release(request)}));
    } else {
      this.draftHint.textContent = this.busy.has("create") ? "Creating…"
        : this.agents.allowance().ready ? "Create for free, or add a message to start using your model allowance."
        : "Creating an agent is free. Your draft stays in this tab until you send it or reload.";
    }
    if (this.pane.firstChild !== this.draftHead) this.pane.replaceChildren(this.draftHead, this.draftLog, this.composer);
  }

  renderSession(row) {
    const p = row.error && !row.status ? {kind: "failed", label: "Unavailable"} : phase(row.status);
    const working = p.kind === "working";
    const scope = some(row.status?.scope)?.tag;
    const pending = this.agents.unconfirmed.find(request => request.kind === "fork"
      && request.argument.from === row.name && request.argument.expected_source.text === row.birth);
    const actions = h("div", {class: "actions"},
      working && button("Stop", {class: "secondary", disabled: this.busy.has("stop"),
        onclick: () => this.act("stop", () => this.agents.stop(row))}, "stop"),
      !this.profile.forkReady ? null : pending
        ? button("Retry fork", {class: "secondary", disabled: this.busy.has("retry"), onclick: () => this.retry(pending)}, "fork")
        : button("Fork", {class: "ghost", disabled: !row.status || this.busy.has("fork") || this.busy.has("retry"),
          onclick: () => this.forkDialog(row)}, "fork"),
      button("Remove", {class: "ghost danger", disabled: !row.birth, onclick: () => this.removeDialog(row)}, "trash"),
      h("button", {type: "button", class: "icon", title: "Refresh", "aria-label": "Refresh",
        onclick: () => this.act("load:" + row.name, () => this.agents.load(row))}, glyph("refresh")));
    const facts = h("p", {class: "facts"},
      h("span", {class: "state " + p.kind}, h("i", {class: "dot " + p.kind, "aria-hidden": "true"}), p.label),
      row.model && h("code", {}, row.model),
      scope && h("span", {}, "Last access: " + SCOPE_LABEL[scope]),
      row.status && h("span", {class: "muted", title: "A fork copies this exact version"}, "version " + row.status.version));
    const head = h("div", {class: "head"}, this.back(),
      h("div", {class: "head-text"}, h("h1", {}, this.labelOf(row)),
        row.title && h("p", {class: "first", title: "First message"}, row.title), facts), actions);
    const notes = [];
    if (pending) notes.push(h("div", {class: "banner warn"}, "The fork “" + displayName(pending.argument.name)
      + "” is unconfirmed. Retry uses the same version. ",
      button("Dismiss request", {class: "link", disabled: this.busy.has("retry"), onclick: () => this.agents.release(pending)})));
    if (row.replaced) notes.push(h("p", {class: "banner"}, "This name now belongs to a new agent. Earlier messages aren't shown."));
    if (p.detail) notes.push(h("p", {class: "banner warn"}, "The last run stopped: " + p.detail));
    if (p.warning) notes.push(h("p", {class: "banner warn", role: "note"}, h("strong", {}, "Outcome unknown. "), p.warning));
    if (row.error) notes.push(h("div", {class: "banner warn"}, explain(row.error), " ",
      h("button", {type: "button", class: "link", onclick: () => this.act("load:" + row.name, () => this.agents.load(row))}, "Try again")));
    const log = this.renderLog(row);
    const plan = this.renderPlan(row);
    const body = h("div", {class: "body"}, h("div", {class: "conversation"}, ...notes, log), plan);
    // Keep the textarea attached while status or account updates arrive.
    if (this.pane.lastChild === this.composer) {
      this.pane.firstChild.replaceWith(head);
      this.composer.previousSibling.replaceWith(body);
    } else {
      this.pane.replaceChildren(head, body, this.composer);
    }
  }

  renderLog(row) {
    const pending = row.pendingSend;
    const key = row.name + "|" + row.birth + "|" + row.messages.length + "|" + (pending?.state ?? "") + "|" + row.loaded
      + "|" + this.busy.has("retry-send") + "|" + (phase(row.status).kind);
    if (this.drawnLog === key && this.logNode) return this.logNode;
    const stick = !this.logNode || this.logNode.scrollHeight - this.logNode.scrollTop - this.logNode.clientHeight < 48;
    const items = row.messages.map(m => this.message(m));
    if (pending) items.push(this.pendingMessage(row, pending));
    if (phase(row.status).kind === "working" && !pending) items.push(h("div", {class: "msg agent thinking", "aria-label": "Working"}, h("i"), h("i"), h("i")));
    if (!items.length) items.push(h("p", {class: "sub pad"}, row.loaded ? "No messages yet." : "Loading conversation…"));
    const node = h("div", {class: "log", role: "log", tabindex: "0", "aria-label": "Conversation"}, items);
    this.logNode = node;
    this.drawnLog = key;
    if (stick) requestAnimationFrame(() => { node.scrollTop = node.scrollHeight; });
    return node;
  }

  message(m) {
    if (m.role === "tool") {
      return h("details", {class: "msg tool " + (m.ok ? "ok" : "bad")},
        h("summary", {}, h("code", {}, m.name), m.ok ? "" : h("span", {class: "bad"}, " failed")),
        m.text && h("pre", {}, m.text));
    }
    return h("div", {class: "msg " + m.role},
      m.context && h("span", {class: "chip"}, "Context · " + contextLabel(m.context)),
      h("div", {class: "text"}, m.text));
  }

  pendingMessage(row, pending) {
    const doubt = pending.state === "doubt";
    return h("div", {class: "msg user pending" + (doubt ? " doubt" : "")},
      pending.shown.context && h("span", {class: "chip"}, "Context · " + contextLabel(pending.shown.context)),
      h("div", {class: "text"}, pending.shown.text),
      h("p", {class: "status"}, doubt
        ? "Not confirmed. It may have been received. Retry sends the identical message, model, allowance and access."
        : "Sending…"),
      doubt && h("div", {class: "row-actions"},
        button("Retry exactly", {class: "secondary", disabled: this.busy.has("retry-send"),
          onclick: () => this.act("retry-send", () => this.agents.deliver(row))}),
        button("Discard", {class: "ghost", onclick: () => this.agents.discard(row)})));
  }

  renderPlan(row) {
    const steps = row.status?.plan ?? [];
    if (!steps.length) return h("aside", {class: "plan", "aria-label": "Plan"}, h("p", {class: "kicker"}, "Plan"),
      h("p", {class: "sub"}, "No plan yet."));
    const done = steps.filter(s => s.status?.tag === "Done").length;
    return h("aside", {class: "plan", "aria-label": "Plan"},
      h("p", {class: "kicker"}, "Plan · " + done + "/" + steps.length),
      h("ol", {}, steps.map(s => h("li", {class: (s.status?.tag ?? "Pending").toLowerCase()}, h("i", {"aria-hidden": "true"}), h("span", {}, s.text)))));
  }

  refreshComposer() {
    if (!this.agents) return;
    const draft = this.selected === "new";
    const row = this.row;
    const {text, context, scope} = this.draft ?? emptyDraft();
    this.modelRow.hidden = !draft;
    for (const label of this.scopes.children) {
      const value = label.dataset.scope;
      const radio = label.firstChild;
      const allowed = value === "Chat" || Boolean(this.project);
      radio.disabled = !allowed;
      radio.checked = value === scope;
      label.hidden = !allowed;
      label.title = value === "Chat" ? "No project access" : (value === "Propose" ? "May edit a change and propose it to " : "May read ") + this.project;
    }
    this.scopes.hidden = !this.project;
    const owner = this.draft;
    this.chip.replaceChildren(...(context ? [h("span", {class: "chip attach"},
      "From Dev · " + contextLabel(context),
      h("button", {type: "button", class: "icon", "aria-label": "Remove context",
        onclick: () => { owner.context = null; this.changed(owner); }}, glyph("close")))] : []));
    let reason, label;
    if (draft && this.pendingCreate) {
      label = "Retry exactly";
      this.send.disabled = this.busy.has("retry") || this.busy.has("create");
    } else if (draft) {
      const model = this.fresh.model.trim();
      const busy = this.busy.has("create") || this.busy.has("retry");
      const named = !this.fresh.name.trim() || Boolean(slug(this.fresh.name));
      const fake = {name: "new", model, status: null, pendingSend: null};
      const sendReason = this.agents.blocked(fake, text, scope);
      const tooLong = bytes(this.fresh.instructions) > INSTRUCTIONS_MAX;
      this.instructions.setAttribute("aria-invalid", String(tooLong));
      this.starters.hidden = Boolean(this.fresh.instructions.trim()) || this.instructions.disabled;
      reason = !named ? "Use letters or numbers in the name."
        : tooLong ? "Instructions must fit in 64 KiB of UTF-8 text."
        : !validModel(model) ? "Enter a model such as provider/model-name."
        : busy ? "Creating…"
        : sendReason && text.trim() ? sendReason + " You can still create an agent and keep your draft." : null;
      label = !sendReason ? "Start" : "Create agent";
      this.send.disabled = busy || !named || tooLong || !validModel(model);
    } else {
      const sending = row && this.busy.has("send:" + row.name);
      reason = row ? (sending ? "Sending…" : this.agents.blocked(row, text, scope)) : "Open an agent first.";
      if (reason === "Write a message.") reason = null;
      label = scope === "Chat" ? "Send" : "Send · " + SCOPE_LABEL[scope];
      this.send.disabled = sending || Boolean(this.agents.blocked(row, text, scope));
    }
    this.send.textContent = label;
    this.reason.textContent = reason ?? "";
    this.reason.hidden = !reason;
    this.input.disabled = !draft && !row;
  }

  renderToasts() {
    // Keep each notice's node so a new one doesn't replay the others' entrance.
    this.toasts.replaceChildren(...this.notices.map(n => n.node ??= h("div", {class: "toast" + (n.info ? " info" : "")},
      h("p", {}, n.text),
      h("button", {type: "button", class: "icon", "aria-label": "Dismiss", onclick: () => this.dismiss(n)}, glyph("close")))));
  }

  // ---------- dialogs ----------

  showDialog(title, body, confirm) {
    const form = h("form", {method: "dialog"},
      h("h2", {}, title), ...body,
      h("div", {class: "row-actions end"},
        h("button", {type: "submit", value: "cancel", class: "ghost", formnovalidate: true}, "Cancel"),
        confirm));
    this.dialog.replaceChildren(form);
    if (this.dialog.showModal) this.dialog.showModal(); else this.dialog.setAttribute("open", "");
    return form;
  }

  closeDialog() {
    if (this.dialog.close) this.dialog.close(); else this.dialog.removeAttribute("open");
  }

  forkDialog(row) {
    const confirm = h("button", {type: "button", class: "primary"}, "Fork");
    const suggested = suggest(baseOf(row.name), this.agents.rows.keys());
    const name = h("input", {type: "text", spellcheck: false, autocomplete: "off", maxlength: 64, placeholder: displayName(suggested),
      oninput: () => { confirm.disabled = Boolean(name.value.trim()) && !slug(name.value); },
      onkeydown: e => { if (e.key === "Enter") { e.preventDefault(); confirm.click(); } }});
    this.showDialog("Fork “" + this.labelOf(row) + "”", [
      h("p", {class: "sub"}, "Copies the conversation and plan exactly as of version " + row.status.version
        + ". The fork can't spend or touch the project until you send it a message."),
      h("label", {class: "field"}, h("span", {}, "Name (optional)"), name),
      h("p", {class: "field"}, "Keeps the same model ", h("code", {}, row.status.model), "."),
    ], confirm);
    confirm.addEventListener("click", () => {
      if (confirm.disabled) return;
      const base = name.value.trim() ? slug(name.value) : suggested;
      this.closeDialog();
      this.act("fork", async () => this.select((await this.agents.fork(row, {base})).name));
    });
  }

  removeDialog(row) {
    const confirm = h("button", {type: "button", class: "primary danger"}, "Remove");
    this.showDialog("Remove “" + this.labelOf(row) + "”?", [
      h("p", {class: "sub"}, "Its conversation and plan are deleted. If another agent has taken this name since you opened it, nothing is removed."),
    ], confirm);
    confirm.addEventListener("click", () => {
      this.closeDialog();
      this.act("remove", async () => {
        await this.agents.remove(row);
        if (this.selected === row.name) this.select(null);
      });
    });
  }
}

export async function mount(root, profile, sdk, deps = {}) {
  const view = new View(root, profile ?? {});
  let manager, accounts, agents, closed = false;
  const stops = [];
  const onHash = () => view.takeContext(location.hash);
  const onFocus = () => { agents?.refreshAccount(); agents?.list().catch(() => {}); };
  window.addEventListener("hashchange", onHash);
  window.addEventListener("focus", onFocus);
  const unmount = async () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("hashchange", onHash);
    window.removeEventListener("focus", onFocus);
    view.off?.();
    agents?.close();
    for (const stop of stops) stop?.();
    await Promise.allSettled([manager?.close?.(), accounts?.close?.()]);
    root.replaceChildren();
    root.classList.remove("agents");
    delete root.dataset.view;
  };

  const connect = deps.connect ?? (await import("./bindings/wire.js")).connect;
  const open = (bindings, part) => bindings && part?.url && part?.token
    ? connect(bindings, bindings.module ?? "main", part.url, part.token)
    : Promise.reject(Object.assign(new Error("Not configured."), {code: "unavailable"}));
  const [m, a] = await Promise.allSettled([open(sdk?.agent, profile?.agent), open(sdk?.accounts, profile?.accounts)]);
  if (closed) {
    await Promise.allSettled([m.value?.close?.(), a.value?.close?.()]);
    return {unmount};
  }
  accounts = a.status === "fulfilled" ? a.value : null;
  if (m.status !== "fulfilled") {
    await accounts?.close?.();
    accounts = null;
    view.pane.replaceChildren(h("div", {class: "empty"},
      h("p", {class: "kicker"}, "Agents"),
      h("h1", {}, "Can't reach the agent service"),
      h("p", {class: "sub"}, explain(m.reason)),
      view.links.home && h("a", {class: "primary", href: view.links.home}, "Back to Home")));
    return {unmount};
  }
  manager = m.value;
  agents = new Agents({manager, accounts, random: deps.random, projectScopes: Boolean(view.project)});
  if (!accounts) agents.account = {error: a.reason};
  view.bind(agents);
  const states = new Map();
  const showConnection = () => {
    const [name, state] = [...states].find(([, s]) => s !== "open") ?? [];
    view.connection.hidden = !name;
    view.connection.textContent = !name ? "" : state === "reconnecting" ? "Reconnecting to " + name + "…" : name + " is disconnected";
  };
  for (const [wire, name] of [[manager, "the agent service"], [accounts, "Accounts"]]) {
    if (!wire?.listen) continue;
    stops.push(wire.listen(state => { states.set(name, state); showConnection(); }));
  }
  view.render();
  onHash();
  await Promise.allSettled([
    agents.list().catch(() => {}),
    agents.refreshAccount(),
  ]);
  if (!view.fresh.model) {
    view.fresh.model = agents.allowance().model ?? DEFAULT_MODEL;
    view.loadComposer();
  }
  view.render();
  return {unmount};
}
