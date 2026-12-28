// In-memory Codebase for project views. Compute tree digests independently of web/lib/digest.js.
import { createHash } from "node:crypto";

const enc = new TextEncoder();
const KIND = { file: "f", executable: "x", symlink: "l" };

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function cmpBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

function sortTree(entries) {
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
  const seen = new Map(); // requestId → result
  const listeners = new Set();

  const cb = {
    calls: [],          // [method, args]
    faults: {},         // method → array of one-shot behaviours: Error | {code} | "apply-then-lose" | function
    blobs, targets, changes, proposals,
    emit(ev) { for (const fn of listeners) fn(ev); },
    entries(rev) { return revs.get(rev); },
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
  const ops = operations || ["codebase.read", "codebase.land"];

  const client = {
    async session() { await gate("session"); return { principal, project: "Keld", operations: ops.slice() }; },
    async targets() { await gate("targets"); return [...targets.values()].map(clone); },
    async changes() { await gate("changes"); return [...changes.values()].map(clone); },
    async proposals() { await gate("proposals"); return [...proposals.values()].map(clone); },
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
    async land({ target, expected, proposal, requestId }) {
      const fault = await gate("land", { target, expected, proposal, requestId });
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
      cb.emit({ type: "proposal", proposal: clone(p) });
      cb.emit({ type: "change", change: clone(c) });
      if (fault === "apply-then-lose") throw new TypeError("network connection lost");
      return clone(t.head);
    },
    subscribe(fn) {
      listeners.add(fn);
      fn({ type: "connection", state: "open" });
      return () => listeners.delete(fn);
    },
  };
  return { client, cb };
}
