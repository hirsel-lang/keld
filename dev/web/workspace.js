// The workspace model. Owns all state and every call to the client.
// Views read `ws.state` and call methods; the model emits region names to repaint.

import { decode, encode, bytesEqual, blankDoc, pathProblem, ByteMap } from "./lib/text.js";
import { sha256, treeDigest, applyWrites, sortEntries, sameRef, hasDigest } from "./lib/digest.js";
import { merge3, splitLines } from "./lib/diff.js";

const EFFECTFUL = new Set(["openChange", "write", "propose", "land", "startThread", "send", "forkThread", "removeThread"]);
const KNOWN = new Set(["forbidden", "invalid", "missing", "exists", "moved", "stale", "too_large", "unavailable", "unknown_outcome", "cancelled"]);
const CACHE_LIMIT = 96 * 1024 * 1024;

export function normError(e, method) {
  if (e && e.name === "AbortError") return { code: "cancelled", message: "Cancelled." };
  if (e && typeof e === "object" && KNOWN.has(e.code)) {
    return { code: e.code, message: String(e.message || e.code), current: e.current };
  }
  const message = e && e.message ? String(e.message) : String(e);
  return EFFECTFUL.has(method)
    ? { code: "unknown_outcome", message: `No reply was received (${message}). The request may or may not have taken effect.` }
    : { code: "unavailable", message };
}

function uuid() {
  return globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** The lines of a text conflict file under its current choices. */
export function resolvedLines(f) {
  const lines = [];
  f.regions.forEach((reg, i) => {
    if (reg.ok) { lines.push(...reg.ok); return; }
    const c = f.choices[i];
    const pick = c === "mine" ? reg.conflict.mine : c === "theirs" ? reg.conflict.theirs : c === "both" ? reg.conflict.mine.concat(reg.conflict.theirs) : reg.conflict.base;
    lines.push(...pick);
  });
  return lines;
}

export function isTextDoc(doc) {
  return doc && (doc.kind === "text" || doc.kind === "mixed");
}

function fileDocument(kind, bytes) {
  const doc = decode(bytes);
  if (kind === "symlink") return { ...doc, editable: false, reason: "Symlink target" };
  return doc;
}

export class Workspace {
  constructor(client, { storage } = {}) {
    this.client = client;
    this.storage = storage || null;
    this.abort = new AbortController();
    this.listeners = new Set();
    this.cache = new Map(); // file digest → Uint8Array (verified)
    this.cacheBytes = 0;
    this.state = {
      boot: { status: "pending" },
      session: null,
      connection: { state: "closed", detail: "Not connected yet" },
      lists: { status: "pending" },
      targets: new Map(),
      changes: new Map(),
      proposals: new Map(),
      conflicts: [],
      open: null,
      notice: null, // {tone, text}
      announce: "",
    };
  }

  // ── plumbing ───────────────────────────────────────────────────────────
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(...regions) { for (const fn of this.listeners) fn(new Set(regions)); }
  say(text) { this.state.announce = text; this.emit("announce"); }
  notify(tone, text) { this.state.notice = text ? { tone, text, at: Date.now() } : null; this.emit("status", "mast"); if (text) this.say(text); }

  call(method, ...args) {
    return this.request(method, args, { signal: this.abort.signal });
  }

  async request(method, args, options) {
    if (typeof this.client[method] !== "function") {
      throw { code: "unavailable", message: `The workspace client does not provide ${method}.` };
    }
    try {
      return await this.client[method](...args, options);
    } catch (e) {
      throw normError(e, method);
    }
  }

  can(op) { return Boolean(this.state.session && this.state.session.operations.has(op)); }
  get readerOnly() { return this.can("codebase.read") && this.state.session.operations.size === 1; }

  dispose() {
    this.state.open?.check.controller?.abort();
    this.abort.abort();
    if (this.unsubscribe) try { this.unsubscribe(); } catch { /* ignore */ }
    this.listeners.clear();
  }

  remember(key, value) {
    try { if (this.storage) this.storage.setItem(`hirsel-dev:${key}`, value); } catch { /* storage may be unavailable */ }
  }
  recall(key) {
    try { return this.storage ? this.storage.getItem(`hirsel-dev:${key}`) : null; } catch { return null; }
  }

  // ── boot and lists ─────────────────────────────────────────────────────
  async boot() {
    const s = this.state;
    s.boot = { status: "pending" };
    this.emit("all");
    try {
      const session = await this.call("session");
      s.session = { principal: session.principal, project: session.project, operations: new Set(session.operations || []) };
    } catch (e) {
      if (e.code === "cancelled") return;
      s.boot = { status: "error", error: e };
      this.emit("all");
      return;
    }
    s.boot = { status: "ready" };
    if (typeof this.client.subscribe === "function" && !this.unsubscribe) {
      this.unsubscribe = this.client.subscribe((ev) => this.handleEvent(ev));
    }
    this.emit("all");
    await this.refreshLists();
    const last = this.recall("change");
    if (!s.open && last && s.changes.has(last)) await this.openChange(last);
  }

  async refreshLists() {
    const s = this.state;
    if (!this.can("codebase.read")) {
      s.lists = { status: "error", error: { code: "forbidden", message: "This principal cannot read the Codebase." } };
      this.emit("nav", "mast");
      return;
    }
    s.lists = { ...s.lists, status: s.lists.status === "ready" ? "refreshing" : "pending" };
    this.emit("nav");
    try {
      const [targets, changes, proposals, conflicts] = await Promise.all([
        this.call("targets"), this.call("changes"), this.call("proposals"), this.call("conflicts"),
      ]);
      s.targets = new Map(targets.map((t) => [t.name, t]));
      s.changes = new Map(changes.map((c) => [c.name, c]));
      s.proposals = new Map(proposals.map((p) => [p.id, p]));
      s.conflicts = conflicts;
      s.lists = { status: "ready" };
      if (s.open) this.reconcileOpenChange();
    } catch (e) {
      if (e.code === "cancelled") return;
      s.lists = { status: "error", error: e };
    }
    this.emit("nav", "mast", "center", "status");
  }

  // ── events ─────────────────────────────────────────────────────────────
  handleEvent(ev) {
    const s = this.state;
    if (!ev || typeof ev !== "object") return;
    switch (ev.type) {
      case "connection": {
        const was = s.connection.state;
        s.connection = { state: ev.state, detail: ev.detail };
        this.emit("mast", "status");
        if (ev.state === "open" && was === "reconnecting" && s.boot.status === "ready") {
          this.refreshLists();
          if (s.open && s.open.lash.activeId) this.openThread(s.open.lash.activeId);
        }
        break;
      }
      case "target":
        s.targets.set(ev.target.name, ev.target);
        this.emit("nav", "mast", "center");
        break;
      case "change":
        s.changes.set(ev.change.name, ev.change);
        if (s.open && s.open.name === ev.change.name) this.reconcileOpenChange();
        this.emit("nav", "mast", "center");
        break;
      case "proposal":
        s.proposals.set(ev.proposal.id, ev.proposal);
        this.emit("mast", "center");
        break;
      case "conflict":
        s.conflicts = s.conflicts.filter((c) => c.id !== ev.conflict.id).concat([ev.conflict]);
        this.emit("center", "nav");
        break;
      case "threadError":
        if (s.open?.lash.activeId === ev.id && ev.birth && s.open.lash.convo?.thread?.birth === ev.birth) {
          s.open.lash.convo.status = "error";
          s.open.lash.convo.error = ev.error;
          this.emit("lash");
        }
        break;
      case "thread":
        if (s.open && ev.thread.change === s.open.name) {
          const l = s.open.lash;
          const list = (l.threads.list || []).filter((t) => t.id !== ev.thread.id);
          l.threads = { status: "ready", list: [ev.thread, ...list] };
          if (l.convo?.thread?.id === ev.thread.id) {
            if (l.convo.thread.birth !== ev.thread.birth) {
              l.convo = { status: "error", thread: ev.thread, messages: [],
                error: { code: "stale", message: "This session was replaced. Open it again before sending." } };
            } else l.convo.thread = ev.thread;
          }
          this.emit("lash");
        }
        break;
      case "message":
        const selected = s.open?.lash.convo?.thread;
        if (ev.birth && selected?.birth === ev.birth && selected.id === ev.message.thread) {
          this.upsertMessage(ev.message);
          this.emit("lash");
        }
        break;
      default:
        break;
    }
  }

  /** The change record moved under an open change: follow it or flag it. */
  reconcileOpenChange() {
    const o = this.state.open;
    const rec = this.state.changes.get(o.name);
    if (!rec) return;
    o.change = rec;
    if (sameRef(rec.tip, o.pinned) || rec.tip.generation < o.pinned.generation) {
      if (o.moved && sameRef(o.moved, o.pinned)) o.moved = null;
      return;
    }
    const busy = this.dirtyPaths().length > 0 || (o.write && o.write.status !== "failed") || o.recovery || o.onto;
    if (busy) {
      o.moved = rec.tip;
      this.emit("center", "mast", "status");
    } else {
      this.follow(rec.tip);
    }
  }

  async follow(tip) {
    const o = this.state.open;
    o.moved = null;
    o.pinned = tip;
    this.emit("lash");
    await this.loadTrees();
    if (o !== this.state.open || o.pinned !== tip || o.tree.status !== "ready") return;
    this.say(`Following the new tip ${tip.rev.slice(0, 8)}.`);
  }

  // ── changes ────────────────────────────────────────────────────────────
  async openChange(name) {
    const s = this.state;
    const rec = s.changes.get(name);
    if (!rec) return;
    if (s.open && s.open.name === name) return;
    s.open?.check.controller?.abort();
    s.open = {
      name,
      change: rec,
      pinned: rec.tip,
      onto: null,
      moved: null,
      tree: { status: "pending", entries: [] },       // entries buffers are relative to
      treeRef: rec.tip,
      baseTree: { status: "pending", entries: [] },   // entries at change.base (review)
      buffers: new Map(),
      active: null,
      view: "source",
      write: null,
      lastSave: null,
      recovery: null,
      action: null, // {kind:"propose"|"land", status, error}
      check: { status: "idle" },
      lookup: { status: "idle" },
      symbol: "",
      lash: { threads: { status: "pending" }, activeId: null, convo: null, composer: { text: "", selections: [] }, outbox: [] },
      cursor: null,
    };
    this.remember("change", name);
    this.emit("all");
    await Promise.all([this.loadTrees(), this.loadThreads()]);
  }

  closeChange() {
    const s = this.state;
    if (!s.open) return;
    s.open.check.controller?.abort();
    s.open = null;
    this.remember("change", "");
    this.emit("all");
  }

  async loadTrees() {
    const o = this.state.open;
    if (!o) return;
    const ref = o.onto || o.pinned;
    o.treeRef = ref;
    const pending = o.tree = { status: "pending", entries: [] };
    o.baseTree = { status: "pending", entries: [] };
    this.emit("nav", "center", "editor");
    const current = () => this.state.open === o && o.tree === pending;
    const load = async (rev) => sortEntries(await this.call("revision", rev));
    try {
      const [tipEntries, baseEntries] = await Promise.all([load(ref.rev), load(o.change.base.rev)]);
      if (!current()) return;
      o.tree = { status: "ready", entries: tipEntries };
      o.baseTree = { status: "ready", entries: baseEntries };
      // Drop clean buffers whose entry changed; keep dirty ones (they are re-based explicitly).
      const byPath = new Map(tipEntries.map((e) => [e.path, e]));
      for (const [path, b] of o.buffers) {
        if (this.isDirty(b)) continue;
        const e = byPath.get(path);
        if (!e || !b.entry || e.file !== b.entry.file || e.kind !== b.entry.kind) o.buffers.delete(path);
      }
      if (o.active && !byPath.has(o.active) && !o.buffers.has(o.active)) o.active = null;
      if (o.active && !o.buffers.has(o.active)) await this.openFile(o.active, { keepView: true });
    } catch (e) {
      if (e.code === "cancelled" || !current()) return;
      o.tree = { status: "error", entries: [], error: e };
      o.baseTree = { status: "error", entries: [], error: e };
    }
    this.emit("nav", "center", "mast", "status", "editor");
  }

  /** Why leaving the open change would lose work, or null when it is safe. */
  leaveRisk() {
    const o = this.state.open;
    if (!o) return null;
    const parts = [];
    const n = this.dirtyPaths().length;
    if (n) parts.push(`${n} unsaved file${n === 1 ? "" : "s"}`);
    if (o.onto) parts.push("a rebase that is not saved");
    if (o.recovery) parts.push("an unfinished recovery");
    if (o.write && o.write.status === "pending") parts.push("a save in flight");
    if (o.write && o.write.status === "unknown") parts.push("a save whose outcome is unknown");
    const draft = o.lash.composer;
    if (draft.text.trim() || draft.selections.length) parts.push("an unsent Lash draft");
    const unsent = o.lash.outbox.length;
    if (unsent) parts.push(`${unsent} unsent Lash message${unsent === 1 ? "" : "s"}`);
    if (o.lash.operation?.status === "pending") parts.push("a Lash session operation in flight");
    if (o.lash.operation?.status === "unknown") parts.push("an unconfirmed Lash session operation");
    return parts.length ? parts : null;
  }

  async createChange(name, target, { open = true } = {}) {
    const s = this.state;
    const requestId = uuid();
    try {
      await this.call("openChange", { name, target, requestId });
    } catch (e) {
      if (e.code === "unknown_outcome") {
        // Re-read: an opened change with this name settles it.
        await this.refreshLists();
        if (!s.changes.has(name)) throw { ...e, message: `${e.message} The change list does not show "${name}" yet; try again.` };
      } else throw e;
    }
    await this.refreshLists();
    if (open && s.changes.has(name)) await this.openChange(name);
  }

  // ── files and buffers ──────────────────────────────────────────────────
  async fileBytes(digest) {
    if (this.cache.has(digest)) {
      const v = this.cache.get(digest);
      this.cache.delete(digest);
      this.cache.set(digest, v); // LRU touch
      return v;
    }
    const bytes = await this.call("file", digest);
    if (!(bytes instanceof Uint8Array)) throw { code: "invalid", message: "The client returned file content that is not bytes." };
    if (hasDigest()) {
      const got = await sha256(bytes);
      if (got !== digest) throw { code: "invalid", message: `File content does not match its digest (expected ${digest.slice(0, 12)}, read ${got.slice(0, 12)}).` };
    }
    this.cache.set(digest, bytes);
    this.cacheBytes += bytes.length;
    while (this.cacheBytes > CACHE_LIMIT && this.cache.size > 1) {
      const [k, v] = this.cache.entries().next().value;
      this.cache.delete(k);
      this.cacheBytes -= v.length;
    }
    return bytes;
  }

  entryAt(path) {
    const o = this.state.open;
    return o ? o.tree.entries.find((e) => e.path === path) || null : null;
  }

  /** Every path in the editing tree plus buffers created locally. */
  paths() {
    const o = this.state.open;
    if (!o) return [];
    const set = new Set(o.tree.entries.map((e) => e.path));
    for (const [p, b] of o.buffers) if (!b.entry && !b.deleted) set.add(p);
    return [...set];
  }

  async openFile(path, { keepView = false } = {}) {
    const o = this.state.open;
    if (!o) return;
    o.active = path;
    if (!keepView && o.view !== "recovery") o.view = "source";
    if (o.buffers.has(path)) { this.emit("center", "nav", "editor", "status"); return; }
    const entry = this.entryAt(path);
    if (!entry) { this.emit("center", "nav"); return; }
    const buf = { path, entry, kind: entry.kind, status: "loading", original: null, doc: null, text: "", bytes: null, deleted: false };
    o.buffers.set(path, buf);
    this.emit("center", "nav", "editor");
    try {
      const bytes = await this.fileBytes(entry.file);
      if (o.buffers.get(path) !== buf) return;
      buf.original = bytes;
      buf.doc = fileDocument(entry.kind, bytes);
      buf.text = buf.doc.text || "";
      buf.status = "ready";
    } catch (e) {
      if (e.code === "cancelled") return;
      buf.status = "error";
      buf.error = e;
    }
    this.emit("center", "nav", "editor", "status");
  }

  retryFile(path) {
    const o = this.state.open;
    o.buffers.delete(path);
    return this.openFile(path);
  }

  encoded(buf) {
    if (buf.bytes) return buf.bytes;
    if (!buf._enc || buf._enc.text !== buf.text || buf._enc.doc !== buf.doc) {
      buf._enc = { text: buf.text, doc: buf.doc, bytes: encode(buf.doc, buf.text) };
    }
    return buf._enc.bytes;
  }

  isDirty(buf) {
    if (!buf || buf.status !== "ready") return false;
    if (buf.deleted) return Boolean(buf.entry);
    if (!buf.entry) return true;
    if (buf.kind !== buf.entry.kind) return true;
    if (buf.bytes) return !bytesEqual(buf.bytes, buf.original);
    if (!isTextDoc(buf.doc)) return false;
    if (buf.doc.kind === "mixed") return false;
    return !bytesEqual(this.encoded(buf), buf.original);
  }

  dirtyPaths() {
    const o = this.state.open;
    if (!o) return [];
    const out = [];
    for (const [p, b] of o.buffers) if (this.isDirty(b)) out.push(p);
    return out.sort();
  }

  edit(path, text) {
    const o = this.state.open;
    const buf = o && o.buffers.get(path);
    if (!this.canEdit() || !buf || buf.status !== "ready" || !buf.doc?.editable) return;
    const before = this.isDirty(buf);
    buf.text = text;
    if (before !== this.isDirty(buf)) this.emit("nav", "mast", "status", "center-head");
    else this.emit("status");
  }

  createFile(path) {
    if (!this.canChangeFiles()) return "Finish the current operation before creating a file.";
    const o = this.state.open;
    const problem = pathProblem(path, this.paths());
    if (problem) return problem;
    o.buffers.set(path, { path, entry: null, kind: "file", status: "ready", original: null, doc: blankDoc(), text: "", bytes: null, deleted: false });
    this.openFile(path);
    this.emit("nav", "mast", "status");
    return null;
  }

  deleteFile(path) {
    if (!this.canChangeFiles()) return;
    const o = this.state.open;
    const buf = o.buffers.get(path);
    if (buf && !buf.entry) {
      o.buffers.delete(path);
      if (o.active === path) o.active = null;
    } else if (buf) {
      buf.deleted = true;
    } else {
      const entry = this.entryAt(path);
      if (!entry) return;
      o.buffers.set(path, { path, entry, kind: entry.kind, status: "ready", original: null, doc: { kind: "binary", editable: false, reason: "Deleted" }, text: "", bytes: null, deleted: true, unloaded: true });
    }
    this.emit("nav", "mast", "status", "center", "editor");
  }

  restoreFile(path) {
    if (!this.canChangeFiles()) return;
    const o = this.state.open;
    const buf = o.buffers.get(path);
    if (!buf) return;
    if (buf.unloaded) { o.buffers.delete(path); this.openFile(path); return; }
    buf.deleted = false;
    this.emit("nav", "mast", "status", "center", "editor");
  }

  revertFile(path) {
    if (!this.canChangeFiles()) return;
    const o = this.state.open;
    const buf = o.buffers.get(path);
    if (!buf) return;
    if (!buf.entry) { this.deleteFile(path); return; }
    o.buffers.delete(path);
    this.openFile(path);
    this.emit("nav", "mast", "status");
  }

  normalize(path) {
    const buf = this.state.open.buffers.get(path);
    if (!this.canChangeFiles() || !buf || buf.kind === "symlink" || buf.doc?.kind !== "mixed") return;
    buf.bytes = null;
    buf.doc = { kind: "text", text: buf.doc.text, bom: buf.doc.bom, eol: "lf", editable: true };
    buf.text = buf.doc.text;
    this.emit("nav", "mast", "status", "center", "editor");
  }

  /** Drop every unsaved edit (and a pending rebase), then follow the change's current tip. */
  async discardEdits() {
    const o = this.state.open;
    if (!o || (o.write && o.write.status === "pending")) return;
    o.buffers = new Map();
    o.onto = null;
    o.write = null;
    const rec = this.state.changes.get(o.name);
    if (rec) o.change = rec;
    o.pinned = o.moved || (rec ? rec.tip : o.pinned);
    o.moved = null;
    await this.loadTrees();
    this.emit("all");
    this.say("Unsaved edits discarded.");
  }

  // ── save ───────────────────────────────────────────────────────────────
  canEdit() {
    const o = this.state.open;
    return Boolean(o && this.can("codebase.write") && o.tree.status === "ready" && !o.recovery
      && o.change.state !== "landed" && !(o.action?.kind === "land" && o.action.status === "pending"));
  }

  canSave() {
    const o = this.state.open;
    if (!this.canChangeFiles()) return false;
    return this.dirtyPaths().length > 0 || Boolean(o.onto);
  }

  canChangeFiles() {
    const w = this.state.open?.write;
    return this.canEdit() && w?.status !== "pending" && w?.status !== "unknown";
  }

  collectWrites() {
    const o = this.state.open;
    const writes = [];
    for (const path of this.dirtyPaths()) {
      const b = o.buffers.get(path);
      if (b.deleted) writes.push({ path, delete: true });
      else writes.push({ path, kind: b.kind, bytes: this.encoded(b) });
    }
    return writes;
  }

  async save() {
    if (!this.canSave()) return;
    const o = this.state.open;
    const writes = this.collectWrites();
    const request = { change: o.name, expected: o.pinned, onto: o.onto, writes, requestId: uuid() };
    const w = o.write = { status: "pending", request };
    const entries = o.tree.entries;
    this.emit("nav", "mast", "status", "center");
    try {
      if (!hasDigest()) throw new Error("Open the workbench on a secure origin to verify saves.");
      const digests = await Promise.all(writes.map(async file => file.delete ? file : {
        path: file.path, kind: file.kind, file: await sha256(file.bytes), size: file.bytes.length,
      }));
      w.applied = applyWrites(entries, digests);
      w.expectDigest = await treeDigest(w.applied);
    } catch (e) {
      if (this.state.open !== o || o.write !== w) return;
      w.status = "failed";
      w.error = { code: "unavailable", message: e.message || "Could not compute the edited tree." };
      this.emit("nav", "mast", "status", "center");
      return;
    }
    if (this.state.open === o && o.write === w) await this.sendWrite();
  }

  async sendWrite() {
    const o = this.state.open;
    const w = o.write;
    w.status = "pending";
    w.error = null;
    this.emit("nav", "mast", "status", "center");
    let result;
    try {
      result = await this.call("write", w.request);
    } catch (e) {
      if (this.state.open !== o) return;
      if (e.code === "cancelled") { w.status = "unknown"; w.error = { code: "unknown_outcome", message: "The write was interrupted before a reply arrived." }; }
      else if (e.code === "unknown_outcome") { w.status = "unknown"; w.error = e; }
      else { w.status = "failed"; w.error = e; if (e.code === "stale") this.refreshLists(); }
      this.emit("nav", "mast", "status", "center");
      this.say(w.status === "unknown" ? "Save outcome unknown." : `Save failed: ${e.message}`);
      return;
    }
    if (this.state.open !== o) return;
    if (result.outcome === "saved") await this.settleSaved(result.tip);
    else if (result.outcome === "competing") {
      o.write = null;
      this.say(`Another writer moved the draft. Your tree is retained as conflict ${result.conflict}.`);
      await this.startRecovery({ kind: "tip", theirs: result.tip, conflict: result.conflict });
    } else {
      w.status = "failed";
      w.error = { code: "invalid", message: `Unexpected write result: ${JSON.stringify(result).slice(0, 200)}` };
      this.emit("nav", "mast", "status", "center");
    }
  }

  async settleSaved(tip) {
    const o = this.state.open;
    const w = o.write;
    const generation = w.request.expected.generation + 1;
    if (tip.rev !== w.expectDigest || tip.generation !== generation) {
      w.status = "mismatch";
      w.got = tip;
      w.error = { code: "invalid", message: `The Codebase reported ${tip.rev.slice(0, 12)} g${tip.generation}. Your edits produce ${w.expectDigest.slice(0, 12)} g${generation}. Nothing is marked saved.` };
      this.emit("nav", "mast", "status", "center");
      this.say("Save could not be verified.");
      return;
    }
    // Rebase buffers onto the saved tree.
    for (const wr of w.request.writes) {
      const b = o.buffers.get(wr.path);
      if (!b) continue;
      if (wr.delete) { o.buffers.delete(wr.path); if (o.active === wr.path) o.active = null; continue; }
      b.entry = w.applied.find(e => e.path === wr.path);
      b.original = wr.bytes;
    }
    const wasOnto = o.onto;
    o.pinned = tip;
    o.onto = null;
    o.treeRef = tip;
    o.tree = { status: "ready", entries: w.applied };
    const rec = this.state.changes.get(o.name);
    if (rec && sameRef(rec.tip, w.request.expected)) {
      o.change = { ...rec, tip, base: wasOnto || rec.base, state: "open", proposal: null };
      this.state.changes.set(o.name, o.change);
    } else if (rec) o.change = rec;
    o.moved = rec && rec.tip.generation > tip.generation ? rec.tip : null;
    o.lastSave = { tip, at: new Date(), files: w.request.writes.length };
    o.write = null;
    if (wasOnto) await this.loadTrees();
    if (this.state.open !== o) return;
    this.emit("all");
    this.say(`Saved ${o.lastSave.files} file${o.lastSave.files === 1 ? "" : "s"} as ${tip.rev.slice(0, 8)}, digest verified.`);
  }

  /** After an unknown outcome: learn what happened, then finish or retry the same request. */
  async reconcileWrite() {
    const o = this.state.open;
    const w = o.write;
    if (!w || w.status !== "unknown") return;
    w.status = "pending";
    this.emit("nav", "mast", "status", "center");
    let rec;
    try {
      rec = await this.call("change", o.name);
      if (!rec || rec.name !== o.name || !rec.tip || rec.tip.generation < w.request.expected.generation) {
        throw new Error("The current change could not be confirmed.");
      }
    } catch (e) {
      if (this.state.open !== o || o.write !== w) return;
      w.status = "unknown";
      w.error = { code: "unknown_outcome", message: `Could not read the current change. ${e.message}` };
      this.emit("nav", "mast", "status", "center");
      return;
    }
    if (this.state.open !== o || o.write !== w) return;
    const seen = this.state.changes.get(o.name);
    if (seen && seen.tip.generation > rec.tip.generation) rec = seen;
    this.state.changes.set(o.name, rec);
    o.change = rec;
    if (rec.tip.rev === w.expectDigest && rec.tip.generation === w.request.expected.generation + 1
        && (!w.request.onto || sameRef(w.request.onto, rec.base))) {
      await this.settleSaved(rec.tip);
    } else if (sameRef(rec.tip, w.request.expected) && rec.state !== "landed") {
      await this.sendWrite();
    } else {
      o.write = null;
      await this.startRecovery({ kind: "tip", theirs: rec.tip });
    }
  }

  setAsideWrite() {
    const o = this.state.open;
    if (!o.write || o.write.status === "pending") return;
    o.write = null;
    this.emit("nav", "mast", "status", "center");
    this.say("Write set aside. Your edits are still unsaved.");
    this.refreshLists();
  }

  // ── recovery (three-way) ───────────────────────────────────────────────
  /**
   * kind "tip": rebase local edits onto a newer tip (competing write, or moved notice).
   * kind "target": rebase the saved change onto the target's current head.
   * kind "restore": bring a retained conflict tree back as edits on the pinned tip.
   */
  async startRecovery({ kind, theirs, conflict = null, conflictRec = null }) {
    const o = this.state.open;
    const target = this.state.targets.get(o.change.target);
    if (o.write?.status === "pending" || o.write?.status === "unknown" || o.recovery?.status === "applying") return;
    o.recovery = { kind, theirs, conflict, status: "loading", files: [], activeIndex: 0, target: target ? target.name : o.change.target };
    o.view = "recovery";
    this.emit("all");
    const rec = o.recovery;
    try {
      const revEntries = async (rev) => sortEntries(await this.call("revision", rev));
      let baseEntries, theirsEntries, mine;
      if (kind === "tip") {
        baseEntries = o.tree.entries;
        mine = new Map();
        for (const w of this.collectWrites()) mine.set(w.path, w.delete ? { deleted: true } : { kind: w.kind, bytes: w.bytes });
        theirsEntries = await revEntries(theirs.rev);
      } else {
        const from = kind === "target" ? o.change.base : conflictRec.onto || conflictRec.expected;
        const to = kind === "target" ? o.pinned.rev : conflictRec.tree;
        baseEntries = await revEntries(from.rev);
        const mineEntries = await revEntries(to);
        theirsEntries = kind === "target" ? await revEntries(theirs.rev) : o.tree.entries;
        mine = await this.treeChanges(baseEntries, mineEntries);
      }
      const baseMap = new Map(baseEntries.map((e) => [e.path, e]));
      const theirsMap = new Map(theirsEntries.map((e) => [e.path, e]));
      const files = [];
      for (const [path, m] of [...mine].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        files.push(await this.mergeFile(path, baseMap.get(path), theirsMap.get(path), m));
      }
      if (this.state.open !== o || o.recovery !== rec) return;
      rec.baseEntries = baseEntries;
      rec.theirsEntries = theirsEntries;
      rec.files = files;
      rec.status = "ready";
      const firstOpen = files.findIndex((f) => !this.fileResolved(f));
      rec.activeIndex = firstOpen < 0 ? 0 : firstOpen;
    } catch (e) {
      if (e.code === "cancelled" || o.recovery !== rec) return;
      rec.status = "error";
      rec.error = e;
    }
    this.emit("center", "mast", "status");
  }

  async treeChanges(fromEntries, toEntries) {
    const from = new Map(fromEntries.map((e) => [e.path, e]));
    const out = new Map();
    for (const e of toEntries) {
      const f = from.get(e.path);
      if (!f || f.file !== e.file || f.kind !== e.kind) out.set(e.path, { kind: e.kind, bytes: await this.fileBytes(e.file) });
    }
    for (const f of fromEntries) if (!toEntries.some((e) => e.path === f.path)) out.set(f.path, { deleted: true });
    return out;
  }

  async mergeFile(path, b, t, m) {
    const same = (x, y) => (!x && !y) || (x && y && x.file === y.file && x.kind === y.kind);
    if (same(b, t)) return { path, mode: "auto", why: "Only you changed this file", result: m, theirsEntry: t || null };
    if (m.deleted) {
      if (!t) return { path, mode: "auto", why: "Both sides deleted it", result: { deleted: true }, theirsEntry: null };
      return { path, mode: "file", why: "You deleted it; the other side changed it", mine: { deleted: true }, theirs: { kind: t.kind, bytes: await this.fileBytes(t.file) }, choice: null, theirsEntry: t };
    }
    if (!t) return { path, mode: "file", why: "You changed it; the other side deleted it", mine: m, theirs: { deleted: true }, choice: null, theirsEntry: null };
    const tb = await this.fileBytes(t.file);
    const link = [b?.kind, m.kind, t.kind].includes("symlink");
    if ((m.kind !== t.kind && (!b || link)) || (link && !bytesEqual(tb, m.bytes))) {
      return { path, mode: "file", why: "The file kinds or link targets differ", mine: m,
        theirs: { kind: t.kind, bytes: tb }, choice: null, theirsEntry: t };
    }
    const kind = b && m.kind !== b.kind ? m.kind : t.kind;
    if (bytesEqual(tb, m.bytes)) return { path, mode: "auto", why: "Both sides made the same change", result: { kind, bytes: m.bytes }, theirsEntry: t };
    const bb = b ? await this.fileBytes(b.file) : new Uint8Array(0);
    const db = decode(bb), dm = decode(m.bytes), dt = decode(tb);
    if (![db, dm, dt].every((d) => d.kind === "text" && d.editable)) {
      return { path, mode: "file", why: "Both sides changed a file that is not editable text", mine: m, theirs: { kind: t.kind, bytes: tb }, choice: null, theirsEntry: t };
    }
    const spelling = dm.bom !== db.bom || dm.eol !== db.eol ? dm : dt;
    const regions = merge3(splitLines(db.text), splitLines(dm.text), splitLines(dt.text));
    const conflicts = regions.filter((r) => r.conflict).length;
    if (!conflicts) {
      return { path, mode: "auto", why: "Changes on both sides merged line by line", result: { kind, text: regions.flatMap((r) => r.ok).join("\n"), spelling }, theirsEntry: t };
    }
    return { path, mode: "text", why: `${conflicts} overlapping change${conflicts === 1 ? "" : "s"}`, regions, choices: regions.map(() => null), kind, spelling, theirsEntry: t };
  }

  fileResolved(f) {
    if (f.mode === "auto") return true;
    if (f.mode === "file") return f.choice !== null;
    return f.regions.every((r, i) => !r.conflict || f.choices[i] !== null);
  }

  recoveryReady() {
    const r = this.state.open && this.state.open.recovery;
    return Boolean(r && r.status === "ready" && r.files.every((f) => this.fileResolved(f)));
  }

  choose(fileIndex, regionIndex, choice) {
    const f = this.state.open.recovery.files[fileIndex];
    if (f.mode === "file") f.choice = choice;
    else f.choices[regionIndex] = choice;
    this.emit("center", "mast");
  }

  focusRecoveryFile(i) {
    this.state.open.recovery.activeIndex = i;
    this.emit("center");
  }

  cancelRecovery() {
    const o = this.state.open;
    if (!o.recovery) return;
    o.recovery = null;
    o.view = "source";
    this.emit("all");
    this.say("Recovery closed. Nothing was changed.");
  }

  /** Install resolved results as buffers on top of the "theirs" tree. Nothing is written yet. */
  async applyRecovery() {
    const o = this.state.open;
    const r = o.recovery;
    if (!this.recoveryReady()) return;
    const results = r.files.map((f) => {
      if (f.mode === "auto") return [f, f.result];
      if (f.mode === "file") return [f, f.choice === "mine" ? f.mine : null];
      const text = resolvedLines(f).join("\n");
      return [f, { kind: f.kind, text, spelling: f.spelling }];
    });
    r.status = "applying";
    r.error = null;
    this.emit("center");
    const buffers = new Map(), base = o.change.base;
    let baseEntries;
    try {
      for (const [f, res] of results) {
        if (this.state.open !== o || o.recovery !== r) return;
        if (!res) continue;
        const entry = f.theirsEntry;
        const original = entry ? await this.fileBytes(entry.file) : null;
        const buf = { path: f.path, entry, kind: entry ? entry.kind : "file", status: "ready", original, doc: null, text: "", bytes: null, deleted: false };
        if (res.deleted) {
          if (!entry) continue;
          buf.deleted = true;
          buf.doc = original ? fileDocument(buf.kind, original) : blankDoc();
          buf.text = buf.doc.text || "";
        } else if (res.text !== undefined) {
          buf.kind = res.kind;
          buf.doc = { ...res.spelling, kind: "text", editable: true };
          buf.text = res.text;
        } else {
          buf.kind = res.kind;
          buf.doc = fileDocument(buf.kind, res.bytes);
          buf.text = buf.doc.text || "";
          if (!buf.doc.editable) buf.bytes = res.bytes;
        }
        buffers.set(f.path, buf);
      }
      baseEntries = sortEntries(await this.call("revision", base.rev));
    } catch (e) {
      if (this.state.open !== o || o.recovery !== r) return;
      r.status = "ready";
      r.error = e;
      this.emit("center");
      return;
    }
    if (this.state.open !== o || o.recovery !== r) return;
    if (r.kind === "tip") o.pinned = r.theirs;
    if (r.kind === "target") o.onto = r.theirs;
    o.buffers = buffers;
    o.tree = { status: "ready", entries: r.theirsEntries };
    o.treeRef = o.onto || o.pinned;
    o.baseTree = { status: "ready", entries: baseEntries };
    const rec = this.state.changes.get(o.name);
    if (rec) o.change = rec;
    o.recovery = null;
    o.moved = rec && rec.tip.generation > o.pinned.generation ? rec.tip : null;
    o.view = "source";
    o.active = this.dirtyPaths()[0] || null;
    this.emit("all");
    const n = this.dirtyPaths().length;
    this.say(`Merged result loaded as ${n} unsaved file${n === 1 ? "" : "s"}. Review, then save.`);
  }

  async restoreConflict(id) {
    const o = this.state.open;
    const c = this.state.conflicts.find((x) => x.id === id);
    if (!c || this.dirtyPaths().length || o.recovery) return;
    await this.startRecovery({ kind: "restore", theirs: o.pinned, conflict: id, conflictRec: c });
  }

  // ── propose and land ───────────────────────────────────────────────────
  proposal() {
    const o = this.state.open;
    if (!o || o.change.proposal === null || o.change.proposal === undefined) return null;
    return this.state.proposals.get(o.change.proposal) || null;
  }

  async propose(retry) {
    const o = this.state.open;
    if (!o || !this.can("codebase.propose") || o.action?.status === "pending") return;
    if (this.dirtyPaths().length || o.onto || o.write || o.recovery) return;
    const request = retry ?? { change: o.name, expected: { ...o.pinned }, requestId: uuid() };
    if (request.change !== o.name || !sameRef(request.expected, o.pinned)) {
      o.action = null;
      this.emit("center");
      this.notify("bad", "The saved tip changed. Review it before proposing again.");
      return;
    }
    o.action = { kind: "propose", status: "pending", request };
    this.emit("mast", "center", "status");
    try {
      await this.call("propose", request);
      o.action = null;
      await this.refreshLists();
      this.say("Proposed. The frozen tip is ready for landing.");
    } catch (e) {
      if (e.code === "cancelled") return;
      o.action = { ...o.action, status: e.code === "unknown_outcome" ? "unknown" : "failed", error: e };
      if (e.code === "unknown_outcome") {
        await this.refreshLists();
        const p = this.state.proposals.get(this.state.changes.get(o.name)?.proposal);
        if (p?.state === "pending" && sameRef(p.tip, request.expected)) {
          o.action = null;
          this.say("Proposal confirmed after reconnecting.");
        }
      }
    }
    this.emit("mast", "center", "status");
  }

  canLand() {
    const o = this.state.open;
    const p = this.proposal();
    const target = o && this.state.targets.get(o.change.target);
    return Boolean(this.can("codebase.land") && p && target && p.change === o.name && p.target === target.name
      && o.tree.status === "ready" && o.change.state === "proposed" && sameRef(o.change.tip, p.tip)
      && p.state === "pending" && sameRef(p.tip, o.pinned) && sameRef(p.base, target.head)
      && !this.dirtyPaths().length && !o.onto && !o.write && !o.recovery && o.action?.status !== "pending");
  }

  // Snapshot the operation when the dialog opens. Subscription updates can
  // replace both the proposal and the target before the owner confirms.
  reviewLanding() {
    if (!this.canLand()) return null;
    const p = this.proposal();
    const request = { target: p.target, expected: { ...p.base }, proposal: p.id, requestId: uuid() };
    return { change: p.change, tip: { ...p.tip }, request };
  }

  async land(review) {
    const o = this.state.open;
    if (!o || !review || o.action?.status === "pending") return;
    const { request } = review;
    const p = this.proposal();
    const target = this.state.targets.get(request.target);
    if (!this.canLand() || o.name !== review.change || p.id !== request.proposal || p.target !== request.target
        || !sameRef(target?.head, request.expected) || !sameRef(p.tip, review.tip)) {
      if (o.action?.review === review) o.action = null;
      this.emit("center");
      this.notify("bad", "The review changed. Review the current proposal and target before landing.");
      return;
    }
    o.action = { kind: "land", status: "pending", review };
    this.emit("nav", "mast", "center", "status");
    try {
      const head = await this.call("land", request);
      if (head.rev !== review.tip.rev || head.generation !== request.expected.generation + 1) {
        throw { code: "unknown_outcome", message: "The reply did not confirm the reviewed revision." };
      }
      const current = this.state.targets.get(target.name);
      if (sameRef(current?.head, request.expected)) this.state.targets.set(target.name, { ...current, head });
      o.action = null;
      await this.refreshLists();
      this.say(`Landed on ${target.name} at ${head.rev.slice(0, 8)}.`);
    } catch (e) {
      if (e.code === "cancelled") return;
      if (e.code === "moved" && e.current) this.state.targets.set(target.name, { ...target, head: e.current });
      o.action = { ...o.action, status: e.code === "unknown_outcome" ? "unknown" : "failed", error: e };
      await this.refreshLists();
      const landed = this.state.changes.get(o.name);
      if (e.code === "unknown_outcome" && landed?.state === "landed"
          && landed.proposal === request.proposal && sameRef(landed.tip, review.tip)) {
        o.action = null;
        this.say("Landing confirmed after reconnecting.");
      }
    }
    this.emit("mast", "center", "status", "nav");
  }

  async rebaseOntoTarget() {
    const o = this.state.open;
    const t = this.state.targets.get(o.change.target);
    if (!t || this.dirtyPaths().length || o.recovery) return;
    await this.startRecovery({ kind: "target", theirs: t.head });
  }

  // ── compiler ───────────────────────────────────────────────────────────
  stopCheck() {
    const o = this.state.open;
    if (o?.check.status !== "pending") return;
    o.check.controller.abort();
    o.check = { status: "stopped", rev: o.check.rev };
    this.emit("check", "status", "editor");
    this.say("Check stopped.");
  }

  async check() {
    const o = this.state.open;
    if (!o || o.check.status === "pending" || !this.can("compiler.check")) return;
    const rev = o.pinned.rev;
    const controller = new AbortController();
    const mine = (o.check = { status: "pending", rev, controller, excluded: this.dirtyPaths().length, startedAt: Date.now() });
    this.emit("check", "status");
    try {
      const report = await this.request("check", [rev], {
        signal: controller.signal,
        progress: value => {
          if (controller.signal.aborted || this.state.open !== o || o.check !== mine) return;
          mine.progress = value;
          this.emit("check");
        },
      });
      if (controller.signal.aborted || this.state.open !== o || o.check !== mine) return;
      if (report.rev !== rev) throw { code: "stale", message: "The check returned another revision." };
      o.check = { status: "ready", rev, report, excluded: mine.excluded, at: new Date() };
      const errs = report.diagnostics.filter((d) => d.severity === "error").length;
      this.say(`Check finished: ${errs} error${errs === 1 ? "" : "s"}, ${report.diagnostics.length} diagnostics.`);
    } catch (e) {
      if (controller.signal.aborted || this.state.open !== o || o.check !== mine) return;
      o.check = { status: "error", rev, error: e };
    }
    this.emit("check", "status", "editor");
  }

  async lookup(kind, selection) {
    const o = this.state.open;
    if (!o || !this.can("compiler.query")) return;
    const path = o.active, rev = o.pinned.rev;
    const buf = o.buffers.get(path);
    if (!path?.endsWith(".hirsel") || !this.canLocate(path, rev)) {
      o.lookup = { status: "error", error: { message: "Open a saved Hirsel file to look up a symbol." } };
      this.emit("check");
      return;
    }
    const { start, end } = selection?.path === path ? selection : { start: 0, end: 0 };
    const symbol = o.symbol.trim() || buf.text.slice(start, end).trim();
    const question = { kind, path, symbol, offset: new ByteMap(buf.doc, buf.text).byte(start), transitive: true };
    const mine = (o.lookup = { status: "pending", rev, question });
    this.emit("check");
    try {
      const report = await this.call("query", rev, question);
      if (o.lookup !== mine || this.state.open !== o) return;
      if (report.rev !== rev) throw { code: "stale", message: "The result names another revision." };
      o.lookup = { status: "ready", rev, question, report };
      this.say(kind + " returned " + report.sites.length + " sites.");
    } catch (e) {
      if (this.abort.signal.aborted || o.lookup !== mine || this.state.open !== o) return;
      o.lookup = { status: "error", rev, question, error: e };
    }
    this.emit("check");
  }

  canLocate(path, rev) {
    const o = this.state.open;
    if (!o || o.onto || o.tree.status !== "ready" || o.treeRef.rev !== rev) return false;
    const buf = o.buffers.get(path);
    return Boolean(buf && buf.status === "ready" && !buf.deleted && !this.isDirty(buf) && isTextDoc(buf.doc));
  }

  /** True when diagnostics at report.rev may be drawn on this buffer. */
  diagnosticsApply(path) {
    const o = this.state.open;
    return Boolean(o && o.check.status === "ready" && this.canLocate(path, o.check.rev));
  }

  async applyFix(fix) {
    const o = this.state.open;
    const paths = [...new Set(fix.edits.map((e) => e.path))];
    for (const p of paths) if (!o.buffers.has(p)) await this.openFile(p);
    if (!paths.every((p) => this.diagnosticsApply(p))) return false;
    for (const p of paths) {
      const buf = o.buffers.get(p);
      const map = new ByteMap(buf.doc, buf.text);
      const edits = fix.edits.filter((e) => e.path === p).sort((a, b) => b.start - a.start);
      let text = buf.text;
      for (const e of edits) text = text.slice(0, map.index(e.start)) + e.replacement.replace(/\r\n/g, "\n") + text.slice(map.index(e.end));
      buf.text = text;
    }
    this.emit("editor", "nav", "mast", "status", "center", "check");
    this.say(`Applied fix: ${fix.title}. Save to keep it.`);
    return true;
  }

  // ── Lash ───────────────────────────────────────────────────────────────
  async loadThreads() {
    const o = this.state.open;
    if (!o) return;
    if (!this.can("lash.read")) { o.lash.threads = { status: "ready", list: [] }; this.emit("lash"); return; }
    o.lash.threads = { status: "pending", list: o.lash.threads.list };
    this.emit("lash");
    try {
      const list = await this.call("threads", o.name);
      if (this.state.open !== o) return;
      o.lash.threads = { status: "ready", list: list.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)) };
      if (o.lash.activeId && !list.some(t => t.id === o.lash.activeId)) this.newThread();
      if (!o.lash.activeId && list.length) await this.openThread(o.lash.threads.list[0].id);
    } catch (e) {
      if (e.code === "cancelled" || this.state.open !== o) return;
      o.lash.threads = { status: "error", error: e, list: [] };
    }
    this.emit("lash");
  }

  async openThread(id) {
    const o = this.state.open;
    const l = o.lash;
    l.activeId = id;
    const loading = l.convo = { status: "pending", thread: (l.threads.list || []).find((t) => t.id === id) || null, messages: [] };
    this.emit("lash");
    try {
      const { thread, messages } = await this.call("thread", id);
      if (l.convo !== loading) return;
      l.convo = { status: "ready", thread, messages };
    } catch (e) {
      if (e.code === "cancelled" || l.convo !== loading) return;
      l.convo = { status: "error", error: e, thread: l.convo.thread, messages: [] };
    }
    this.emit("lash");
  }

  newThread() {
    const l = this.state.open.lash;
    l.activeId = null;
    l.convo = null;
    this.emit("lash");
  }

  sessionIntent(kind) {
    const o = this.state.open;
    const l = o?.lash, current = l?.convo?.thread;
    if (!current?.birth || current.id !== l.activeId || l.convo.status !== "ready"
        || current.state === "working" || l.operation || l.outbox.length || !this.can("lash." + kind)) return null;
    if (kind === "fork" && (o.change.state === "landed" || !current.version)) return null;
    return {
      kind, thread: current.id, birth: current.birth,
      ...(kind === "fork" ? {version: current.version, requestId: uuid()} : {}),
    };
  }

  async manageSession(intent) {
    const o = this.state.open;
    const l = o?.lash, current = l?.convo?.thread;
    if (!l || l.operation?.status === "pending") return;
    if (!current || l.convo.status !== "ready" || l.activeId !== intent.thread || current.birth !== intent.birth
        || current.state === "working" || l.outbox.length || !this.can("lash." + intent.kind)) {
      this.notify("bad", "The selected session changed. Review it again.");
      return;
    }
    const op = l.operation = { intent, status: "pending" };
    this.emit("lash");
    try {
      if (intent.kind === "fork") {
        const { thread, messages } = await this.call("forkThread", intent);
        l.activeId = thread.id;
        l.convo = { status: "ready", thread, messages };
        const others = (l.threads.list || []).filter(t => t.id !== thread.id);
        l.threads = { status: "ready", list: [thread, ...others] };
      } else {
        await this.call("removeThread", intent);
        const others = (l.threads.list || []).filter(t => t.id !== intent.thread);
        l.threads = { status: "ready", list: others };
        l.activeId = l.convo = null;
      }
      l.operation = null;
      if (this.state.open !== o) return;
      this.say(intent.kind === "fork" ? "Fork opened." : "Session removed.");
      this.emit("lash");
    } catch (e) {
      if (this.state.open !== o || l.operation !== op) return;
      op.status = e.code === "unknown_outcome" ? "unknown" : "failed";
      op.error = e;
      this.emit("lash");
    }
  }

  dismissSessionAction() {
    const l = this.state.open?.lash;
    if (!l?.operation || l.operation.status === "pending") return;
    l.operation = null;
    this.newThread();
    this.loadThreads();
  }

  upsertMessage(m) {
    const c = this.state.open.lash.convo;
    const i = c.messages.findIndex((x) => x.id === m.id);
    if (i >= 0) c.messages[i] = m;
    else c.messages.push(m);
  }

  setComposer(text) { this.state.open.lash.composer.text = text; }

  staleSelections() {
    const o = this.state.open;
    const c = o.lash.composer;
    return c.selections.length > 0 && !sameRef(c.tip, o.pinned);
  }

  canSend() {
    const o = this.state.open, l = o?.lash;
    if (!l || !this.can("lash.send") || l.operation || o.change.state === "landed" || this.staleSelections()) return false;
    if (!l.activeId) return l.threads.status === "ready" && !l.outbox.some(x => !x.thread && x.status === "sending");
    return l.convo?.status === "ready" && l.convo.thread?.id === l.activeId && Boolean(l.convo.thread.birth);
  }

  /** Attach a byte range of a clean file at the pinned tip. Returns an error string or null. */
  attachSelection(path, start, end) {
    const o = this.state.open;
    if (!this.canLocate(path, o.pinned.rev)) return "Save this file first. Lash only sees saved revisions.";
    if (this.staleSelections()) return "Remove ranges from the previous tip before attaching new ones.";
    if (start === end) return "Select some text first.";
    const sel = o.lash.composer.selections;
    if (!sel.length) o.lash.composer.tip = o.pinned;
    if (!sel.some((s) => s.path === path && s.start === start && s.end === end)) sel.push({ path, start, end });
    this.emit("lash");
    return null;
  }

  detachSelection(i) {
    this.state.open.lash.composer.selections.splice(i, 1);
    this.emit("lash");
  }

  async send(retryLocalId = null) {
    const o = this.state.open;
    const l = o.lash;
    if (!this.can("lash.send") || l.operation || o.change.state === "landed") return;
    let item;
    if (retryLocalId) {
      item = l.outbox.find((x) => x.localId === retryLocalId);
      if (!item || item.status !== "unknown") return;
    } else {
      if (!this.canSend()) return;
      const text = l.composer.text.trim();
      if (!text) return;
      item = {
        localId: uuid(), requestId: uuid(), text,
        thread: l.activeId, birth: l.convo?.thread?.birth,
        context: { change: o.name, tip: o.pinned, selections: l.composer.selections.slice(), sentAt: new Date().toISOString() },
      };
      l.outbox.push(item);
      l.composer = { text: "", selections: [] };
    }
    item.status = "sending";
    item.error = null;
    this.emit("lash");
    try {
      if (item.thread) {
        const msg = await this.call("send", { thread: item.thread, birth: item.birth, text: item.text, context: item.context, requestId: item.requestId });
        if (this.state.open === o && l.convo?.thread?.id === item.thread && l.convo.thread.birth === item.birth) {
          this.upsertMessage(msg);
        }
      } else {
        const { thread, messages } = await this.call("startThread", { change: o.name, text: item.text, context: item.context, requestId: item.requestId });
        if (!l.activeId) {
          l.activeId = thread.id;
          l.convo = { status: "ready", thread, messages };
        }
        const list = (l.threads.list || []).filter((t) => t.id !== thread.id);
        l.threads = { status: "ready", list: [thread, ...list] };
      }
      l.outbox = l.outbox.filter((x) => x !== item);
    } catch (e) {
      if (e.code === "cancelled") return;
      item.status = e.code === "unknown_outcome" ? "unknown" : "failed";
      item.error = e;
    }
    this.emit("lash");
  }

  discardOutbox(localId, restore) {
    const l = this.state.open.lash;
    const item = l.outbox.find((x) => x.localId === localId);
    if (!item || item.status === "sending") return;
    if (restore && (l.composer.text.trim() || l.composer.selections.length)) {
      this.notify("warn", "Clear the current draft before editing an earlier message.");
      return;
    }
    l.outbox = l.outbox.filter((x) => x.localId !== localId);
    if (restore) l.composer = { text: item.text, selections: item.context.selections, tip: item.context.tip };
    this.emit("lash");
  }

  async interrupt() {
    const l = this.state.open.lash;
    const t = l.convo?.thread;
    if (!t?.birth || l.convo.status !== "ready" || t.id !== l.activeId || !this.can("lash.send")) return;
    try {
      await this.call("interrupt", { thread: t.id, birth: t.birth });
      this.say("Stop requested.");
    } catch (e) {
      if (e.code !== "cancelled") this.notify("bad", `Could not stop the thread: ${e.message}`);
    }
  }
}
