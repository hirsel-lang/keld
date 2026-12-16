// Run with the canonical browser SDK directory produced by the workbench release.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {Codebase} from "../dev/bindings/codebase.js";
import {Dev} from "../dev/bindings/lash.js";
import {Wire, digest, option, guard} from "../dev/bindings/wire.js";

const sdk = resolve(process.argv[2]);
const load = name => import(pathToFileURL(resolve(sdk, name, "entries.js")));
const base = await load("codebase");
const seen = new Set();
const raw = new Uint8Array(32);
const head = {rev: raw, generation: 1n};
const answers = new Map([
  ["open_change", head], ["put_parts", undefined], ["write", {tag: "Saved", value: head}],
  ["propose", 1n], ["land", head],
]);
const client = {
  state: "Ready",
  async call(want, bytes, decode) {
    const entry = base.stub.find(x => x.want === want);
    const args = entry.args.decode(bytes);
    seen.add(entry.key);
    if (entry.name === "write") {
      assert.deepEqual(args.expected, head);
      assert.equal(args.edits[0].tag, "Put");
      assert.deepEqual(args.edits[1], {tag: "Delete", value: "obsolete"});
    }
    const value = entry.name === "put_file" ? args.digest : answers.get(entry.name);
    const encoded = entry.result.encode({tag: "Ok", value});
    return {tag: "Returned", value: decode(encoded)};
  },
};

const source = new Codebase(new Wire(client, base.bind(client), "codebase"), "owner", "Hirsel");
const ref = await source.openChange({name: "edit", target: "main"});
assert.deepEqual(guard(ref), head);
const result = await source.write({change: "edit", expected: ref, onto: ref, writes: [
  {path: "new", kind: "file", bytes: new Uint8Array(16385)},
  {path: "obsolete", delete: true},
]});
assert.equal(result.outcome, "saved");
const id = await source.propose({change: "edit", expected: ref});
assert.deepEqual(await source.land({target: "main", expected: ref, proposal: id}), ref);
assert.equal(seen.size, 6);
const queries = {
  heads: undefined, changes: undefined, proposals: undefined, conflicts: undefined,
  read_head: "main", read_change: "edit", read_proposal: 1n, read_conflict: 1n,
  read_tree: {rev: raw, after: option("x")}, read_file: raw, read_part: {file: raw, index: 0n},
};
function exercise(api, inputs) {
  for (const [name, arg] of Object.entries(inputs)) {
    const entry = api.stub.find(row => row.name === name);
    assert.ok(entry, name);
    assert.deepEqual(entry.args.decode(entry.args.encode(arg)), arg, name);
  }
}
exercise(base, queries);
console.log("Codebase passed generated call and query codecs");
if (process.argv.includes("--agent")) {
  const agent = await load("agent");
  const session = {name: "dev", expected: {text: "c" + "a".repeat(40)}};
  exercise(agent, {
    sessions: undefined, create: {name: "dev", system: option("Task")}, status: session,
    inspect: "dev",
    fork: {from: "dev", name: "next", version: 3n, expected_source: {text: "c" + "a".repeat(40)},
           request_id: new Uint8Array(16)},
    remove: {name: "next", expected: {text: "c" + "b".repeat(40)}},
    transcript: {session, from: 0n, limit: 64n},
    attach: {session, access: {
      url: "ws://localhost:9000/hirsel", token: digest("f".repeat(64)),
      compiler: option({url: "ws://compiler.localhost:9000/hirsel", token: digest("a".repeat(64)),
                        workspaces: [{directory: "os", lock: raw, dirs: ["hub"], roots: []}]}),
    }},
    submit: {session, client_key: "a", text: "hello"},
    cancel: {session, run: 2n},
  });
  assert.equal(new Wire(client, agent.bind(client), "main").state(), "open");
  const sourceBirth = "p" + "0".repeat(40), childBirth = "s" + "1".repeat(40);
  let name = null;
  const peer = {
    state: "Ready", async close() {},
    async call(want, bytes, decode) {
      const entry = agent.stub.find(s => s.want === want);
      const arg = entry.args.decode(bytes);
      let value;
      switch (entry.name) {
        case "inspect":
          value = {place: {text: arg === "parent" ? sourceBirth : childBirth}, activation: 0n};
          break;
        case "status":
          assert.deepEqual(arg, {name: arg.name, expected: {text: arg.name === "parent" ? sourceBirth : childBirth}});
          value = {version: 0xffffffffffffffffn, next_pos: 0n, active: option(null), last: option(null), plan: []};
          break;
        case "fork":
          assert.equal(arg.version, 0xffffffffffffffffn);
          assert.deepEqual(arg.expected_source, {text: sourceBirth});
          assert.equal(arg.request_id.length, 16);
          name = arg.name;
          value = {name, place: childBirth, cut: new Uint8Array(101)};
          break;
        case "remove":
          assert.deepEqual(arg, {name, expected: {text: childBirth}});
          name = null;
          break;
        default: assert.fail(entry.name);
      }
      return {tag: "Returned", value: decode(entry.result.encode({tag: "Ok", value}))};
    },
  };
  const manager = new Wire(peer, agent.bind(peer), "main");
  const dev = new Dev({state: () => "open", close() {}}, "owner", "Hirsel", manager, "ws://localhost:9000/hirsel");
  dev.row("parent", "parser");
  const {thread} = await dev.thread("parent");
  const fork = await dev.forkThread({thread: thread.id, birth: thread.birth, version: thread.version, requestId: "copy"});
  assert.equal(fork.thread.birth, childBirth);
  assert.equal(fork.thread.id, name);
  await dev.removeThread({thread: fork.thread.id, birth: fork.thread.birth});
  assert.equal(name, null);
  await dev.close();
  console.log("Agent passed generated call codecs, exact version, fork and removal");
}
if (process.argv.includes("--compiler")) {
  const compiler = await load("compiler");
  const file = {path: "main.hirsel", content: Uint8Array.of(0, 0xff, 0x0a)};
  exercise(compiler, {
    inspect_lock: {content: file.content},
    deposit: {root: "a".repeat(64), offset: 0n, total: 3n, part: file.content},
    analyze: {
      members: [{directory: "ws", files: [file]}], roots: [], include_tests: true,
      changes: [{tag: "Put", values: ["ws", file]}, {tag: "Delete", values: ["ws", "old.hirsel"]}],
      queries: [{tag: "Diagnostics"}, {tag: "Definition", values: ["ws/main.hirsel", 1n]},
                {tag: "References", value: "symbol"}, {tag: "Dependents", values: ["symbol", true]},
                {tag: "Authority", value: "symbol"}],
      max_rows: 300n,
    },
  });
  assert.equal(new Wire(client, compiler.bind(client), "main").state(), "open");
  console.log("Compiler passed generated call codecs");
}
