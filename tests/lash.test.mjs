import test from "node:test";
import {readFile} from "node:fs/promises";
import assert from "node:assert/strict";
import {inspectLock} from "./locks.mjs";
import {Dev} from "../dev/bindings/lash.js";
import {profile} from "../dev/bindings/profile.js";
import {option, problem} from "../dev/bindings/wire.js";

const token = (aud, sub, exp = Date.now() / 1000 + 300) => "e30." + Buffer.from(JSON.stringify({
  iss: "hirsel-os", aud, sub, exp: Math.floor(exp),
})).toString("base64url") + ".signed";
const profileData = {
  version: 1, project: "Hirsel", browser: "http://desktop.localhost:4000",
  codebase: {url: "ws://codebase.localhost:4000/hirsel", token: token("codebase", "owner")},
  agent: {url: "ws://manager.localhost:4000/hirsel", token: token("agent", "dev"), access: token("codebase", "agent:dev")},
};
const read = (file, origin = profileData.browser) => profile(JSON.stringify(file), origin);
const wire = {state: () => "open", close() {}};
const {agent, codebase} = read(profileData);
const request = {
  change: "Fix parsing ✓", requestId: "5f66961c-7353-4402-b245-ff22266ba446", text: "Which use should I change?",
  context: {
    change: "Fix parsing ✓", tip: {rev: "f".repeat(64), generation: 7},
    sentAt: "2026-12-16T04:15:00Z", selections: [{path: "src/lex.hirsel", start: 5, end: 9}],
  },
};

test("a connection file is scoped to the precise UI and keeps agent and owner rights separate", () => {
  assert.equal(codebase.sub, "owner");
  assert.throws(() => read(profileData, "http://desktop.localhost:4001"), {code: "invalid"});
  for (const access of [codebase.token, token("agent", "dev"), token("codebase", "agent:other"),
    token("codebase", "agent:dev", 0), token("codebase", "reader:dev")]) {
    assert.throws(() => read({...profileData, agent: {...agent, access}}), {code: "forbidden"});
  }
  assert.throws(() => read({...profileData, agent: {...agent, url: codebase.url}}), {code: "forbidden"});
  assert.throws(() => read({...profileData, codebase: {...codebase, token: token("codebase", "reader:me")}}),
    {code: "forbidden"});
  assert.equal(read({...profileData, agent: undefined}).agent, undefined);
});

test("retries reuse the same session, saved tip, message, and request id without attaching owner credentials", async t => {
  let first = true;
  const creates = [], submits = [], attaches = [];
  const manager = {close() {}, async call(name, args) {
    switch (name) {
      case "create": creates.push(args); return {name: args.name, place: "first"};
      case "inspect": return {place: {text: "first"}};
      case "attach": attaches.push(args); return;
      case "submit": {
        submits.push(args);
        if (first) { first = false; throw problem("unknown_outcome", "Lost reply"); }
        return {run: 1n, user_pos: 0n};
      }
      case "status": return {version: 5n, active: option(null), last: option([1n, {tag: "Finished", value: {tag: "Answered"}}]), next_pos: 4n};
      case "sessions": return [creates[0].name, "unrelated"];
      case "transcript": return {next_pos: 4n, entries: [
        [0n, {tag: "User", value: submits[0].text}],
        [1n, {tag: "Assistant", value: {text: "", calls: [{name: "read_file", id: "call1"}]}}],
        [2n, {tag: "ToolResult", values: ["call1", {tag: "Returned"}, {text: "func", error: false}]}],
        [3n, {tag: "Assistant", value: {text: "Use the call on line 4.", calls: []}}],
      ]};
      default: assert.fail(name);
    }
  }};
  const dev = new Dev(wire, "owner", "Hirsel", manager, codebase.url, agent.access);
  t.after(() => dev.close());
  await assert.rejects(dev.startThread(request), {code: "unknown_outcome"});
  const {thread, messages} = await dev.startThread(request);
  assert.match(thread.id, /^[a-z0-9_]{61}$/);
  assert.equal(thread.change, request.change);
  assert.equal(thread.state, "idle");
  assert.equal(thread.updatedAt, request.context.sentAt);
  assert.deepEqual(creates[0], creates[1]);
  assert.deepEqual(submits[0], submits[1]);
  assert.deepEqual(submits[0].session, {name: thread.id, expected: {text: "first"}});
  assert.deepEqual(attaches[0].session, submits[0].session);
  assert.deepEqual(attaches[1].session, submits[0].session);
  assert.equal(submits[0].client_key, request.requestId);
  assert.ok(submits[0].text.includes("f".repeat(64) + ":7"));
  assert.match(submits[0].text, /src\/lex.hirsel/);
  assert.equal(new TextDecoder().decode(attaches[0].access.token), agent.access);
  assert.equal(attaches[0].access.url, codebase.url);
  assert.ok(!JSON.stringify(submits).includes(agent.access));
  assert.equal((await dev.threads(request.change)).length, 1);
  assert.deepEqual(await dev.threads("elsewhere"), []);
  assert.deepEqual(messages.map(x => x.role), ["user", "tool", "agent"]);
  assert.equal(messages[0].text, request.text);
  assert.equal(messages[1].tool.name, "read_file");
  assert.equal(messages[1].tool.outcome, "ok");
  assert.equal(messages[2].text, "Use the call on line 4.");
  assert.equal((await dev.thread(thread.id)).messages.length, 3);
});

test("only the session's query credential and verified lock inventories cross the manager", async t => {
  const grant = {url: "ws://compiler.localhost:4000/hirsel", token: token("compiler", "dev"),
    access: token("compiler", "agent:dev")};
  const {compiler} = read({...profileData, compiler: grant});
  for (const access of [grant.token, token("compiler", "agent:other"), agent.access, codebase.token]) {
    assert.throws(() => read({...profileData, compiler: {...grant, access}}), {code: "forbidden"});
  }
  assert.throws(() => read({...profileData, agent: null, compiler: grant}), {code: "forbidden"});
  let attached;
  const manager = {close() {}, async call(name, args) {
    if (name === "attach") { attached = args.access; return; }
    assert.equal(name, "submit");
    assert.ok(!JSON.stringify(args).includes(compiler.access));
    return {user_pos: 2n, run: 1n};
  }};
  const dev = new Dev(wire, "owner", "Hirsel", manager, codebase.url, agent.access, null,
                      {url: compiler.url, token: compiler.access});
  dev.inspectLock = inspectLock;
  t.after(() => dev.close());
  dev.row("active", request.change, "known");
  dev.follow = () => {};
  const root = "a".repeat(64);
  dev.revision = async rev => {
    assert.equal(rev, request.context.tip.rev);
    return [
      {path: "os/hirsel.lock", file: root, kind: "file"},
      {path: "broken/hirsel.lock", file: "b".repeat(64), kind: "file"},
      {path: "other/hirsel.lock", file: "c".repeat(64), kind: "symlink"},
      {path: "os/hub/main.hirsel", file: "d".repeat(64), kind: "file"},
    ];
  };
  dev.file = async id => {
    if (id === root) return readFile(new URL("../os/hirsel.lock", import.meta.url));
    assert.equal(id, "b".repeat(64));
    return new TextEncoder().encode("broken lock");
  };
  await dev.send({...request, thread: "active", birth: "known"});
  const service = attached.compiler.value;
  assert.equal(service.url, compiler.url);
  assert.equal(new TextDecoder().decode(service.token), compiler.access);
  assert.notEqual(compiler.access, compiler.token);
  assert.deepEqual(service.workspaces, [{directory: "os", dirs: ["hub"], roots: [], lock: new Uint8Array(32).fill(170)}]);
});

test("sparse transcript pages advance by the requested window and cancellation names the observed active run", async t => {
  const calls = [];
  const manager = {close() {}, async call(name, args) {
    calls.push([name, args]);
    if (name === "inspect") return {place: {text: "started"}};
    if (name === "status") return {version: 10n, active: option(0n), last: option(null), next_pos: 136n};
    if (name === "cancel") return {tag: "Cancelled"};
    assert.equal(name, "transcript");
    return {next_pos: 140n, entries: args.from === 64n ? [] : [[args.from, {tag: "User", value: "Hello"}]]};
  }};
  const dev = new Dev(wire, "owner", "Hirsel", manager, codebase.url, agent.access);
  t.after(() => dev.close());
  dev.row("active", "change");
  const {thread, messages} = await dev.thread("active");
  assert.equal(thread.state, "working");
  assert.equal(messages.length, 2);
  assert.deepEqual(calls.filter(([name]) => name === "transcript").map(([, args]) => [args.from, args.limit]), [[0n,64n],[64n,64n],[128n,8n]]);
  await dev.interrupt({thread: "active", birth: thread.birth});
  const session = {name: "active", expected: {text: "started"}};
  assert.deepEqual(calls.at(-1), ["cancel", {session, run: 0n}]);
  for (const [name, arg] of calls) {
    if (name === "status") assert.deepEqual(arg, session);
    if (name === "transcript") assert.deepEqual(arg.session, session);
  }
  await assert.rejects(dev.send({...request, thread: "active"}), {code: "invalid"});
});

test("fork retries preserve the reviewed birth, exact u64 version, destination and operation", async t => {
  const calls = [], forks = [];
  let version = 0xfffffffffffffffen;
  const manager = {close() {}, async call(name, args) {
    calls.push(name);
    if (name === "inspect") return {place: {text: args === "source" ? "parent" : "branch"}};
    if (name === "status") return {version, active: option(null), last: option(null), next_pos: 0n};
    if (name === "fork") {
      forks.push(args);
      if (forks.length === 1) throw problem("unknown_outcome", "Lost after commit");
      return {name: args.name, place: "branch", cut: new Uint8Array(101)};
    }
    assert.fail(name);
  }};
  const dev = new Dev(wire, "owner", "Hirsel", manager, codebase.url, agent.access);
  t.after(() => dev.close());
  const {operations} = await dev.session();
  assert.ok(operations.includes("lash.fork") && operations.includes("lash.remove"));
  dev.row("source", request.change);
  const {thread} = await dev.thread("source");
  const input = {thread: thread.id, birth: thread.birth, version: thread.version, requestId: request.requestId};
  await assert.rejects(dev.forkThread(input), {code: "unknown_outcome"});
  version++;
  await dev.thread("source");
  const branch = await dev.forkThread(input);
  assert.deepEqual(forks[0], forks[1]);
  assert.equal(forks[0].version, 0xfffffffffffffffen);
  assert.deepEqual(forks[0].expected_source, {text: "parent"});
  assert.equal(forks[0].from, "source");
  assert.equal(forks[0].request_id.length, 16);
  assert.match(forks[0].name, /^dev_[a-f0-9]{24}_[a-f0-9]{32}$/);
  assert.equal(branch.thread.id, forks[0].name);
  assert.equal(branch.thread.birth, "branch");
  assert.equal(branch.thread.change, request.change);
  assert.ok(!calls.includes("attach") && !calls.includes("submit"));
  await assert.rejects(dev.forkThread({...input, birth: "other"}), {code: "stale"});
  await assert.rejects(dev.forkThread({...input, version: "18446744073709551616"}), {code: "invalid"});
  assert.equal(forks.length, 2);
});

test("a reused session name cannot inherit a transcript or authorize an old removal", async t => {
  let birth = "old";
  const removals = [], events = [];
  const manager = {close() {}, async call(name, args) {
    if (name === "inspect") return {place: {text: birth}};
    if (name === "status") return {version: 2n, active: option(null), last: option(null), next_pos: 1n};
    if (name === "transcript") {
      birth = "replacement";
      return {next_pos: 1n, entries: [[0n, {tag: "User", value: "Replacement text"}]]};
    }
    if (name === "remove") {
      removals.push(args);
      if (args.expected.text !== birth) throw problem("forbidden", "That birth retired");
      return;
    }
    assert.fail(name);
  }};
  const dev = new Dev(wire, "owner", "Hirsel", manager, codebase.url, agent.access);
  t.after(() => dev.close());
  dev.subscribe(e => events.push(e.type));
  const row = dev.row("one", request.change, "old");
  await assert.rejects(dev.thread("one"), {code: "stale"});
  assert.equal(row.from, 0);
  assert.deepEqual(row.messages, []);
  assert.ok(!events.includes("message"));
  await assert.rejects(dev.removeThread({thread: "one", birth: "old"}), {code: "forbidden"});
  assert.deepEqual(removals, [{name: "one", expected: {text: "old"}}]);
  assert.equal(dev.sessions.get("one"), row);
  dev.forget(row);
  dev.row("one", request.change, "replacement");
  await assert.rejects(dev.send({...request, thread: "one", birth: "old"}), {code: "stale"});
  await assert.rejects(dev.interrupt({thread: "one", birth: "old"}), {code: "stale"});
  await assert.rejects(dev.removeThread({thread: "one", birth: "old"}), {code: "stale"});
  assert.equal(removals.length, 1);
  await dev.removeThread({thread: "one", birth: "replacement"});
  await assert.rejects(dev.thread("one"), {code: "missing"});
  assert.deepEqual(removals[1], {name: "one", expected: {text: "replacement"}});
});
