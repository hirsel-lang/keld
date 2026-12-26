import {
  checkAbort, count, decoder, digest, guard, hex, option, optional, problem, ref, word,
} from "./wire.js";
import {sha256, treeDigest} from "../../web/lib/digest.js";

const PART = 16384;
const BATCH = 8;
const FILE_LIMIT = 16777216;
const kinds = {Regular: "file", Executable: "executable", Symlink: "symlink"};
const writeKinds = new Map(Object.entries(kinds).map(([tag, kind]) => [kind, tag]));
const changes = {Open: "open", Proposed: "proposed", Merged: "landed"};
const proposals = {Pending: "pending", Superseded: "superseded", Accepted: "landed"};

function variant(table, value) {
  if (!Object.hasOwn(table, value.tag)) throw problem("unavailable", "Unexpected value from Codebase.");
  return table[value.tag];
}

function change(name, row) {
  return {
    name, target: row.target, base: ref(row.base), tip: ref(row.tip),
    author: decoder.decode(row.author), state: variant(changes, row.state),
    proposal: row.state.tag === "Open" ? null : count(row.state.value),
  };
}

function proposal(id, row) {
  return {
    id: count(id), change: row.change, target: row.target, base: ref(row.base), tip: ref(row.tip),
    proposer: decoder.decode(row.proposer), state: variant(proposals, row.state),
  };
}

function conflict(id, row) {
  return {
    id: count(id), change: row.change, writer: decoder.decode(row.writer), expected: ref(row.expected),
    current: ref(row.current), onto: optional(row.onto, ref), head: ref(row.head), tree: hex(row.tree),
  };
}

const tables = {
  heads: ["target", (name, value) => ({name, head: ref(value), proposal: null})],
  changes: ["change", change],
  proposals: ["proposal", proposal],
  conflicts: ["conflict", conflict],
};

const asEntry = entry => ({
  path: entry.path, kind: variant(kinds, entry.kind), file: hex(entry.file), size: count(entry.size),
});

export class Codebase {
  constructor(wire, principal, project) {
    this.wire = wire;
    this.principal = principal;
    this.project = project;
    this.tables = new Map();
    this.listeners = new Set();
    this.connected = wire.state();
    this.stop = [];
  }

  async open() {
    let timer;
    try {
      return await Promise.race([
        this.watchProject(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(problem("unavailable", "The project did not finish loading.")), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async watchProject() {
    this.stop.push(this.wire.listen(state => {
      this.connected = state;
      this.emit({type: "connection", state});
    }));
    await Promise.all(Object.entries(tables).map(([name, [type, convert]]) =>
      new Promise((resolve, reject) => {
        const finish = err => {
          reject(err);
          this.failure = err;
          this.emit({type: "connection", state: "closed", detail: err.message});
        };
        const disconnected = this.wire.listen(state => {
          if (state === "closed") finish(problem("unavailable", "Codebase disconnected."));
        });
        this.stop.push(disconnected);
        this.stop.push(this.wire.watch(name, rows => {
          const prior = this.tables.get(name);
          const current = new Map();
          for (const row of rows) {
            const item = optional(row.value, value => convert(row.key, value));
            if (item) current.set(row.key, item);
          }
          this.tables.set(name, current);
          disconnected();
          resolve();
          if (!prior) return;
          for (const [key, item] of current) {
            if (JSON.stringify(prior.get(key)) !== JSON.stringify(item)) this.emit({type, [type]: item});
          }
        }, finish));
      })));
    return this;
  }

  async close() {
    for (const stop of this.stop.splice(0)) stop();
    this.listeners.clear();
    await this.wire.close();
  }

  async session() {
    const principal = this.principal;
    const operations = ["codebase.read"];
    if (principal === "owner" || principal.startsWith("agent:")) {
      operations.push("codebase.open_change", "codebase.write", "codebase.propose");
    }
    if (principal === "owner") operations.push("codebase.land");
    return {principal, project: this.project, operations};
  }

  subscribe(listener) {
    this.listeners.add(listener);
    listener({type: "connection", state: this.failure ? "closed" : this.connected, detail: this.failure?.message});
    return () => this.listeners.delete(listener);
  }

  emit(event) { for (const listener of this.listeners) listener(event); }

  list(table, options) {
    checkAbort(options);
    if (this.failure) throw this.failure;
    if (this.connected !== "open" || !this.tables.has(table)) {
      throw problem("unavailable", "Waiting for a complete Codebase subscription.");
    }
    return [...this.tables.get(table).values()];
  }

  async targets(options) { return this.list("heads", options); }
  async changes(options) { return this.list("changes", options); }
  async change(name, options) { return change(name, await this.wire.read("read_change", name, options)); }
  async proposals(options) { return this.list("proposals", options); }
  async proposal(id, options) {
    const key = word(id);
    const row = await this.wire.read("read_proposal", key, options);
    return {...proposal(key, row), edition: count(row.edition), root: hex(row.root)};
  }
  async conflicts(options) { return this.list("conflicts", options); }

  async revision(rev, options) {
    const entries = [];
    const key = digest(rev);
    let after = option(null);
    const seen = new Set();
    do {
      const page = await this.wire.read("read_tree", {rev: key, after}, options);
      for (const row of page.entries) {
        if (seen.has(row.path)) throw problem("invalid", "Duplicate path in the revision.");
        seen.add(row.path);
        entries.push(asEntry(row));
      }
      after = page.next;
      if (after.tag !== "None" && (!page.entries.length || optional(after) !== entries.at(-1).path)) {
        throw problem("invalid", "Codebase supplied an invalid continuation.");
      }
    } while (after.tag !== "None");
    if (await treeDigest(entries) !== rev) throw problem("invalid", "The retrieved revision failed verification.");
    return entries;
  }

  async file(id, options) {
    const file = digest(id);
    const {size} = await this.wire.read("read_file", file, options);
    if (size > BigInt(FILE_LIMIT)) throw problem("too_large", "File exceeds the Codebase limit.");
    const bytes = new Uint8Array(count(size));
    for (let offset = 0; offset < bytes.length; offset += PART) {
      const part = await this.wire.read("read_part", {file, index: word(offset / PART)}, options);
      if (part.length !== Math.min(PART, bytes.length - offset)) throw problem("invalid", "Incomplete file part.");
      bytes.set(part, offset);
    }
    if (await sha256(bytes) !== id) throw problem("invalid", "The file's contents do not match its digest.");
    return bytes;
  }

  async upload(bytes, options) {
    if (!(bytes instanceof Uint8Array)) throw problem("invalid", "Expected raw file bytes.");
    if (bytes.length > FILE_LIMIT) throw problem("too_large", "This file is larger than 16 MiB.");
    const id = await sha256(bytes);
    const file = digest(id);
    let parts = [];
    for (let offset = 0; offset < bytes.length; offset += PART) {
      parts.push({file, index: word(offset / PART), chunk: bytes.subarray(offset, offset + PART)});
      if (parts.length === BATCH || offset + PART >= bytes.length) {
        await this.wire.call("put_parts", {parts}, options);
        parts = [];
      }
    }
    const sealed = await this.wire.call("put_file", {digest: file, size: word(bytes.length)}, options);
    if (hex(sealed) !== id) throw problem("invalid", "Codebase sealed another file.");
    return file;
  }

  async openChange({name, target}, options) {
    return ref(await this.wire.call("open_change", {name, target}, options));
  }

  async write({change, expected, onto, writes}, options) {
    const edits = [];
    const request = {change, expected: guard(expected), onto: option(onto, guard), edits};
    if (writes.length > 256) throw problem("too_large", "A change can save at most 256 paths at once.");
    for (const write of writes) {
      if (write.delete) {
        edits.push({tag: "Delete", value: {path: write.path}});
      } else {
        const kind = writeKinds.get(write.kind);
        if (!kind) throw problem("invalid", "Cannot change the kind of this file.");
        const file = await this.upload(write.bytes, options);
        edits.push({tag: "Put", value: {path: write.path, kind: {tag: kind}, file}});
      }
    }
    const answer = await this.wire.call("write", request, options);
    if (answer.tag === "Saved") return {outcome: "saved", tip: ref(answer.value)};
    if (answer.tag === "Competing") {
      return {outcome: "competing", conflict: count(answer.value.id), tip: ref(answer.value.current)};
    }
    throw problem("unknown_outcome", "Unknown write outcome. Inspect the change.");
  }

  async propose({change, expected}, options) {
    return count(await this.wire.call("propose", {change, expected: guard(expected)}, options));
  }

  async land({target, expected, proposal}, options) {
    return ref(await this.wire.call("land", {target, expected: guard(expected), proposal: word(proposal)}, options));
  }
}
