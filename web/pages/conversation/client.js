// Agents state over two wires: the agent manager and (optionally) Accounts.
// `manager.call(name, argument)` and `accounts.call(name, argument)` follow
// lib/wire.js: they answer the Ok value or throw {code, message}.
import {
  INSTRUCTIONS_MAX, SCOPES, allowance, blocked, bytes, catalog, compose, fault, hex, inDoubt, project, projectWork, sameCatalog, slug, some, validModel, validName,
} from "./model.js";

const PAGE = 64;
const FOLLOW_MS = 900;
const TITLE_SCAN = 16;
const READERS = 8;

export class Agents {
  constructor({manager, accounts, random, projectScopes = false}) {
    this.manager = manager;
    this.accounts = accounts;
    this.random = random ?? (n => crypto.getRandomValues(new Uint8Array(n)));
    this.projectScopes = projectScopes;
    this.rows = new Map();
    this.account = accounts ? {status: null} : {error: fault("unavailable", "Accounts is not connected.")};
    // In-doubt create and fork requests, kept with every field they were sent with.
    this.unconfirmed = [];
    // Names the service refused. A deleted agent's name is never used again,
    // and the list can't show it.
    this.taken = new Set();
    this.listed = false;
    this.listError = null;
    this.listeners = new Set();
    this.refreshing = null;
    this.closed = false;
    // Set while the manager's wire reports "closed". Calls would fail at once
    // and the wire does not reconnect by itself, so sends stay off.
    this.offline = false;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { if (!this.closed) for (const fn of this.listeners) fn(); }

  close() {
    this.closed = true;
    for (const row of this.rows.values()) clearTimeout(row.timer);
    this.listeners.clear();
  }

  allowance() { return allowance(this.account); }

  blocked(row, text, scope) {
    return blocked({account: this.account, row, text, scope, projectScopes: this.projectScopes, offline: this.offline});
  }

  async refreshAccount() {
    if (!this.accounts) return this.account;
    try {
      const status = await this.accounts.call("status", undefined);
      this.account = {status};
    } catch (error) {
      this.account = {error};
    }
    this.emit();
    return this.account;
  }

  // One owner's agents are told apart by name alone, and a name is never reused.
  track(name) {
    const prior = this.rows.get(name);
    if (prior) return prior;
    const row = {
      name, status: null, model: null, title: null, messages: [], work: [], from: 0, tools: new Map(),
      loaded: false, error: null, pendingSend: null, timer: null, reading: null,
      access: null, accessError: null, accessReading: null, accessWriting: null,
    };
    this.rows.set(name, row);
    return row;
  }

  drop(row) {
    clearTimeout(row.timer);
    if (this.rows.get(row.name) === row) this.rows.delete(row.name);
  }

  names() { return [...this.rows.keys(), ...this.taken]; }

  async status(row) {
    const status = await this.manager.call("status", row.name);
    if (typeof status?.version !== "bigint" || typeof status.next_pos !== "bigint" || typeof status.waiting !== "bigint"
        || !(status.scope?.tag === "None" || SCOPES.includes(some(status.scope)?.tag))) {
      throw fault("unavailable", "The agent service sent an unreadable status.");
    }
    row.status = status;
    row.model = status.model;
    return status;
  }

  async sync(row) {
    try {
      await this.status(row);
      row.error = null;
      if (row.title == null) await this.titleOf(row);
    } catch (error) {
      row.error = error;
    }
  }

  async titleOf(row) {
    if (row.messages.length) {
      row.title = row.messages.find(m => m.role === "user")?.text.split("\n")[0].slice(0, 80) ?? "";
      return;
    }
    const end = Number(row.status.next_pos);
    if (!end) { row.title = ""; return; }
    const page = await this.manager.call("transcript", {name: row.name, from: 0n, limit: BigInt(Math.min(end, TITLE_SCAN))});
    const first = page.entries.map(([pos, entry]) => project(Number(pos), entry, new Map())).find(m => m?.role === "user");
    row.title = first ? first.text.split("\n")[0].slice(0, 80) : "";
  }

  async inventory() {
    const names = [];
    for (;;) {
      const page = await this.manager.call("sessions", {after: names.length ? {tag: "Some", value: names.at(-1)} : {tag: "None"}});
      if (!Array.isArray(page) || !page.every(validName)) throw fault("unavailable", "The agent service sent an unreadable list.");
      names.push(...page);
      if (page.length < PAGE) return names;
    }
  }

  async list() {
    let names;
    try {
      names = await this.inventory();
    } catch (error) {
      this.listError = error;
      this.emit();
      throw error;
    }
    const waiting = names.map(name => this.track(name));
    await Promise.all(Array.from({length: READERS}, async () => {
      for (let row; (row = waiting.pop());) await this.sync(row);
    }));
    const listed = new Set(names);
    for (const row of this.rows.values()) if (!listed.has(row.name)) this.drop(row);
    this.listed = true;
    this.listError = null;
    for (const row of this.rows.values()) if (busy(row.status)) this.follow(row);
    this.emit();
    return [...this.rows.values()];
  }

  // Catch up with the server: the list, the allowance, any new messages in
  // conversations already open here and their app access. Reads only, so a
  // refresh never resends anything and never touches a draft. Overlapping
  // calls share one pass.
  refresh() {
    this.refreshing ??= (async () => {
      await Promise.allSettled([this.list(), this.refreshAccount()]);
      await Promise.allSettled([...this.rows.values()].flatMap(row => [
        row.loaded && row.status && Number(row.status.next_pos) > row.from ? this.load(row) : null,
        row.access || row.accessError ? this.permissions(row) : null,
      ]));
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  // ---------- app access ----------

  // Order reads after any pending edit. A failed refresh retires the
  // snapshot so stale offers cannot remain actionable.
  permissions(row) {
    row.accessReading ??= (async () => {
      try {
        if (row.accessWriting) await row.accessWriting.catch(() => {});
        const value = catalog(await this.manager.call("permissions", row.name));
        if (this.rows.get(row.name) !== row) return row.access;
        if (!sameCatalog(row.access, value)) row.access = value;
        row.accessError = null;
      } catch (error) {
        row.access = null;
        row.accessError = error;
      } finally {
        row.accessReading = null;
        this.emit();
      }
      return row.access;
    })();
    return row.accessReading;
  }

  // Grant or revoke one whole app key, against the version the owner saw.
  // A conflict or a lost reply is never retried: the current access is read
  // back and the owner chooses again.
  async consent(row, reviewed, {app, birth, key}, allow) {
    if (row.accessReading) await row.accessReading;
    const matches = p => p.app === app && p.birth === birth && p.key === key;
    if (this.closed || this.rows.get(row.name) !== row || !reviewed || reviewed !== row.access || row.accessWriting
        || typeof allow !== "boolean" || (allow && !reviewed.available.some(matches))
        || reviewed.allowed.some(a => matches(a.permission)) === allow) {
      throw fault("access_changed", "Review app access again.");
    }
    const choice = {app, birth, key, expected: reviewed.version, allow};
    let value;
    try {
      row.accessWriting = this.manager.call("consent", {name: row.name, choice});
      value = catalog(await row.accessWriting);
    } catch (error) {
      if (error?.code !== "stale" && !inDoubt(error)) {
        row.access = null;
        row.accessError = error;
        this.emit();
        throw error;
      }
      await this.permissions(row);
      throw fault(inDoubt(error) ? "access_doubt" : "access_changed", error.message);
    } finally {
      row.accessWriting = null;
    }
    if (this.rows.get(row.name) === row) {
      row.access = value;
      row.accessError = null;
    }
    this.emit();
    return value;
  }

  // Read the transcript from the last held position. A page spans exactly the
  // requested window; next_pos is the end of the whole log.
  load(row) {
    row.reading ??= this.read(row).finally(() => { row.reading = null; });
    return row.reading;
  }

  async read(row) {
    const status = await this.status(row);
    const end = Number(status.next_pos);
    if (end < row.from) throw fault("stale", "This agent's history changed. Refresh the list.");
    const tools = new Map(row.tools), delta = [];
    let from = row.from;
    while (from < end) {
      const limit = Math.min(end - from, PAGE);
      const page = await this.manager.call("transcript", {name: row.name, from: BigInt(from), limit: BigInt(limit)});
      if (Number(page.next_pos) < end) throw fault("stale", "This agent's history moved backwards.");
      let previous = from - 1;
      for (const [pos, entry] of page.entries) {
        const at = Number(pos);
        if (at <= previous || at >= from + limit) throw fault("unavailable", "The transcript was out of order.");
        previous = at;
        const shown = project(at, entry, tools);
        if (shown) delta.push(shown);
      }
      from += limit;
    }
    row.from = from;
    row.tools = tools;
    row.messages.push(...delta);
    if (delta.some(m => m.step)) row.work = projectWork(row.messages);
    row.loaded = true;
    row.error = null;
    if (!row.title) row.title = row.messages.find(m => m.role === "user")?.text.split("\n")[0].slice(0, 80) ?? "";
    this.emit();
    if (busy(status)) this.follow(row);
    return row;
  }

  follow(row) {
    clearTimeout(row.timer);
    if (this.closed || this.rows.get(row.name) !== row) return;
    row.timer = setTimeout(async () => {
      try {
        await this.load(row);
        if (!busy(row.status)) await this.refreshAccount();
      } catch (error) {
        if (this.closed || this.rows.get(row.name) !== row) return;
        row.error = error;
        this.emit();
      }
    }, FOLLOW_MS);
  }

  // Identifies one request. A retry sends the same key, so it can't run twice.
  key() { return "m-" + hex(this.random(16)); }

  name(name) {
    if (slug(name) !== name || !validName(name)) throw fault("invalid", "Use letters, numbers or dashes in the name.");
    return name;
  }

  // Creating costs nothing and needs no account, so it never waits on Accounts.
  // An unconfirmed create is retried exactly, whatever was typed since.
  async create({model, name, instructions = ""}) {
    let request = this.unconfirmed.find(u => u.kind === "create");
    if (!request) {
      if (!validModel(model)) throw fault("invalid", "Enter a model such as provider/model-name.");
      if (typeof instructions !== "string" || bytes(instructions) > INSTRUCTIONS_MAX) {
        throw fault("invalid", "Instructions must fit in 64 KiB of UTF-8 text.");
      }
      const system = instructions.trim() ? {tag: "Some", value: instructions} : {tag: "None"};
      request = {kind: "create", argument: {name: this.name(name), system, model, key: this.key()}};
    }
    return this.retry(request);
  }

  hold(request, error) {
    if (error?.code === "exists") this.taken.add(request.argument.name);
    // An agent can be registered before its first connection succeeds.
    if (inDoubt(error) || (error?.code === "unavailable" && error.message !== "session limit reached")) {
      request.error = error;
      if (!this.unconfirmed.includes(request)) this.unconfirmed.push(request);
    } else {
      this.release(request);
    }
    this.emit();
  }

  release(request) {
    this.unconfirmed = this.unconfirmed.filter(u => u !== request);
    this.emit();
  }

  // Sends a create or fork, again if needed, and opens the agent it made.
  async retry(request) {
    const {name, model} = request.argument;
    try {
      await this.manager.call(request.kind, request.argument);
    } catch (error) {
      this.hold(request, error);
      throw error;
    }
    this.release(request);
    const row = this.track(name);
    if (request.kind === "create") { row.title = ""; row.model = model; }
    try { await this.load(row); } catch (error) { row.error = error; }
    this.emit();
    return row;
  }

  // A send names the payer's reviewed offer and the chosen scope. Every field
  // is fixed here and reused unchanged by a retry.
  async send(row, {text, scope = "Chat", context}) {
    const reason = this.blocked(row, text, scope);
    if (reason) throw fault("invalid", reason);
    const a = this.allowance();
    row.pendingSend = {
      shown: {text, context, scope},
      request: {
        name: row.name,
        key: this.key(),
        text: compose(text, context),
        offer: {model: a.model, generation: a.generation},
        scope: {tag: scope},
      },
      state: "sending", error: null,
    };
    return this.deliver(row);
  }

  async deliver(row) {
    const pending = row.pendingSend;
    if (!pending) throw fault("invalid", "Nothing is waiting to be sent.");
    pending.state = "sending";
    pending.error = null;
    this.emit();
    let placed;
    try {
      placed = await this.manager.call("submit", pending.request);
    } catch (error) {
      if (row.pendingSend === pending) {
        if (inDoubt(error)) Object.assign(pending, {state: "doubt", error});
        else row.pendingSend = null;
      }
      this.emit();
      throw error;
    }
    if (row.pendingSend === pending) row.pendingSend = null;
    this.emit();
    try { await this.load(row); } catch (error) { row.error = error; this.emit(); }
    return placed;
  }

  discard(row) {
    row.pendingSend = null;
    this.emit();
  }

  // Stops the run on screen. A message already waiting then starts.
  async stop(row) {
    const status = await this.status(row);
    if (some(status.active) != null) await this.manager.call("cancel", {name: row.name, run: status.active});
    await this.load(row);
  }

  // The copy starts from the newest version with no turn running. It gets its
  // own Store, so it can't spend or edit until its own send.
  async fork(row, name) {
    return this.retry({kind: "fork", argument: {from: row.name, name: this.name(name), key: this.key()}});
  }

  async remove(row) {
    // Already gone is what was asked, as when an earlier reply was lost.
    try { await this.manager.call("remove", row.name); }
    catch (error) { if (error?.code !== "missing") throw error; }
    this.taken.add(row.name);
    this.drop(row);
    this.emit();
  }
}

// A waiting message starts by itself once the current reply ends.
const busy = status => Boolean(status) && (some(status.active) != null || status.waiting > 0n);
