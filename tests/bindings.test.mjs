import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {Codebase} from "../dev/bindings/codebase.js";
import {connections} from "../dev/bindings/start.js";
import {Wire, count, digest, endpoint, hex, option, principal, result} from "../dev/bindings/wire.js";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const empty = sha("hirsel-os/codebase/tree/1\n");
const emptyFile = sha("");
const expected = {rev: empty, generation: 2};
const head = {rev: digest(empty), generation: 2n};

test("a credential for the Hub cannot open a Codebase session", () => {
  const credential = aud => "e30." + Buffer.from(JSON.stringify({
    iss: "keld", aud, sub: "owner", exp: Math.floor(Date.now() / 1000) + 60,
  })).toString("base64url") + ".signed";
  assert.equal(principal(credential("codebase"), "codebase"), "owner");
  assert.throws(() => principal(credential("hub"), "codebase"), {code: "forbidden"});
  for (const address of ["https://place", "ws://localhost.example", "wss://x?a", "ws://a:b@localhost"]) {
    assert.throws(() => endpoint(address), {code: "invalid"});
  }
  assert.equal(endpoint("ws://birth.localhost:448/hirsel"), "ws://birth.localhost:448/hirsel");
});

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
  const wire = new Wire({state: "Ready", observe, observeState: observe}, {
    call: {modules: {codebase: {entries: {}}}},
    subscribeDecoded: {modules: {codebase: {entries: {
      read_tree() {
        return {value: () => ({tag: "Pending"}), unsubscribe() { closed++; }};
      },
    }}}},
  }, "codebase");
  const abort = new AbortController();
  const read = wire.read("read_tree", {}, {signal: abort.signal});
  abort.abort();
  await assert.rejects(read, {code: "cancelled"});
  assert.equal(subscribed, 0);
  assert.equal(closed, 1);
});

function project(calls) {
  return new Codebase({state: () => "open", ...calls}, "owner", "Keld");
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

test("write seals all parts and preserves the observed generation on conflict", async () => {
  const payload = new Uint8Array(8 * 16384 + 1).fill(91);
  const calls = [];
  const base = project({async call(name, args) {
    calls.push(name);
    if (name === "put_parts") {
      const first = calls.length === 1;
      assert.equal(args.parts.length, first ? 8 : 1);
      assert.equal(args.parts[0].index, first ? 0n : 8n);
      assert.equal(args.parts[0].chunk.length, first ? 16384 : 1);
    }
    if (name === "put_file") return args.digest;
    if (name === "write") {
      assert.deepEqual(args.expected, head);
      assert.deepEqual(args.onto, option(null));
      assert.deepEqual(args.edits[0], {tag: "Put", value: {path: "x", kind: {tag: "Executable"}, file: digest(sha(payload))}});
      assert.deepEqual(args.edits[1], {tag: "Delete", value: {path: "z"}});
      return {tag: "Competing", value: {id: 4n, current: {...head, generation: 4n}}};
    }
  }});
  const reply = await base.write({change: "c", expected, onto: null, writes: [
    {path: "x", kind: "executable", bytes: payload}, {path: "z", delete: true},
  ]});
  assert.deepEqual(reply, {outcome: "competing", conflict: 4, tip: {rev: empty, generation: 4}});
  assert.deepEqual(calls, ["put_parts", "put_parts", "put_file", "write"]);
});

test("table subscriptions expose live moves and dispose on close", async () => {
  const watches = new Map(), events = [];
  const base = project({
    listen() { return () => {}; }, close() {},
    watch(name, update) { watches.set(name, update); update([]); return () => watches.delete(name); },
  });
  await base.open();
  assert.equal(watches.size, 4);
  base.subscribe(e => events.push(e));
  watches.get("heads")([{key: "main", value: option(head)}]);
  assert.deepEqual((await base.targets())[0].head, expected);
  assert.equal(events.at(-1).type, "target");
  await base.close();
  assert.equal(watches.size, 0);
});

test("a recovered symbolic link reaches Codebase with its original kind and target bytes", async () => {
  const bytes = new TextEncoder().encode("src/lex.hirsel");
  const base = project({async call(name, args) {
    if (name === "put_parts") assert.deepEqual(args.parts[0].chunk, bytes);
    if (name === "put_file") return args.digest;
    if (name === "write") {
      assert.deepEqual(args.edits, [{tag: "Put", value: {path: "alias", kind: {tag: "Symlink"}, file: digest(sha(bytes))}}]);
      return {tag: "Saved", value: head};
    }
  }});
  const result = await base.write({change: "c", expected, onto: null, writes: [{path: "alias", kind: "symlink", bytes}]});
  assert.equal(result.outcome, "saved");
});

test("Surface can link to Conversation without agent or compiler authority", () => {
  const credential = (aud, sub) => "e30." + Buffer.from(JSON.stringify({
    iss: "keld", aud, sub, exp: Math.floor(Date.now() / 1000) + 60,
  })).toString("base64url") + ".signed";
  const browser = "https://desk.test";
  const base = {
    version: 1, app: "surface", project: "Keld", browser,
    codebase: {url: "wss://source.test/hirsel", token: credential("codebase", "reader:dev")},
  };
  const read = file => connections(file, "surface", browser);
  const conversationView = "https://agents.test/";
  assert.equal(read({...base, conversationView}).conversationView, conversationView);
  assert.equal(read({...base, conversationView: "http://agents.localhost:4000/"}).conversationView, "http://agents.localhost:4000/");
  assert.equal(read(base).conversationView, undefined);
  for (const view of ["http://agents.test/", "https://u:p@agents.test/", "https://agents.test/#context=x",
    "javascript:alert(1)", "https://agents.test/ x", "https://agents.test/?project=Keld", "https://agents.test/path",
    "https://agents.test:0/", "https://source.test/", browser, 7]) {
    assert.throws(() => read({...base, conversationView: view}), {code: "forbidden"}, String(view));
  }
  const owner = {...base, codebase: {...base.codebase, token: credential("codebase", "owner")}};
  const compiler = {url: "wss://compiler.test/hirsel", token: credential("compiler", "dev")};
  assert.throws(() => read({...owner, compiler}), {code: "forbidden"});
  for (const file of [
    {...owner, agent: {url: "wss://agents.test/hirsel", token: credential("agent", "dev")}},
    {...owner, agent: null},
    {...owner, compiler, conversationView: "https://compiler.test/"},
    {...owner, compiler: {...compiler, access: credential("compiler", "agent:dev")}},
    {...owner, codebase: {...owner.codebase, access: credential("codebase", "agent:dev")}},
    {...owner, version: 2},
  ]) {
    assert.throws(() => read(file), {code: "forbidden"});
  }
  assert.throws(() => connections(owner, "surface", "https://other.test"), {code: "forbidden"});
});
