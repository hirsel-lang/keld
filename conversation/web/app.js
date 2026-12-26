// Keld Conversation. mount(root, profile, sdk) opens the agent manager and
// Accounts, then renders the agent list, transcript, plan and composer.
// Credentials stay in memory; nothing is written to browser storage.
import {Agents} from "./client.js";
import {
  DEFAULT_MODEL, INSTRUCTIONS_MAX, SCOPE_LABEL, SCOPES, accessGroups, activeApps, bytes, contextLabel, displayName, explain, inDoubt,
  WORK_LABEL, agentLink, labels, mcpCommand, parseContext, phase, reviewLink, slug, some, stepLabel, suggest, toolLabel, validModel, viewLink,
} from "./model.js";
import {actions, browser, button, caption, card, field, group, heading, link, stack, text} from "../../essentials-ui/host.js";

const emptyDraft = () => ({text: "", context: null, scope: "Chat"});

// These are editable starting points. Only the text the user reviews is saved.
const STARTERS = [
  ["Reviewer", "Review the work I share. Start with the most important problem, cite the evidence and suggest a way to verify each fix."],
  ["Planner", "Turn my goal into a short plan. Identify dependencies, call out decisions I need to make and finish with the first concrete step."],
  ["Editor", "Edit for clarity while keeping my voice. Show a revised draft, then explain the most important change."],
];


const disclosure = (name, active, run) => button(name, run, {kind:"Disclosure", active});
const primary = (name, run, disabled) => button(name, run, {kind:"Primary", disabled});

class View {
  constructor(ui, profile) {
    this.ui = ui;
    this.profile = profile;
    this.links = {
      home: viewLink(profile.home), surface: viewLink(profile.surfaceView), accounts: viewLink(profile.accountsView),
    };
    this.project = typeof profile.project === "string" && profile.project.trim() ? profile.project.trim() : null;
    this.selected = null;
    this.listVisible = true;
    this.showWork = false;
    // Each open agent keeps its own unsent text, project context and access, in
    // memory only. A fork or a reused name is a new row with an empty draft.
    this.drafts = new WeakMap();
    this.fresh = {...emptyDraft(), name: "", model: "", instructions: ""};
    this.labels = new Map();
    this.loose = null;        // project context not yet claimed by an agent
    this.notices = [];
    this.busy = new Set();
    this.expanded = new WeakSet();
    this.earlier = 0;
    this.modal = null;
    this.setup = false;
    this.connection = [];
  }

  bind(agents) {
    this.agents = agents;
    this.off = agents.on(() => this.render());
  }

  get row() {
    return this.agents?.rows.get(this.selected) ?? null;
  }

  // Errors stay until dismissed; plain information fades.
  notify(error) {
    const info = typeof error === "string";
    const text = info ? error : explain(error);
    const note = {text, info, error};
    this.notices = [...this.notices.filter(n => n.text !== text), note].slice(-3);
    if (info) note.timer = setTimeout(() => this.dismiss(note), 5000);
    this.render();
  }

  dismiss(note) {
    clearTimeout(note.timer);
    this.notices = this.notices.filter(n => n !== note);
    this.render();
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
    if (this.selected === null) return this.fresh;
    const row = this.row;
    return row ? this.draftOf(row) : null;
  }

  changed(draft) {
    if (draft === this.draft) this.render();
  }

  labelOf(row) {
    return this.labels.get(row.name) ?? displayName(row.name);
  }

  // The name for a new agent or fork: the typed name, or a free suggestion.
  // Null when the typed name has nothing usable.
  nameFor(typed, fallback) {
    if (typed.trim()) return slug(typed) || null;
    return suggest(fallback, this.agents.names());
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
      if (!this.row) this.loose = context;
      this.listVisible = false;
      this.draft.context = context;
      this.focus = "Message";
      this.notify("Added saved context. Nothing was sent.");
    } catch (error) {
      this.notify(error);
    } finally {
      if (hash && /^#?context=/.test(hash)) this.address();
    }
    this.render();
  }

  // The open agent is in the address, so its link can be copied or bookmarked.
  address() {
    const hash = this.selected === null ? "" : "#agent=" + this.selected;
    if (location.hash !== hash) history.replaceState(null, "", location.pathname + location.search + hash);
  }

  // Another agent may have just created it, so look once more before giving up.
  async follow(hash) {
    const link = agentLink(hash);
    if (!link || (this.selected !== null && link.name === this.selected)) return;
    if (link.name && !this.agents.rows.has(link.name)) await this.agents.refresh();
    if (location.hash !== hash) return;
    // Without the list there's no telling; the page already says it couldn't load.
    if (this.agents.listError) return;
    if (link.name && this.agents.rows.has(link.name)) return this.select(link.name);
    this.address();
    this.notify("There's no agent with that name. It may have been removed.");
  }

  select(name, listVisible = false) {
    this.selected = name;
    this.address();
    this.listVisible = listVisible;
    this.showWork = false;
    this.earlier = 0;
    this.modal = null;
    const row = this.row;
    if (row && this.loose) {
      if (this.fresh.context === this.loose) {
        this.fresh.context = null;
        this.draftOf(row).context ??= this.loose;
      }
      this.loose = null;
    }
    if (row && !row.loaded) this.act("load:" + row.name, () => this.agents.load(row));
    if (row && !row.access) this.agents.permissions(row);
    if (!name && !this.fresh.model) this.fresh.model = this.agents?.allowance().model ?? DEFAULT_MODEL;
    if (!listVisible) this.focus = "Message";
    this.render();
  }

  // Read-only catch-up with the server. Drafts, focus and pending sends stay.
  async refresh() {
    const open = this.row;
    await this.agents.refresh();
    if (open && this.selected === null && !this.agents.rows.has(open.name)) {
      this.notify("That agent was removed elsewhere.");
    }
  }

  submit() {
    if (this.selected === null) return this.start();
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
    this.setup = false;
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
    const name = this.nameFor(draft.name, "agent");
    const instructions = draft.instructions;
    if (!name || !validModel(model) || bytes(instructions) > INSTRUCTIONS_MAX) return;
    const message = {text: draft.text, context: draft.context, scope: draft.scope};
    const trial = {name: "new", model, status: null, pendingSend: null};
    const sending = Boolean(message.text.trim()) && !this.agents.blocked(trial, message.text, message.scope);
    const reviewed = this.reviewed();
    return this.act("create", async () => {
      const row = await this.agents.create({model, name, instructions});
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

  render() {
    if (!this.agents) return;
    this.labels = labels(this.agents.rows.keys());
    if (this.selected && !this.row) {
      this.selected = null;
      this.listVisible = true;
      this.modal = null;
      this.address();
    }
    const a = this.agents.allowance();
    const allowance = a.ready ? a.text : {offline:"Accounts unavailable", loading:"Checking…",
      disconnected:"Model off", paused:"Paused", spent:"Allowance used"}[a.kind];
    const nav = [
      actions(text("Conversation", "Subheading"), link("Home", this.links.home),
        link("Surface", this.links.surface), link("Accounts", this.links.accounts)),
      actions(text(allowance, "Status"), a.ready && caption(a.model),
        button("Check allowance", () => this.act("account", () => this.agents.refreshAccount()))),
      ...this.connection,
      ...this.notices.map(n => stack(text(n.text, n.info ? "Status" : "Alert"), button("Dismiss", () => this.dismiss(n)))),
    ];
    const modal = this.modal;
    const compact = this.compact?.matches;
    const main = modal ? this.dialog(modal) : [
      ...nav, compact && actions(button("All agents", () => this.select(null, true))),
      ...(this.row ? this.session(this.row) : this.newAgent()), ...this.composer(),
    ];
    const side = modal ? [] : [...(compact && this.listVisible ? nav : []), ...this.inventory()];
    this.ui.draw({main:compact && this.listVisible && !modal ? [] : main, side, list:this.listVisible, dialog:modal?.title ?? "",
      focus:this.focus, escape:modal ? () => this.closeDialog() : undefined});
    this.focus = undefined;
  }

  inventory() {
    const {agents} = this;
    const items = [actions(text("Agents", "Subheading"), primary("New agent", () => this.select(null)))];
    for (const request of agents.unconfirmed) {
      const {name, from} = request.argument;
      const title = request.kind === "create" ? "New agent “" + displayName(name) + "”"
        : "Fork of " + (this.labels.get(from) ?? displayName(from)) + " as “" + displayName(name) + "”";
      const disabled = this.busy.has("retry");
      items.push(card(title, text(title), text("Not confirmed. Retrying repeats the same request.", "Alert"),
        button("Retry", () => this.retry(request), {disabled}),
        button("Dismiss", () => agents.release(request), {disabled})));
    }
    if (agents.listError) items.push(stack(text(explain(agents.listError), "Alert"),
      button("Try again", () => this.act("list", () => agents.list()))));
    else if (!agents.rows.size) items.push(stack(caption(agents.listed ? "No agents yet." : "Loading agents…")));
    const rows = [...agents.rows.values()].sort((a, b) => this.labelOf(a).localeCompare(this.labelOf(b)));
    for (const working of [true, false]) {
      const section = rows.filter(r => Boolean(phase(r.status).kind === "working" || r.pendingSend) === working);
      if (!section.length) continue;
      items.push(stack(caption(working ? "Working" : "Conversations")));
      for (const row of section) {
        const state = row.error && !row.status ? "Unavailable" : phase(row.status).label;
        const proposal = row.work.find(c => c.tip);
        const facts = [row.title, [row.pendingSend?.state === "doubt" ? "Unconfirmed message" : state, row.model].filter(Boolean).join(" · "),
          !working && proposal?.state === "proposed" && "Proposal #" + proposal.proposal + " ready to review"];
        items.push(stack(button(this.labelOf(row), () => this.select(row.name), {
          kind:"Ticket", id:row.name, active:row === this.row, value:facts.filter(Boolean).join("\n"),
        })));
      }
    }
    return items;
  }

  newAgent() {
    const d = this.fresh;
    const locked = Boolean(this.pendingCreate) || this.busy.has("create");
    const edit = key => value => { d[key] = value; this.render(); };
    return [
      stack(heading("New conversation"),
        caption((this.project ? "Choose access to " + this.project + " per message. " : "") +
          "New agents start without app access. You can allow apps after creating one."),
        field("Name", d.name, edit("name"), {disabled:locked, text:displayName(this.nameFor("", "agent")) + " (optional)"}),
        field("Model", d.model, edit("model"), {disabled:locked}),
        disclosure("Agent instructions", this.setup, () => { this.setup = !this.setup; this.render(); })),
      this.setup && !d.instructions.trim() && actions(STARTERS.map(([name, instructions]) => button(name, () => {
        if (d.instructions.trim() || locked) return;
        d.instructions = instructions;
        if (!d.name.trim()) d.name = name;
        this.focus = "Instructions";
        this.render();
      }, {disabled:locked}))),
      this.setup && stack(field("Instructions", d.instructions, edit("instructions"),
        {kind:"Instructions", disabled:locked, text:"Leave blank for the default assistant."}),
        caption("Saved with this agent. Project access is a separate choice.")),
      this.pendingCreate ? card("Unconfirmed request",
        text("We couldn't confirm “" + displayName(this.pendingCreate.argument.name) +
          "”. Retry uses the same name, instructions and model. Your message stays in the draft.", "Alert"),
        button("Dismiss request", () => this.agents.release(this.pendingCreate), {disabled:this.busy.has("retry")}))
        : stack(caption(this.agents.allowance().ready ? "Creating an agent is free. Sending a message uses the model allowance."
          : "Creating an agent is free. Your draft stays in this tab until you send it or reload.")),
    ];
  }

  composer() {
    const draft = this.draft;
    const row = this.row;
    const active = row?.access ? activeApps(row.access) : [];
    const scope = draft.scope;
    const model = this.fresh.model.trim();
    const reason = this.agents.blocked(row || {model}, draft.text, scope);
    let disabled, label, note;
    if (row) {
      disabled = this.busy.has("send:" + row.name) || Boolean(reason);
      label = scope === "Chat" ? "Send" : "Send · " + SCOPE_LABEL[scope];
      note = reason !== "Write a message." && reason;
    } else {
      const busy = this.busy.has("create") || this.busy.has("retry");
      const invalid = draft.name.trim() && !slug(draft.name) ? "Use letters or numbers in the name."
        : bytes(draft.instructions) > INSTRUCTIONS_MAX ? "Instructions must fit in 64 KiB of UTF-8 text."
        : !validModel(model) ? "Enter a model such as provider/model-name." : null;
      disabled = busy || (!this.pendingCreate && !!invalid);
      label = this.pendingCreate ? "Retry exactly" : reason ? "Create agent" : "Start";
      note = invalid || (busy ? "Creating…" : reason && draft.text.trim() &&
        reason + " You can still create an agent and keep your draft.");
    }
    const submit = () => { if (!disabled && draft === this.draft) this.submit(); };
    return [
      draft.context && actions(caption("Saved context · " + contextLabel(draft.context)),
        button("Remove context", () => { draft.context = null; this.changed(draft); })),
      stack(field("Message", draft.text, value => { draft.text = value; this.changed(draft); },
        {kind:"Message", text:"Ask the agent…", run:submit, id:"message:" + (row?.name ?? "")})),
      this.project && group("Choices", "Project access for this message", SCOPES.map(s =>
        button(SCOPE_LABEL[s], () => { draft.scope = s; this.changed(draft); }, {kind:"Radio", active:s === scope}))),
      this.project && stack(caption(scope === "Chat" ? "No project access. Apps you allowed still work."
        : scope === "Propose" ? "May edit and propose changes to " + this.project + ". Review is separate from activation."
          : "May read " + this.project + ".")),
      active.length > 0 && stack(button("Apps on: " + active.join(", "), () => this.openDialog("access", row))),
      actions(primary(label, submit, disabled), note && text(note, "Status")),
    ];
  }

  session(row) {
    const p = row.error && !row.status ? {kind:"failed", label:"Unavailable"} : phase(row.status);
    const working = p.kind === "working";
    const scope = some(row.status?.scope)?.tag;
    const pending = this.agents.unconfirmed.find(r => r.kind === "fork" && r.argument.from === row.name);
    const review = row.work.find(c => c.tip);
    const hasWork = Boolean(row.status?.plan?.length || row.work.length || (working && scope === "Propose"));
    const made = some(row.status?.made_by);
    const load = () => this.act("load:" + row.name, () => this.agents.load(row));
    const apps = row.access && activeApps(row.access);
    const access = !apps ? row.accessError ? "App access unavailable" : "Checking app access…"
      : apps.length ? "Apps: " + apps.join(", ") : "No app access";
    return [
      stack(heading(this.labelOf(row)), caption(row.title), text(p.label, "Status"),
        caption([row.model, made && "Created by " + (this.labels.get(made) ?? made), scope && "Last message: " + SCOPE_LABEL[scope]]
          .filter(Boolean).join(" · ")),
        row.status?.waiting > 0n && caption(row.status.waiting + (row.status.waiting === 1n ? " message" : " messages") + " waiting")),
      actions(review && link(review.proposal != null ? "Review in Surface" : "Open change in Surface",
        reviewLink(this.links.surface, review), (review.proposal != null ? "Review " : "Open ") + review.change + " in Surface"),
        working && button("Stop", () => this.act("stop", () => this.agents.stop(row)), {disabled:this.busy.has("stop")}),
        this.profile.forkReady && (pending ? button("Retry fork", () => this.retry(pending), {disabled:this.busy.has("retry")})
          : button("Fork", () => this.openDialog("fork", row), {disabled:!row.status || this.busy.has("fork") || this.busy.has("retry")})),
        button("Remove", () => this.openDialog("remove", row)), button("Refresh", load),
        button(access, () => this.openDialog("access", row)),
        hasWork && disclosure("Plan and changes", this.showWork, () => { this.showWork = !this.showWork; this.render(); })),
      pending && stack(text("Unconfirmed fork “" + displayName(pending.argument.name) + "”. Retrying repeats the same request.", "Alert"),
        button("Dismiss request", () => this.agents.release(pending), {disabled:this.busy.has("retry")})),
      p.detail && stack(text("The last run stopped: " + p.detail, "Alert")),
      p.warning && stack(text("Outcome unknown. " + p.warning, "Alert")),
      row.error && stack(text(explain(row.error), "Alert"), button("Try again", load)),
      ...(this.showWork ? this.work(row, working) : []),
      ...this.transcript(row, working),
    ];
  }

  transcript(row, working) {
    const messages = row.messages;
    const end = Math.max(0, messages.length - this.earlier);
    const move = by => { this.earlier = Math.max(0, this.earlier + by); this.render(); };
    const result = [messages.length > 20 && actions(
      button("Earlier messages", () => move(20), {disabled:end <= 20}),
      button("Newer messages", () => move(-20), {disabled:!this.earlier}))];
    for (const m of messages.slice(Math.max(0, end - 20), end)) {
      if (m.role === "tool") {
        const name = m.step ? stepLabel(m.step) : toolLabel(row.access, m.name) + (m.ok ? "" : " failed");
        const open = this.expanded.has(m);
        result.push(stack(disclosure(name, open, () => {
          if (open) this.expanded.delete(m);
          else this.expanded.add(m);
          this.render();
        }), open && caption(m.name), open && text(m.text, "Code")));
      } else {
        const by = m.role === "user" ? "You" : m.role === "agent" ? this.labelOf(row) : "Note";
        result.push(group(m.role === "user" ? "Bubble" : "Card", by, caption(by),
          m.context && caption("Context · " + contextLabel(m.context)), text(m.text)));
      }
    }
    const pending = row.pendingSend;
    if (pending) {
      const doubt = pending.state === "doubt";
      result.push(card("Pending message", pending.shown.context && caption("Context · " + contextLabel(pending.shown.context)),
        text(pending.shown.text), doubt ? text("Not confirmed. It may have been received. Retry sends the identical message, model, allowance and access.", "Alert")
          : text("Sending…", "Status"),
        doubt && button("Retry exactly", () => this.act("retry-send", () => this.agents.deliver(row)), {disabled:this.busy.has("retry-send")}),
        doubt && button("Discard", () => this.agents.discard(row))));
    } else if (working) result.push(stack(caption("Working…")));
    else if (!messages.length) result.push(stack(caption(row.loaded ? "No messages yet." : "Loading conversation…")));
    return result;
  }

  work(row, working) {
    const changes = row.work.map(c => {
      const href = reviewLink(this.links.surface, c);
      const note = {conflict:"Someone else saved this change first. The agent's edit wasn't kept.",
        doubt:"The agent couldn't confirm its last step. Check the change in Surface before asking it to continue.",
        failed:c.detail ? "Last step: " + c.detail : "The last step failed."}[c.state];
      return card(c.change, text(c.change, "Subheading"), text(c.state === "proposed" ? "Proposed #" + c.proposal : WORK_LABEL[c.state]),
        caption(c.tip ? (c.target ? "into " + c.target + " · " : "") + c.tip.rev.slice(0, 8) + " · generation " + c.tip.generation : "No saved tip yet"),
        note && text(note, "Alert"), href ? link(c.proposal != null ? "Review and land in Surface" : "Open in Surface", href)
          : c.tip && caption("Surface isn't linked here. Open " + c.change + " in Surface to review it."));
    });
    const steps = row.status?.plan ?? [];
    const done = steps.filter(s => s.status?.tag === "Done").length;
    return [
      working && stack(caption(changes.length ? "The agent is still working. Links follow its latest confirmed save."
        : "Changes appear here once the agent saves them.")),
      ...changes,
      steps.length > 0 && card("Plan", text("Plan · " + done + "/" + steps.length, "Subheading"),
        steps.map(s => text((s.status?.tag ?? "Pending") + " · " + s.text))),
    ];
  }

  openDialog(kind, row) {
    const title = {fork:"Fork “" + this.labelOf(row) + "”", remove:"Remove “" + this.labelOf(row) + "”?",
      access:"App access · " + this.labelOf(row)}[kind];
    this.modal = {kind, title, row, name:"", reviewed:row.access};
    this.focus = kind === "access" ? "Close" : kind === "fork" ? "Name (optional)" : "Cancel";
    this.render();
    if (kind === "access") this.agents.permissions(row);
  }

  closeDialog() {
    this.modal = null;
    this.render();
  }

  dialog(modal) {
    const {row, title, kind} = modal;
    const close = () => this.closeDialog();
    const header = stack(heading(title));
    if (kind === "remove") return [
      header, stack(text("Its conversation and plan are deleted. Agents it created stay. Its name can't be used again.")),
      actions(button("Cancel", close), button("Remove", () => {
        close();
        this.act("remove", async () => {
          await this.agents.remove(row);
          if (this.selected === row.name) this.select(null);
        });
      }, {kind:"Danger"})),
    ];
    if (kind === "fork") {
      const chosen = this.nameFor(modal.name, row.name);
      const fork = () => {
        const name = this.nameFor(modal.name, row.name);
        if (!name || this.modal !== modal || this.row !== row) return;
        close();
        this.act("fork", async () => this.select((await this.agents.fork(row, name)).name));
      };
      return [header, stack(text("Copies the conversation and plan as of the last finished reply. The fork can’t spend or touch the project until you send a message."),
        field("Name (optional)", modal.name, name => { modal.name = name; this.render(); },
          {text:displayName(suggest(row.name, this.agents.names())), run:fork}),
        caption("Keeps the same model " + row.model + ".")),
      actions(button("Cancel", close), primary("Fork", fork, !chosen))];
    }
    const reviewed = row.access;
    if (modal.reviewed !== reviewed) {
      modal.reviewed = reviewed;
      if (modal.confirming) {
        modal.confirming = null;
        modal.note = "App access changed. Review the current permissions before allowing access.";
      }
    }
    const busyKey = "consent:" + row.name;
    const disabled = this.busy.has(busyKey);
    const choose = (key, allow) => {
      if (reviewed !== row.access || this.modal !== modal || allow && modal.confirming !== key.id) return;
      modal.confirming = null;
      modal.note = "";
      this.act(busyKey, async () => {
        try {
          await this.agents.consent(row, reviewed, key, allow);
          modal.note = (allow ? "Allowed " : "Revoked ") + key.label + ".";
        } catch (error) { modal.note = explain(error); }
      });
    };
    const groups = accessGroups(reviewed);
    const body = [header, stack(button("Close", close),
      caption("Allowed apps work with any project setting. Each permission is a separate choice."),
      text(modal.note, "Status"), row.accessError && text(explain(row.accessError), "Alert"),
      row.accessError && button("Try again", () => this.agents.permissions(row)),
      !reviewed && !row.accessError && caption("Checking app access…"),
      reviewed && !groups.length && text("No installed app offers permissions yet. This agent can still chat."))];
    const state = {on:"Allowed", off:"Not allowed", review:"Changed by the app", gone:"No longer offered"};
    for (const app of groups) {
      body.push(stack(text(app.label, "Subheading"), caption(app.active ? app.active + " of " + app.keys.length + " allowed" : "Nothing allowed")));
      for (const k of app.keys) {
        const name = app.label + " " + k.label;
        const confirming = modal.confirming === k.id;
        body.push(card(confirming ? "Confirm " + k.label : name,
          text(k.label + " · " + state[k.state]),
          ...k.callables.flatMap(p => [text(p.name), caption(p.description)]),
          k.shares.length && caption("Separate from " + k.shares.join(", ") + ", which uses the same action. Each is allowed on its own."),
          k.state === "review" && text("This permission changed and is off. Revoke the old permission before allowing the new one.", "Alert"),
          k.state === "gone" && caption("The app no longer offers this. It can't be used. Revoke it to tidy up."),
          confirming ? [
            text("Let this agent use " + app.label + " · " + k.label + " without asking each time? You can revoke it whenever you like."),
            button("Cancel", () => { modal.confirming = null; this.render(); }, {disabled}),
            primary("Allow", () => choose(k, true), disabled),
          ] : k.state === "off"
            ? button("Allow…", () => { modal.confirming = k.id; modal.note = ""; this.focus = "Cancel"; this.render(); },
              {name:"Allow " + name, id:k.id, disabled})
            : button("Revoke", () => choose(k, false), {name:"Revoke " + name, id:k.id, disabled})));
      }
    }
    if (reviewed) {
      const command = mcpCommand(row.name);
      body.push(stack(disclosure("Use from an MCP client", modal.mcp, () => { modal.mcp = !modal.mcp; this.render(); })));
      if (modal.mcp) body.push(card("MCP command",
        text("An MCP client on this computer can use only the app permissions allowed for " + this.labelOf(row) + ". " +
          (groups.some(g => g.active) ? "Revoking here applies to the client's next call." : "Nothing is allowed yet.")),
        command ? [
          text(command, "Code"),
          button("Copy command", async () => {
            try {
              await navigator.clipboard.writeText(command);
              modal.copy = "Copied. Run this in your private terminal with tracing off.";
            } catch {
              modal.copy = "Couldn't copy automatically. Select the command below and copy it.";
              modal.fallback = true;
              this.focus = "Command";
            }
            this.render();
          }),
          text(modal.copy, "Status"),
          modal.fallback && field("Command", command, () => {}, {kind:"Instructions"}),
          caption("Set AGENTS_URL to your trusted Agents Wire URL. Run from the Keld root with tracing off. Enter the Agents seed at the private terminal prompt. The credential lasts 15 minutes."),
        ] : caption("This agent’s name can't be passed to the command safely, so no command is offered.")));
    }
    return body;
  }
}

export async function mount(root, profile, sdk, deps = {}) {
  const ui = deps.ui ?? browser(root, "Conversation");
  const view = new View(ui, profile ?? {});
  view.compact = globalThis.matchMedia?.("(max-width: 889px)");
  const resize = () => view.render();
  view.compact?.addEventListener("change", resize);
  let manager, accounts, agents, closed = false;
  const stops = [];
  const onHash = () => {
    view.takeContext(location.hash);
    if (agents && !closed) view.follow(location.hash);
  };
  // Catch up whenever the page comes back into view, and every ~30 s while it
  // stays visible, so a conversation continued on another device shows here.
  const visible = () => document.visibilityState !== "hidden";
  const onFocus = () => { if (agents && !closed) view.refresh(); };
  const onVisibility = () => { if (visible()) onFocus(); };
  const ticker = setInterval(onVisibility, deps.refreshMs ?? 30000);
  window.addEventListener("hashchange", onHash);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  const unmount = async () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("hashchange", onHash);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
    clearInterval(ticker);
    view.off?.();
    for (const note of view.notices) clearTimeout(note.timer);
    agents?.close();
    for (const stop of stops) stop?.();
    view.compact?.removeEventListener("change", resize);
    ui.close();
    await Promise.allSettled([manager?.close?.(), accounts?.close?.()]);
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
    ui.draw({main:[stack(heading("Can't reach the agent service"), text(explain(m.reason), "Alert"),
      primary("Reconnect", () => location.reload()), link("Back to Home", view.links.home))]});
    await accounts?.close?.();
    accounts = null;
    return {unmount};
  }
  manager = m.value;
  agents = new Agents({manager, accounts, random: deps.random, projectScopes: Boolean(view.project)});
  if (!accounts) agents.account = {error: a.reason};
  view.bind(agents);
  const states = new Map();
  const showConnection = () => {
    const [name, state] = [...states].find(([, s]) => s !== "open") ?? [];
    view.connection = !name ? [] : [stack(
      text(state === "reconnecting" ? "Reconnecting to " + name + "…" : name[0].toUpperCase() + name.slice(1) + " is disconnected", "Alert"),
      state === "closed" && caption("Unsent drafts are not kept."),
      state === "closed" && button("Reload", () => location.reload()))];
    view.render();
  };
  for (const [wire, name] of [[manager, "the agent service"], [accounts, "Accounts"]]) {
    if (!wire?.listen) continue;
    stops.push(wire.listen(state => {
      const was = states.get(name);
      states.set(name, state);
      if (wire === manager) agents.offline = state === "closed";
      showConnection();

      // Back from a drop: catch up on what happened meanwhile. Reads only.
      if (state === "open" && was && was !== "open" && !closed) view.refresh();
    }));
  }
  view.render();
  view.takeContext(location.hash);
  await Promise.allSettled([
    agents.list().catch(() => {}),
    agents.refreshAccount(),
  ]);
  if (!view.fresh.model) {
    view.fresh.model = agents.allowance().model ?? DEFAULT_MODEL;
  }
  view.render();
  if (!closed) await view.follow(location.hash);
  return {unmount};
}
