import {Codebase} from "./codebase.js";
import {inspectLock} from "./locks.js";
import {checkRevision, compilerAttachment, queryRevision} from "./analysis.js";
import {checkAbort, count, digest, encoder, endpoint, guard, option, optional, principal, problem, word} from "./wire.js";
import {sha256} from "../web/lib/digest.js";

const PREFIX = "Hirsel Dev saved context ";
const LIMIT = 64;
const system = [
  "Help the user develop this Codebase. The first line of each message names a saved change,",
  "its exact tip (REV:GEN), and optional UTF-8 byte ranges at that revision.",
  "Read files at that revision. To make edits open your own change on the target,",
  "check its base, use guarded writes and propose your work. The owner decides whether to land.",
].join(" ");

async function scope(url, change) {
  const digest = await sha256(encoder.encode(JSON.stringify([url, change])));
  return "dev_" + digest.slice(0, 24) + "_";
}

function body({context, text, requestId}) {
  const {tip, change, sentAt, selections} = context;
  guard(tip);
  const saved = {change, tip: tip.rev + ":" + tip.generation, selections, sentAt, requestId};
  return PREFIX + JSON.stringify(saved) + "\n" + text;
}

function prompt(text) {
  const end = text.indexOf("\n");
  if (text.startsWith(PREFIX) && end > 0) {
    try {
      const row = JSON.parse(text.slice(PREFIX.length, end));
      if (typeof row.requestId === "string" && typeof row.change === "string") {
        return {text: text.slice(end + 1), id: row.requestId, at: row.sentAt || ""};
      }
    } catch { /* Handwritten prompts remain visible. */ }
  }
  return {text, at: ""};
}

function instance(name, birth) {
  if (!birth) throw problem("stale", "Open the session before acting on it.");
  return {name, expected: {text: birth}};
}

function describe(id, change, status) {
  const phase = optional(status.last)?.[1];
  const finish = phase?.tag === "Finished" ? phase.value.tag : null;
  const state = optional(status.active) != null ? "working"
    : finish === "Stopped" || finish === "OutOfRounds" ? "failed" : "idle";
  return {id, change, title: "Session " + id.slice(-8), state, updatedAt: ""};
}

function projectEntry(id, position, entry, tools) {
  const msg = {id: id + "/" + position, thread: id, at: "", state: "done"};
  switch (entry.tag) {
    case "User": {
      const item = prompt(entry.value);
      return {...msg, id: item.id ? id + "/user/" + item.id : msg.id, role: "user", text: item.text, at: item.at};
    }
    case "Assistant":
      for (const call of entry.value.calls) tools.set(call.id, call.name);
      return entry.value.text ? {...msg, role: "agent", text: entry.value.text} : null;
    case "Inform":
      return {...msg, role: "agent", text: entry.value};
    case "ToolResult": {
      const [call, outcome, shown] = entry.values;
      const failed = shown.error || outcome.tag !== "Returned";
      return {...msg, role: "tool", text: "", tool: {
        name: tools.get(call) ?? call, summary: shown.text, outcome: failed ? "error" : "ok",
      }};
    }
    case "Note": case "System": return null;
    default: throw problem("unavailable", "Unrecognized Lash transcript entry.");
  }
}

export class Dev extends Codebase {
  constructor(wire, user, project, manager, address, access, compiler, service) {
    super(wire, user, project);
    this.manager = manager;
    this.compiler = compiler;
    this.service = service;
    this.address = endpoint(address);
    this.access = access;
    this.sessions = new Map();
    this.lifetime = new AbortController();
  }

  inspectLock(bytes, options) {
    return inspectLock(this.compiler, bytes, options);
  }

  async session() {
    const session = await super.session();
    if (this.manager) session.operations.push("lash.read", "lash.send", "lash.fork", "lash.remove");
    if (this.compiler) session.operations.push("compiler.check", "compiler.query");
    return session;
  }

  check(rev, options) {
    return checkRevision(this, this.compiler, rev, options);
  }

  query(rev, question, options) {
    return queryRevision(this, this.compiler, rev, question, options);
  }

  async close() {
    this.lifetime.abort();
    for (const row of this.sessions.values()) clearTimeout(row.timer);
    this.sessions.clear();
    this.access = this.service = undefined;
    await Promise.all([this.manager?.close(), this.compiler?.close(), super.close()]);
  }

  row(id, change, birth) {
    const prior = this.sessions.get(id);
    if (prior && prior.change !== change) throw problem("invalid", "Session belongs to another change.");
    if (prior) {
      if (birth && prior.birth && prior.birth !== birth) throw problem("stale", "That session was replaced.");
      prior.birth ??= birth;
      return prior;
    }
    const value = {id, change, birth, from: 0, messages: [], tools: new Map()};
    this.sessions.set(id, value);
    return value;
  }

  async inspectBirth(id, options) {
    const found = await this.manager.call("inspect", id, options);
    if (!found?.place?.text) throw problem("invalid", "The manager did not report a session identity.");
    return found.place.text;
  }

  forget(row) {
    clearTimeout(row.timer);
    if (this.sessions.get(row.id) === row) this.sessions.delete(row.id);
  }

  async threads(change, options) {
    const prefix = await scope(this.address, change);
    const names = await this.manager.call("sessions", undefined, options);
    const list = [];
    for (const id of names) {
      if (!id.startsWith(prefix)) continue;
      const birth = await this.inspectBirth(id, options);
      const prior = this.sessions.get(id);
      if (prior?.birth && prior.birth !== birth) this.forget(prior);
      const row = this.row(id, change, birth);
      const status = await this.manager.call("status", instance(id, birth), options);
      const info = {...describe(id, change, status), birth};
      if (row.from === count(status.next_pos) && row.info) {
        info.title = row.info.title;
        info.updatedAt = row.info.updatedAt;
      }
      list.push(info);
    }
    return list;
  }

  async refresh(row, options) {
    const {id, change} = row;
    const birth = row.birth ?? await this.inspectBirth(id, options);
    const status = await this.manager.call("status", instance(id, birth), options);
    const end = count(status.next_pos);
    const info = describe(id, change, status);
    if (end < row.from) throw problem("stale", "The session changed. Reopen this workspace.");
    // Page.next_pos is the end of the entire log. The page itself spans
    // exactly the requested window even when some positions are absent.
    let from = row.from;
    const tools = new Map(row.tools), delta = [];
    while (from < end) {
      const limit = Math.min(end - from, LIMIT);
      const page = await this.manager.call("transcript", {session: instance(id, birth), from: word(from), limit: word(limit)}, options);
      if (count(page.next_pos) < end) throw problem("stale", "The transcript moved backwards.");
      let previous = from - 1;
      for (const [pos, entry] of page.entries) {
        const index = count(pos);
        if (index <= previous || index >= from + limit) throw problem("invalid", "Invalid transcript position.");
        previous = index;
        const message = projectEntry(id, index, entry, tools);
        if (message) delta.push(message);
      }
      from += limit;
    }
    // A name can be reused. Commit a page to the visible transcript only
    // while the same birth still owns it, including after a delayed reply.
    const current = await this.inspectBirth(id, options);
    if (current !== birth || this.sessions.get(id) !== row) {
      throw problem("stale", "The session changed. Reload the thread list.");
    }
    if (typeof status.version !== "bigint" || status.version < 0n) {
      throw problem("invalid", "Missing session version.");
    }
    info.birth = row.birth = birth;
    info.version = status.version.toString();
    row.from = from;
    row.tools = tools;
    row.messages.push(...delta);
    for (const message of delta) this.emit({type: "message", birth, message});
    const first = row.messages.find(m => m.role === "user");
    if (first) info.title = first.text.split("\n")[0].slice(0, 64);
    info.updatedAt = row.messages.findLast(m => m.at)?.at ?? "";
    row.info = info;
    this.emit({type: "thread", thread: info});
    if (info.state === "working") this.follow(row);
    return {thread: info, messages: row.messages.slice()};
  }

  follow(row) {
    clearTimeout(row.timer);
    if (this.lifetime.signal.aborted || this.sessions.get(row.id) !== row) return;
    row.timer = setTimeout(async () => {
      try { await this.thread(row.id, {signal: this.lifetime.signal}); }
      catch (error) {
        if (this.lifetime.signal.aborted || this.sessions.get(row.id) !== row) return;
        this.emit({type: "threadError", id: row.id, birth: row.birth, error});
      }
    }, 750);
  }

  async thread(id, options) {
    checkAbort(options);
    const row = this.sessions.get(id);
    if (!row) throw problem("missing", "This session is unavailable.");
    if (!row.reading) row.reading = this.refresh(row, options).finally(() => { row.reading = undefined; });
    return row.reading;
  }

  async startThread(input, options) {
    if (input.change !== input.context.change) throw problem("invalid", "The saved context is for another change.");
    const hash = await sha256(encoder.encode(input.requestId));
    const name = await scope(this.address, input.change) + hash.slice(0, 32);
    const opened = await this.manager.call("create", {name, system: option(system)}, options);
    if (opened.name !== name || !opened.place) throw problem("unknown_outcome", "Manager returned a different session.");
    this.row(name, input.change, opened.place);
    await this.send({...input, thread: name, birth: opened.place}, options);
    try { return await this.thread(name, options); }
    catch {
      throw problem("unknown_outcome", "The turn was accepted. Retry the same message to reload it.");
    }
  }

  reviewedThread(input) {
    const row = this.sessions.get(input.thread);
    if (!row || !input.birth || row.birth !== input.birth) {
      throw problem("stale", "The reviewed session is no longer open.");
    }
    return row;
  }

  async forkThread(input, options) {
    const row = this.reviewedThread(input);
    if (!input.requestId || !/^(0|[1-9][0-9]*)$/.test(input.version) || BigInt(input.version) > 0xffffffffffffffffn) {
      throw problem("invalid", "Choose a retained session version and request identity.");
    }
    const hash = await sha256(encoder.encode("hirsel-dev/fork/1\n" + input.requestId));
    const name = await scope(this.address, row.change) + hash.slice(0, 32);
    const branch = await this.manager.call("fork", {
      from: row.id, name, expected_source: {text: input.birth}, version: BigInt(input.version),
      request_id: digest(hash).slice(0, 16),
    }, options);
    if (branch.name !== name || !branch.place || branch.place === input.birth ||
        !(branch.cut instanceof Uint8Array) || branch.cut.length !== 101) {
      throw problem("unknown_outcome", "The manager did not confirm the requested fork.");
    }
    // The branch receives fresh access only on its next explicit send.
    this.row(name, row.change, branch.place);
    try { return await this.thread(name, options); }
    catch {
      throw problem("unknown_outcome", "The fork was accepted. Retry this fork to load it.");
    }
  }

  async removeThread(input, options) {
    const row = this.reviewedThread(input);
    await this.manager.call("remove", instance(row.id, input.birth), options);
    this.forget(row);
  }

  async send(input, options) {
    const {thread: id, requestId, context} = input;
    const row = this.sessions.get(id);
    if (!row || row.change !== context.change) throw problem("invalid", "Choose a session for this change.");
    this.reviewedThread(input);
    const session = instance(id, input.birth);
    if (!principal(this.access, "codebase").startsWith("agent:")) {
      throw problem("forbidden", "The session needs a separate Codebase agent credential.");
    }
    const text = body(input);
    const compiler = this.service && await compilerAttachment(this, this.service, context.tip.rev, options);
    const access = {url: this.address, token: encoder.encode(this.access), compiler: option(compiler)};
    await this.manager.call("attach", {session, access}, options);
    const receipt = await this.manager.call("submit", {session, client_key: requestId, text}, options);
    count(receipt.run);
    this.follow(row);
    return projectEntry(id, count(receipt.user_pos), {tag: "User", value: text}, row.tools);
  }

  async interrupt(input, options) {
    const row = this.reviewedThread(input);
    const session = instance(row.id, input.birth);
    const status = await this.manager.call("status", session, options);
    const run = optional(status.active);
    if (run != null) await this.manager.call("cancel", {session, run}, options);
    this.follow(row);
  }
}
