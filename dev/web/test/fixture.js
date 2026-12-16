// Test-only in-memory client implementing dev/web/API.md. Never imported by the UI.
//
// It follows the Codebase semantics in dev/codebase/API.md: guarded writes on
// a change tip, retained Conflict rows on a guard mismatch, idempotent retries
// by requestId, propose/land guarded on the target head. Tree digests are
// computed here with node:crypto, independently of the UI's lib/digest.js.

import { createHash } from "node:crypto";

const enc = new TextEncoder();
const KIND = { file: "f", executable: "x", symlink: "l" };

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function cmpBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

export function sortTree(entries) {
  return entries.slice().sort((x, y) => cmpBytes(Buffer.from(x.path), Buffer.from(y.path)));
}

export function treeRev(entries) {
  const h = createHash("sha256");
  h.update("hirsel-os/codebase/tree/1\n");
  for (const e of sortTree(entries)) {
    h.update(Buffer.from(e.path));
    h.update(Buffer.from([0, KIND[e.kind].charCodeAt(0)]));
    h.update(Buffer.from(e.file, "hex"));
  }
  return h.digest("hex");
}

const err = (code, message, extra = {}) => Object.assign({ code, message }, extra);

/**
 * makeClient({ files: {path: string|Uint8Array}, operations?, principal? })
 * Returns { client, cb } where `cb` is the fixture's control surface.
 */
export function makeClient({ files = {}, operations, principal = "owner", kinds = {} } = {}) {
  const blobs = new Map();
  const revs = new Map();
  const put = (bytes) => { const d = sha(bytes); blobs.set(d, bytes); return d; };
  const storeTree = (entries) => { const rev = treeRev(entries); revs.set(rev, sortTree(entries)); return rev; };

  const initial = Object.entries(files).map(([path, c]) => {
    const bytes = typeof c === "string" ? enc.encode(c) : c;
    return { path, kind: kinds[path] || "file", file: put(bytes), size: bytes.length };
  });
  const mainRev = storeTree(initial);
  const targets = new Map([["main", { name: "main", head: { rev: mainRev, generation: 1 }, proposal: null }]]);
  const changes = new Map();
  const proposals = new Map();
  const conflicts = [];
  const seen = new Map(); // requestId → result
  const listeners = new Set();

  const cb = {
    calls: [],          // [method, args]
    writes: 0,          // writes that changed a tip
    faults: {},         // method → array of one-shot behaviours: Error | {code} | "apply-then-lose" | function
    report: null,       // CheckReport to return from check(), or a function (rev) → report
    tipOverride: null,  // when set, a saved write reports this rev instead of the real one
    blobs, revs, targets, changes, proposals, conflicts,
    emit(ev) { for (const fn of listeners) fn(ev); },
    entries(rev) { return revs.get(rev); },
    text(rev, path) { const e = revs.get(rev).find((x) => x.path === path); return e ? new TextDecoder().decode(blobs.get(e.file)) : null; },
    /** Another writer saves onto a change, as the Codebase would. */
    foreignWrite(change, writes, { event = true } = {}) {
      const c = changes.get(change);
      const tip = applyTo(c.tip.rev, writes);
      c.tip = { rev: tip, generation: c.tip.generation + 1 };
      if (event) cb.emit({ type: "change", change: { ...c } });
      return c.tip;
    },
    openChange(name, target = "main") {
      const t = targets.get(target);
      changes.set(name, { name, target, base: t.head, tip: t.head, state: "open", author: principal, proposal: null });
    },
    advanceTarget(target, writes) {
      const t = targets.get(target);
      t.head = { rev: applyTo(t.head.rev, writes), generation: t.head.generation + 1 };
      cb.emit({ type: "target", target: { ...t } });
      return t.head;
    },
  };

  function applyTo(rev, writes) {
    const map = new Map(revs.get(rev).map((e) => [e.path, e]));
    for (const w of writes) {
      if (w.delete) { if (!map.has(w.path)) throw err("invalid", `Delete of missing path ${w.path}`); map.delete(w.path); }
      else { const bytes = typeof w.bytes === "string" ? enc.encode(w.bytes) : w.bytes; map.set(w.path, { path: w.path, kind: w.kind || "file", file: put(bytes), size: bytes.length }); }
    }
    return storeTree([...map.values()]);
  }

  async function gate(method, args) {
    cb.calls.push([method, args]);
    await Promise.resolve();
    const q = cb.faults[method];
    if (q && q.length) {
      const f = q.shift();
      if (typeof f === "function") return f(args);
      if (f !== "apply-then-lose") throw f;
      return "apply-then-lose";
    }
    return null;
  }

  const clone = (x) => (x ? structuredClone(x) : x);
  const ops = operations || ["codebase.read", "codebase.open_change", "codebase.write", "codebase.propose", "codebase.land", "compiler.check", "lash.read", "lash.send"];

  const threads = new Map();
  const messages = new Map();
  let seq = 0;

  const client = {
    async session() { await gate("session"); return { principal, project: "hirsel-os", operations: ops.slice() }; },
    async targets() { await gate("targets"); return [...targets.values()].map(clone); },
    async changes() { await gate("changes"); return [...changes.values()].map(clone); },
    async change(name) { await gate("change", name); return clone(changes.get(name)); },
    async proposals() { await gate("proposals"); return [...proposals.values()].map(clone); },
    async conflicts() { await gate("conflicts"); return conflicts.map(clone); },
    async revision(rev) {
      await gate("revision", rev);
      if (!revs.has(rev)) throw err("missing", `No revision ${rev.slice(0, 12)}`);
      return revs.get(rev).map(clone);
    },
    async file(d) {
      await gate("file", d);
      if (!blobs.has(d)) throw err("missing", `No file ${d.slice(0, 12)}`);
      return blobs.get(d).slice();
    },
    async openChange({ name, target, requestId }) {
      await gate("openChange", { name, target, requestId });
      if (changes.has(name)) throw err("exists", `A change named ${name} exists.`);
      cb.openChange(name, target);
      cb.emit({ type: "change", change: clone(changes.get(name)) });
      return clone(changes.get(name).tip);
    },
    async write(req) {
      const f = await gate("write", req);
      if (seen.has(req.requestId)) return clone(seen.get(req.requestId));
      const c = changes.get(req.change);
      if (!c) throw err("missing", `No change ${req.change}`);
      if (c.state === "landed") throw err("stale", "The change already landed.");
      const onRev = req.onto ? req.onto.rev : req.expected.rev;
      const rev = applyTo(onRev, req.writes);
      let result;
      if (c.tip.rev !== req.expected.rev || c.tip.generation !== req.expected.generation) {
        const id = conflicts.length + 1;
        conflicts.push({ id, change: c.name, writer: principal, expected: req.expected, current: c.tip, onto: req.onto, head: targets.get(c.target).head, tree: rev });
        result = { outcome: "competing", conflict: id, tip: clone(c.tip) };
      } else {
        c.tip = { rev, generation: c.tip.generation + 1 };
        if (req.onto) c.base = req.onto;
        c.state = "open";
        cb.writes++;
        result = { outcome: "saved", tip: clone(c.tip) };
        if (cb.tipOverride) result = { outcome: "saved", tip: { rev: cb.tipOverride, generation: c.tip.generation } };
        cb.emit({ type: "change", change: clone(c) });
      }
      seen.set(req.requestId, result);
      if (f === "apply-then-lose") throw new TypeError("network connection lost");
      return clone(result);
    },
    async propose({ change, expected, requestId }) {
      const f = await gate("propose", { change, expected, requestId });
      if (seen.has(requestId)) return seen.get(requestId);
      const c = changes.get(change);
      if (c.tip.rev !== expected.rev || c.tip.generation !== expected.generation) throw err("moved", "The change moved.", { current: clone(c.tip) });
      const id = proposals.size + 1;
      proposals.set(id, { id, change, target: c.target, base: c.base, tip: c.tip, proposer: principal, state: "pending" });
      c.state = "proposed"; c.proposal = id;
      targets.get(c.target).proposal = id;
      seen.set(requestId, id);
      cb.emit({ type: "proposal", proposal: clone(proposals.get(id)) });
      cb.emit({ type: "change", change: clone(c) });
      if (f === "apply-then-lose") throw new TypeError("network connection lost");
      return id;
    },
    async land({ target, expected, proposal, requestId }) {
      await gate("land", { target, expected, proposal, requestId });
      if (seen.has(requestId)) return seen.get(requestId);
      const t = targets.get(target);
      if (t.head.rev !== expected.rev || t.head.generation !== expected.generation) throw err("moved", "The target moved.", { current: clone(t.head) });
      const p = proposals.get(proposal);
      if (p.base.rev !== t.head.rev) throw err("invalid", "The proposal base is not the target head.");
      t.head = { rev: p.tip.rev, generation: t.head.generation + 1 };
      p.state = "landed";
      const c = changes.get(p.change);
      c.state = "landed";
      seen.set(requestId, clone(t.head));
      cb.emit({ type: "target", target: clone(t) });
      cb.emit({ type: "change", change: clone(c) });
      return clone(t.head);
    },
    async check(rev) {
      await gate("check", rev);
      const r = typeof cb.report === "function" ? cb.report(rev) : cb.report;
      if (!r) throw err("unavailable", "No report configured.");
      return clone({ ...r, rev });
    },
    async threads(change) { await gate("threads", change); return [...threads.values()].filter((t) => t.change === change).map(clone); },
    async thread(id) {
      await gate("thread", id);
      if (!threads.has(id)) throw err("missing", "No thread.");
      return { thread: clone(threads.get(id)), messages: messages.get(id).map(clone) };
    },
    async startThread({ change, text, context, requestId }) {
      await gate("startThread", { change, text, context, requestId });
      if (seen.has(requestId)) return clone(seen.get(requestId));
      const id = `t${++seq}`;
      const thread = { id, birth: "birth-" + id, change, title: text.slice(0, 40), state: "working", updatedAt: new Date().toISOString() };
      const msg = { id: `m${++seq}`, thread: id, role: "user", state: "done", text, at: new Date().toISOString() };
      threads.set(id, thread);
      messages.set(id, [msg]);
      const out = { thread, messages: [msg] };
      seen.set(requestId, out);
      return clone(out);
    },
    async send({ thread, birth, text, context, requestId }) {
      const f = await gate("send", { thread, birth, text, context, requestId });
      if (threads.get(thread)?.birth !== birth) throw err("stale", "That session was replaced.");
      if (seen.has(requestId)) return clone(seen.get(requestId));
      const msg = { id: `m${++seq}`, thread, role: "user", state: "done", text, at: new Date().toISOString() };
      messages.get(thread).push(msg);
      seen.set(requestId, msg);
      if (f === "apply-then-lose") throw new TypeError("network connection lost");
      return clone(msg);
    },
    async interrupt({ thread, birth }) { await gate("interrupt", { thread, birth }); const t = threads.get(thread); if (t?.birth === birth) t.state = "idle"; },
    subscribe(fn) {
      listeners.add(fn);
      fn({ type: "connection", state: "open" });
      return () => listeners.delete(fn);
    },
  };
  return { client, cb };
}
