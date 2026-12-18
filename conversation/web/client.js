// Agents state over two wires: the agent manager and (optionally) Accounts.
// `manager.call(name, argument)` and `accounts.call(name, argument)` follow
// bindings/wire.js: they answer the Ok value or throw {code, message}.
import {
  INSTRUCTIONS_MAX, allowance, blocked, bytes, catalog, compose, fault, hex, inDoubt, newName, project, projectWork, sameCatalog, slug, some, validModel, validName,
} from "./model.js";

const PAGE = 64;
const FOLLOW_MS = 900;
const TITLE_SCAN = 16;

const instance = row => ({name: row.name, expected: {text: row.birth}});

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

  track(name, birth) {
    const prior = this.rows.get(name);
    if (prior && prior.birth === birth) return prior;
    if (prior) clearTimeout(prior.timer);
    const row = {
      name, birth, status: null, model: null, title: null, messages: [], work: [], from: 0, tools: new Map(),
      loaded: false, error: null, pendingSend: null, timer: null, reading: null,
      access: null, accessError: null, accessReading: null, accessWriting: null,
      replaced: Boolean(prior?.birth && birth),
    };
    this.rows.set(name, row);
    return row;
  }

  async inspect(name) {
    const found = await this.manager.call("inspect", name);
    const birth = found?.place?.text;
    if (typeof birth !== "string" || !birth) throw fault("unavailable", "The agent service did not identify this agent.");
    return birth;
  }

  async status(row) {
    const status = await this.manager.call("status", instance(row));
    if (typeof status?.version !== "bigint" || typeof status.next_pos !== "bigint") {
      throw fault("unavailable", "The agent service sent an unreadable status.");
    }
    row.status = status;
    row.model = status.model;
    return status;
  }

  // Bring one name up to date. A reused name gets a fresh row.
  async sync(name) {
    const birth = await this.inspect(name);
    const row = this.track(name, birth);
    try {
      await this.status(row);
      row.error = null;
      if (row.title == null) await this.titleOf(row);
    } catch (error) {
      row.error = error;
    }
    return row;
  }

  async titleOf(row) {
    if (row.messages.length) {
      row.title = row.messages.find(m => m.role === "user")?.text.split("\n")[0].slice(0, 80) ?? "";
      return;
    }
    const end = Number(row.status.next_pos);
    if (!end) { row.title = ""; return; }
    const page = await this.manager.call("transcript", {session: instance(row), from: 0n, limit: BigInt(Math.min(end, TITLE_SCAN))});
    const first = page.entries.map(([pos, entry]) => project(Number(pos), entry, new Map())).find(m => m?.role === "user");
    row.title = first ? first.text.split("\n")[0].slice(0, 80) : "";
  }

  async list() {
    let names;
    try {
      names = await this.manager.call("sessions", undefined);
      if (!Array.isArray(names)) throw fault("unavailable", "The agent service sent an unreadable list.");
    } catch (error) {
      this.listError = error;
      this.emit();
      throw error;
    }
    const valid = names.filter(validName);
    await Promise.all(valid.map(async name => {
      try { await this.sync(name); }
      catch (error) {
        (this.rows.get(name) ?? this.track(name, null)).error = error;
      }
    }));
    for (const [name, row] of this.rows) {
      if (!valid.includes(name)) { clearTimeout(row.timer); this.rows.delete(name); }
    }
    this.listed = true;
    this.listError = null;
    for (const row of this.rows.values()) if (row.status && some(row.status.active) != null) this.follow(row);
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
        const value = catalog(await this.manager.call("permissions", instance(row)));
        if (this.rows.get(row.name) !== row) return row.access;
        if (!sameCatalog(row.access, value)) row.access = value;
        row.accessError = null;
      } catch (error) {
        row.access = null;
        row.accessError = error;
        if (error?.code === "stale" && this.rows.get(row.name) === row) {
          try { await this.sync(row.name); } catch { /* the list reports it */ }
        }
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
    if (this.closed || this.rows.get(row.name) !== row || !reviewed || reviewed !== row.access || row.accessWriting) {
      throw fault("access_changed", "Review app access again.");
    }
    const choice = {app, birth, key, expected: reviewed.version, allow: Boolean(allow)};
    let value;
    try {
      row.accessWriting = this.manager.call("consent", {session: instance(row), choice});
      value = catalog(await row.accessWriting);
    } catch (error) {
      if (error?.code !== "stale" && !inDoubt(error)) throw error;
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

  // Any relay answers Conflict once the name has a new birth. Re-identify
  // the name so the replacement opens as a new agent with its own history.
  async read(row) {
    try {
      return await this.readOnce(row);
    } catch (error) {
      if (error?.code !== "stale" || this.rows.get(row.name) !== row) throw error;
      try { await this.sync(row.name); } catch { throw error; }
      if (this.rows.get(row.name) === row) throw error;
      this.emit();
      throw fault("stale", "This name now belongs to a different agent.");
    }
  }

  async readOnce(row) {
    if (!row.birth) row.birth = await this.inspect(row.name);
    const status = await this.status(row);
    const end = Number(status.next_pos);
    if (end < row.from) throw fault("stale", "This agent's history changed. Refresh the list.");
    const tools = new Map(row.tools), delta = [];
    let from = row.from;
    while (from < end) {
      const limit = Math.min(end - from, PAGE);
      const page = await this.manager.call("transcript", {session: instance(row), from: BigInt(from), limit: BigInt(limit)});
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
    // Commit only while the same birth still owns the name.
    if (await this.inspect(row.name) !== row.birth || this.rows.get(row.name) !== row) {
      throw fault("stale", "This agent changed while loading.");
    }
    row.from = from;
    row.tools = tools;
    row.messages.push(...delta);
    if (delta.some(m => m.step)) row.work = projectWork(row.messages);
    row.loaded = true;
    row.error = null;
    if (!row.title) row.title = row.messages.find(m => m.role === "user")?.text.split("\n")[0].slice(0, 80) ?? "";
    this.emit();
    if (some(status.active) != null) this.follow(row);
    return row;
  }

  follow(row) {
    clearTimeout(row.timer);
    if (this.closed || this.rows.get(row.name) !== row) return;
    row.timer = setTimeout(async () => {
      try {
        await this.load(row);
        if (some(row.status.active) == null) await this.refreshAccount();
      } catch (error) {
        if (this.closed || this.rows.get(row.name) !== row) return;
        row.error = error;
        this.emit();
      }
    }, FOLLOW_MS);
  }

  name(base) {
    const name = newName(base, this.random);
    if (!base || slug(base) !== base || !validName(name)) throw fault("invalid", "Use letters, numbers or dashes in the name.");
    return name;
  }

  // Creating costs nothing and needs no account, so it never waits on Accounts.
  // `base` is a slug; the name gets a generated suffix. An unconfirmed create
  // is retried exactly, whatever was typed since.
  async create({model, base = "agent", instructions = ""}) {
    let request = this.unconfirmed.find(u => u.kind === "create");
    if (!request) {
      if (!validModel(model)) throw fault("invalid", "Enter a model such as provider/model-name.");
      if (typeof instructions !== "string" || bytes(instructions) > INSTRUCTIONS_MAX) {
        throw fault("invalid", "Instructions must fit in 64 KiB of UTF-8 text.");
      }
      const system = instructions.trim() ? {tag: "Some", value: instructions} : {tag: "None"};
      request = {kind: "create", argument: {name: this.name(base), system, model}};
    }
    return this.retryCreate(request);
  }

  async retryCreate(request) {
    let opened;
    try {
      opened = await this.manager.call("create", request.argument);
      if (opened?.name !== request.argument.name || typeof opened.place !== "string" || !opened.place) {
        throw fault("unknown_outcome", "The agent service did not confirm this agent.");
      }
    } catch (error) {
      this.hold(request, error);
      throw error;
    }
    this.release(request);
    const row = this.track(opened.name, opened.place);
    row.title = "";
    row.model = request.argument.model;
    try { await this.load(row); } catch (error) { row.error = error; }
    this.emit();
    return row;
  }

  hold(request, error) {
    // A session can be registered before its first connection succeeds.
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

  retry(request) {
    return request.kind === "create" ? this.retryCreate(request) : this.retryFork(request);
  }

  // A send names the payer's reviewed offer and the chosen scope. Every field
  // is fixed here and reused unchanged by a retry.
  async send(row, {text, scope, context}) {
    const reason = this.blocked(row, text, scope);
    if (reason) throw fault("invalid", reason);
    const a = this.allowance();
    row.pendingSend = {
      shown: {text, context, scope},
      request: {
        session: instance(row),
        client_key: "m-" + hex(this.random(16)),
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
    let turn;
    try {
      turn = await this.manager.call("submit", pending.request);
    } catch (error) {
      if (row.pendingSend === pending) {
        if (inDoubt(error)) Object.assign(pending, {state: "doubt", error});
        else row.pendingSend = null;
      }
      this.emit();
      throw error;
    }
    if (row.pendingSend === pending) row.pendingSend = null;
    row.lastTurn = turn;
    this.emit();
    try { await this.load(row); } catch (error) { row.error = error; this.emit(); }
    return turn;
  }

  discard(row) {
    row.pendingSend = null;
    this.emit();
  }

  async stop(row) {
    const status = await this.status(row);
    const run = some(status.active);
    if (run != null) await this.manager.call("cancel", {session: instance(row), run});
    await this.load(row);
  }

  // An exact fork names the source birth and a retained version. The fork
  // gets its own Store, so it can't spend or edit until its own send.
  async fork(row, {base = "fork"} = {}) {
    if (!row.status || !validModel(row.status.model)) throw fault("stale", "Refresh this agent before forking.");
    const model = row.status.model;
    const name = this.name(base);
    const id = this.random(16);
    const request = {
      kind: "fork",
      argument: {
        from: row.name, name, expected_source: {text: row.birth},
        version: row.status.version, request_id: id, model,
      },
    };
    return this.retryFork(request);
  }

  async retryFork(request) {
    let branch;
    const {name, expected_source} = request.argument;
    try {
      branch = await this.manager.call("fork", request.argument);
      if (branch?.name !== name || typeof branch.place !== "string" || !branch.place
          || branch.place === expected_source.text || !(branch.cut instanceof Uint8Array) || !branch.cut.length) {
        throw fault("unknown_outcome", "The agent service did not confirm this fork.");
      }
    } catch (error) {
      this.hold(request, error);
      throw error;
    }
    this.release(request);
    const row = this.track(name, branch.place);
    row.model = request.argument.model;
    try { await this.load(row); } catch (error) { row.error = error; }
    this.emit();
    return row;
  }

  // Guarded by birth: a replacement under the same name is never removed.
  async remove(row) {
    if (!row.birth) throw fault("stale", "Refresh before removing this agent.");
    try {
      await this.manager.call("remove", instance(row));
    } catch (error) {
      if (error?.code === "stale") {
        try { await this.sync(row.name); } catch { /* the list refresh reports it */ }
        this.emit();
        throw fault("stale", "This name now belongs to a different agent. Nothing was removed.");
      }
      throw error;
    }
    clearTimeout(row.timer);
    if (this.rows.get(row.name) === row) this.rows.delete(row.name);
    this.emit();
  }
}
