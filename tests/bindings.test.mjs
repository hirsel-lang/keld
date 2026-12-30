import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {Codebase} from "../web/pages/lib/codebase.js";
import {Wire, count, digest, hex, option, result} from "../web/pages/lib/wire.js";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const empty = sha("hirsel-os/codebase/tree/1\n");
const emptyFile = sha("");
const expected = {rev: empty, generation: 2};
const head = {rev: digest(empty), generation: 2n};

test("incomplete results, stale guards and integer precision", () => {
  assert.throws(() => count(2n ** 54n), {code: "invalid"});
  assert.throws(() => result({tag: "InDoubt"}), {code: "unknown_outcome"});
  assert.throws(() => result({tag: "Returned", value: {tag: "Error", value: {
    tag: "Moved", value: head,
  }}}), {code: "moved", current: expected});
  assert.equal(result({tag: "Returned", value: {tag: "Ok", value: 0n}}), 0n);
});

test("an aborted point read releases its handle and listeners", async () => {
  let subscribed = 0;
  let closed = 0;
  const observe = () => { subscribed++; return () => { subscribed--; }; };
  const wire = new Wire({state: "Ready", observe, observeState: observe}, {stubs: [{key: "codebase/read_tree"}]}, () => ({
    subscribe: () => ({value: () => ({tag: "Pending"}), unsubscribe() { closed++; }}),
  }));
  const abort = new AbortController();
  const read = wire.read("read_tree", {}, {signal: abort.signal});
  abort.abort();
  await assert.rejects(read, {code: "cancelled"});
  await Promise.resolve();
  assert.equal(subscribed, 0);
  assert.equal(closed, 1);
});

function project(calls) {
  return new Codebase({state: () => "open", ...calls}, true);
}

test("a paginated tree is bound to the exact digest, including executable mode", async () => {
  const file = digest(emptyFile);
  const a = {path: "a", file, size: 0n, kind: {tag: "Regular"}};
  const b = {path: "b", file, size: 0n, kind: {tag: "Executable"}};
  const tree = createHash("sha256").update("hirsel-os/codebase/tree/1\na\0f")
    .update(file).update("b\0x").update(file).digest("hex");
  let pages = 0;
  const base = project({async read(name, {rev, after}) {
    assert.equal(name, "read_tree");
    assert.equal(hex(rev), tree);
    pages++;
    if (after.tag === "None") return {entries: [a], next: option("a")};
    assert.equal(after.value, "a");
    return {entries: [b], next: option(null)};
  }});
  assert.equal((await base.revision(tree))[1].kind, "executable");
  assert.equal(pages, 2);
  b.kind.tag = "Regular";
  await assert.rejects(base.revision(tree), {code: "invalid"});
});

test("failed, partial and corrupted reads do not produce a file", async () => {
  const raw = Uint8Array.from({length: 16387}, (_, i) => i % 256);
  const file = sha(raw);
  const base = project({async read(name, args) {
    if (name === "read_file") return {size: 16387n};
    assert.equal(name, "read_part");
    const start = Number(args.index) * 16384;
    return raw.slice(start, start + 16384);
  }});
  assert.deepEqual(await base.file(file), raw);
  raw[raw.length - 1]++;
  await assert.rejects(base.file(file), {code: "invalid"});
  const partial = project({async read(name) { return name === "read_file" ? {size: 3n} : raw.slice(0, 1); }});
  await assert.rejects(partial.file(file), {code: "invalid"});
});

test("table subscriptions expose live moves and dispose on close", async () => {
  const watches = new Map(), events = [];
  const base = project({
    listen() { return () => {}; }, close() {},
    watch(name, update) { watches.set(name, update); update([]); return () => watches.delete(name); },
  });
  await base.open();
  base.subscribe(e => events.push(e));
  watches.get("heads")([{key: "main", value: option(head)}]);
  assert.deepEqual((await base.targets())[0].head, expected);
  assert.equal(events.at(-1).type, "target");
  await base.close();
  assert.equal(watches.size, 0);
});

test("revoking a subscription wins over a cached Ready image", () => {
  const values = [], failures = [], listeners = new Set();
  const observe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  const client = {state: "Ready", observe, observeState: observe};
  let releases = 0;
  let image = {tag: "Ready", value: {tag: "Ok", value: "before"}};
  const wire = new Wire(client, {stubs: [{key: "mosaic/board"}]}, () => ({
    subscribe: () => ({value: () => image, unsubscribe() { releases++; }}),
  }));
  const stop = wire.follow("board", undefined, value => values.push(value), error => failures.push(error.code));
  client.state = "BindingRevoked";
  image = {tag: "Ready", value: {tag: "Ok", value: "after"}};
  for (const listener of [...listeners]) listener();
  assert.deepEqual(values, ["before"]);
  assert.deepEqual(failures, ["forbidden"]);
  assert.equal(listeners.size, 0);
  stop();
  assert.equal(releases, 1);
});
