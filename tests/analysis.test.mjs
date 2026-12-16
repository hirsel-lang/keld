import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {inspectLock} from "./locks.mjs";
import {inspectLock as inspectRemote} from "../dev/bindings/locks.js";
import {checkRevision, offset, queryRevision} from "../dev/bindings/analysis.js";
import {profile} from "../dev/bindings/profile.js";
import {encoder, option} from "../dev/bindings/wire.js";

function layout(bytes) {
  const {dirs, roots} = inspectLock(bytes);
  return {dirs, roots};
}

const bytes = s => encoder.encode(s);
const locked = async path => readFile(new URL("../" + path + "/hirsel.lock", import.meta.url));

test("the compiler receives only the frozen bytes and maps workspace and library identities", async () => {
  const lock = await locked("dev/desktop");
  const opts = {signal: new AbortController().signal};
  const pin = "a".repeat(64);
  const remote = {async call(operation, argument, options) {
    assert.equal(operation, "inspect_lock");
    assert.deepEqual(argument, {content: lock});
    assert.equal(options, opts);
    return {members: [[".", "local/desktop@1"]], pins: [[pin, "hirsel.ai/assets@1"]]};
  }};
  const scope = await inspectRemote(remote, lock, opts);
  assert.deepEqual(scope.dirs, ["."]);
  assert.deepEqual(scope.roots, [pin]);
  assert.deepEqual([...scope.names], [["ws", "local/desktop@1"], ["@" + pin, "hirsel.ai/assets@1"]]);
});

test("cancelled and oversized locks cannot start a call or deliver late answers", async () => {
  const controller = new AbortController();
  const options = {signal: controller.signal};
  let calls = 0;
  const remote = {async call() {
    calls++;
    controller.abort();
    return {members: [["hub", "local/hub@1"]], pins: []};
  }};
  await assert.rejects(inspectRemote(null, bytes("x")), {code: "forbidden"});
  await assert.rejects(inspectRemote(remote, new Uint8Array(245761)), {code: "too_large"});
  assert.equal(calls, 0);
  await assert.rejects(inspectRemote(remote, new Uint8Array(245760), options), {code: "cancelled"});
  await assert.rejects(inspectRemote(remote, bytes("x"), options), {code: "cancelled"});
  assert.equal(calls, 1);
});

test("workspace roots stop at toolchain edges and include the actual Lash closure", async () => {
  assert.deepEqual(layout(await locked("os")), {dirs: ["hub"], roots: []});
  const agent = layout(await locked("dev/agent"));
  assert.deepEqual(agent.dirs, ["manager", "session"]);
  assert.equal(agent.roots.length, 12);
  assert.ok(agent.roots.includes("3d928039511bae6279ec6811255465305a926708176f284732717b3696ef5f8d"));
  assert.ok(agent.roots.includes("afc2171d0228705d2dcffc9c8da41808f6aad88606bb0c442985a3d18b749370"));
  assert.deepEqual(layout(await locked("dev/desktop")).dirs, ["."]);
  assert.throws(() => layout(bytes("// unfinished")), /complete/);
});

test("a lock's layout survives formatting and rejects malformed graph edges", async () => {
  const lock = (await locked("os")).toString();
  const reformatted = lock.replace(/^ +/gm, "");
  assert.notEqual(reformatted, lock);
  assert.deepEqual(layout(bytes(reformatted)), {dirs: ["hub"], roots: []});
  const bad = lock.replace('edges: ["std@1"]', 'edges: ["missing@1"]');
  assert.notEqual(bad, lock);
  assert.throws(() => layout(bytes(bad)), {code: "invalid"});
});

test("a missing dependency row keeps a project from reporting complete coverage", async () => {
  const lock = await locked("dev/desktop");
  const source = {inspectLock, revision: async () => [{path: "hirsel.lock", file: "lock"}, {path: "hirsel.hcfg", file: "manifest"}],
                  file: async key => key === "lock" ? lock : bytes("manifest")};
  const report = await checkRevision(source, {call: async () => answer([member("ws", "local/desktop@1")])}, "saved");
  assert.equal(report.members.length, 2);
  assert.equal(report.members.at(-1).coverage, "unavailable");
  assert.equal(report.members.at(-1).package, "@" + layout(lock).roots[0]);
});

test("one-based Unicode scalar locations map to the original bytes", () => {
  const b = bytes("\ufeffπ😀a\r\n\tz");
  assert.equal(offset(b, 1n, 4n), 9);
  assert.equal(offset(b, 2n, 1n), 12);
  assert.equal(offset(b, 2n, 2n), 13);
  assert.equal(offset(b, 2n, 3n), b.length);
  assert.throws(() => offset(b, 1n, 7n), /outside/);
  assert.throws(() => offset(b, 2n, 4n), /outside/);
  assert.throws(() => offset(b, 3n, 1n), /outside/);
});

async function fixture() {
  const data = new Map([
    ["os/hirsel.lock", await locked("os")],
    ["os/hirsel.hcfg", bytes("workspace")],
    ["os/hub/hirsel.hcfg", bytes("package")],
    ["os/hub/main.hirsel", bytes("fn π😀()")],
    ["os/private.key", bytes("unrelated")],
    ["os/ceiling/hirsel.hcfg", bytes("ceiling")],
  ]);
  const client = {
    inspectLock,
    async revision(rev) {
      assert.equal(rev, "saved");
      return [...data.keys()].map(path => ({file: path, path, kind: "file"}));
    },
    async file(path) {
      assert.ok(!path.endsWith("key") && !path.includes("ceiling"));
      return data.get(path);
    },
  };
  return {data, client};
}

const member = (directory, identity = "") => ({
  directory, identity, diagnostics: [], dropped: 0n, coverage: {tag: "Complete"},
});
const answer = members => [{members, compiler_id: "id", revision: "snapshot", include_tests: true}];

test("saved workspace check preserves inputs and maps diagnostics and safe fixes", async () => {
  const {client, data} = await fixture();
  const compiler = {async call(name, request) {
    assert.equal(name, "analyze");
    assert.deepEqual(request.members.map(m => m.directory), ["ws", "ws/hub"]);
    assert.equal(request.members[0].files.length, 1);
    assert.deepEqual(request.members[0].files[0].content, data.get("os/hirsel.hcfg"));
    assert.deepEqual(request.members[1].files.map(f => f.path), ["hirsel.hcfg", "main.hirsel"]);
    assert.deepEqual(request.queries, [{tag: "Diagnostics"}]);
    const at = {file: "ws/hub/main.hirsel", line: 1n, column: 4n, end_line: 1n, end_column: 6n};
    const edits = [{at, text: "name"}];
    const d = {at, rule: "name", message: "Invalid name", declared: option(null), required: option("identifier"),
               related: [{at, role: "use"}],
               fixes: [{applicability: {tag: "Safe"}, edits}, {applicability: {tag: "Maybe"}, edits}]};
    return answer([member("ws"), {...member("ws/hub", "local/hub@1"), diagnostics: [d], dropped: 1n}]);
  }};
  const result = await checkRevision(client, compiler, "saved");
  assert.equal(result.rev, "saved");
  assert.equal(result.truncated, true);
  const [d] = result.diagnostics;
  assert.equal(d.path, "os/hub/main.hirsel");
  assert.equal(d.start, 3);
  assert.equal(d.end, 9);
  assert.equal(d.fixes.length, 1);
  assert.equal(d.fixes[0].edits[0].replacement, "name");
  assert.equal(d.notes[0].path, d.path);
});

test("a stopped check never reads the next workspace or returns a partial verdict", async () => {
  const {client, data} = await fixture();
  data.set("other/hirsel.lock", await locked("os"));
  const progress = [], controller = new AbortController();
  const options = {signal: controller.signal, progress: status => progress.push(status)};
  let calls = 0;
  const compiler = {async call() {
    calls++;
    controller.abort();
    return answer([member("ws"), member("ws/hub", "local/hub@1")]);
  }};
  await assert.rejects(checkRevision(client, compiler, "saved", options), {code: "cancelled"});
  assert.deepEqual(progress, [{index: 1, total: 2, workspace: "os"}]);
  assert.equal(calls, 1);
});

test("stopping the last workspace wins over a simultaneous connection failure", async () => {
  const {client} = await fixture();
  const controller = new AbortController();
  const compiler = {async call() {
    controller.abort();
    throw new Error("closed");
  }};
  await assert.rejects(checkRevision(client, compiler, "saved", {signal: controller.signal}), {code: "cancelled"});
});

test("a missing member, a failed workspace or a malformed file cannot produce a clean report", async () => {
  const {client, data} = await fixture();
  const report = await checkRevision(client, {call: async () => answer([member("ws")])}, "saved");
  assert.equal(report.members.at(-1).coverage, "unavailable");
  data.set("broken/hirsel.lock", bytes("truncated"));
  const broken = await checkRevision(client, {async call() { throw new Error("Missing root"); }}, "saved");
  assert.deepEqual(broken.members.map(m => m.package), ["os/ (workspace)", "local/hub@1", "broken/"]);
  assert.ok(broken.members.every(m => m.coverage === "unavailable"));
  assert.ok(broken.members.some(m => m.reason === "Missing root"));
});

test("a worker refusal retains every declared agent entry and the successful sibling results", async () => {
  const {client, data} = await fixture();
  data.set("dev/agent/hirsel.lock", await locked("dev/agent"));
  const compiler = {async call(name, request) {
    if (request.roots.length) throw new Error("Compiler limit reached (wall).");
    return answer([member("ws"), member("ws/hub", "local/hub@1")]);
  }};
  const report = await checkRevision(client, compiler, "saved");
  const unavailable = report.members.filter(row => row.coverage === "unavailable");
  assert.equal(report.members.length, 17);
  assert.equal(report.members.filter(row => row.coverage === "complete").length, 2);
  assert.equal(unavailable.length, 15);
  assert.ok(unavailable.every(row => row.reason === "Compiler limit reached (wall)."));
  const names = new Set(unavailable.map(row => row.package));
  assert.equal(names.size, 15);
  for (const id of ["dev/agent/ (workspace)", "local/dev_agent_manager@1", "local/dev_agent_session@1",
                    "hirsel.ai/lash@1", "hirsel.ai/codebase@1", "hirsel.ai/analysis@1"]) assert.ok(names.has(id), id);
  assert.ok(!names.has("std@1") && !names.has("hirsel.ai/analytics@1"));
});

test("input refusal after reading the lock cannot silently erase a member", async () => {
  const {client, data} = await fixture();
  data.set("os/hub/main.hirsel", new Uint8Array(245761));
  let attempts = 0;
  const report = await checkRevision(client, {async call() { attempts++; }}, "saved");
  assert.equal(attempts, 0);
  assert.equal(report.members.length, 2);
  assert.ok(report.members.every(m => m.coverage === "unavailable" && /call limit/.test(m.reason)));
});

test("a complete directory with the wrong identity cannot yield a clean verdict", async () => {
  const {client} = await fixture();
  const report = await checkRevision(client, {call: async () =>
    answer([member("ws"), member("ws/hub", "other/hub@1")])}, "saved");
  assert.equal(report.members.length, 2);
  assert.ok(report.members.every(m => m.coverage === "unavailable" && /identity/.test(m.reason)));
});

test("unexpected and duplicate coverage rows cannot yield a clean verdict", async () => {
  const {client} = await fixture();
  for (const extra of ["ws/outside", "ws/hub"]) {
    const report = await checkRevision(client, {call: async () => answer([
      member("ws"), member("ws/hub", "local/hub@1"), member(extra),
    ])}, "saved");
    assert.equal(report.members.length, 2);
    assert.ok(report.members.every(row => row.coverage === "unavailable"));
  }
});

test("symbol queries use the nearest saved lock and preserve native site byte offsets", async () => {
  const {client, data} = await fixture();
  data.set("hirsel.lock", bytes("invalid outer workspace"));
  const path = "os/hub/main.hirsel";
  const name = "main.π";
  const calls = [];
  const compiler = {async call(method, request) {
    assert.equal(method, "analyze");
    assert.equal(request.include_tests, true);
    assert.deepEqual(request.changes, []);
    assert.deepEqual(request.roots, []);
    assert.deepEqual(request.members.map(m => m.directory), ["ws", "ws/hub"]);
    calls.push(...request.queries);
    return [{...answer([member("ws"), member("ws/hub", "local/hub@1")])[0],
      resolution: {tag: "Resolved"}, definition: option(name),
      sites: [{path: "ws/hub/main.hirsel", start: 3n, end: 5n, definition: name},
              {path: "@inert/lib.hirsel", start: 0n, end: 1n, definition: name}],
      authority: option({kinds: ["Clock"], unresolved: option(null)}),
    }];
  }};
  for (const kind of ["Definition", "References", "Dependents", "Authority"]) {
    const report = await queryRevision(client, compiler, "saved", {kind, path, offset: 3, symbol: "  π  ", transitive: true});
    assert.equal(report.rev, "saved");
    assert.equal(report.workspace, "os");
    assert.equal(report.definition, name);
    assert.equal(report.resolution, "Resolved");
    assert.deepEqual(report.authority, {kinds: ["Clock"], unresolved: null});
    assert.deepEqual(report.sites[0], {path, definition: name, start: 3, end: 5, external: false});
    assert.equal(report.sites[1].external, true);
    assert.equal(report.members.length, 2);
  }
  assert.deepEqual(calls, [
    {tag: "Definition", values: ["ws/hub/main.hirsel", 3n]},
    {tag: "References", value: "π"},
    {tag: "Dependents", values: ["π", true]},
    {tag: "Authority", value: "π"},
  ]);
  const query = fields => queryRevision(client, compiler, "saved", {kind: "Definition", offset: 0, path, ...fields});
  await assert.rejects(query({offset: 4}), /character/);
  await assert.rejects(query({offset: 99}), /character/);
  await assert.rejects(query({path: "os/ceiling/main.hirsel"}), /declared/);
  await assert.rejects(query({kind: "References", symbol: " "}), /name/);
  assert.equal(calls.length, 4);
});

test("incomplete symbol answers expose missing members and reject unusable ranges", async () => {
  const {client} = await fixture();
  const question = {kind: "References", path: "os/hub/main.hirsel", symbol: "π"};
  const result = {...answer([member("ws")])[0], resolution: {tag: "Unresolved"},
                  definition: option(null), sites: [], authority: option(null)};
  const lookup = () => queryRevision(client, {call: async () => [result]}, "saved", question);
  assert.equal((await lookup()).members[1].coverage, "unavailable");
  result.sites.push({path: "ws/hub/main.hirsel", start: 3n, end: 4n});
  await assert.rejects(lookup(), /range/);
  result.sites[0].end = 99n;
  await assert.rejects(lookup(), /range/);
});

test("the browser cannot use an installer token, read-only account or shared origin for analysis", () => {
  const token = (aud, sub) => "x." + Buffer.from(JSON.stringify({
    aud, sub, iss: "hirsel-os", exp: Math.floor(Date.now()/1000) + 60,
  })).toString("base64url") + ".x";
  const browser = "https://desk.test";
  const make = (subject, host = "compiler.test", reader = false) => profile(JSON.stringify({
    version: 1, project: "OS", browser,
    codebase: {url: "wss://source.test/hirsel", token: token("codebase", reader ? "reader:user" : "owner")},
    compiler: {url: "wss://" + host + "/hirsel", token: token("compiler", subject)},
  }), browser);
  assert.ok(make("dev").compiler);
  assert.throws(() => make("installer"));
  assert.throws(() => make("dev", "desk.test"));
  assert.throws(() => make("dev", "source.test"));
  assert.throws(() => make("dev", "compiler.test", true));
});

test("a failed agent workspace leaves all sibling inventories complete", async () => {
  const {data, client} = await fixture();
  for (const root of ["dev/agent", "dev/analysis", "dev/codebase", "dev/desktop"]) {
    data.set(root + "/hirsel.lock", await locked(root));
  }
  const responses = [
    [member("ws"), member("ws/hub", "local/hub@1")],
    null,
    [member("ws"), member("ws/lib", "hirsel.ai/analysis@1"),
     member("ws/engine", "hirsel.ai/analysis_engine@1"), member("ws/cli", "local/analysis_cli@1"),
     member("ws/reader", "local/inventory@1"), member("ws/inputs", "local/project_inputs@1"),
     member("ws/place", "local/analysis_place@1")],
    [member("ws"), member("ws/lib", "hirsel.ai/codebase@1"),
     member("ws/place", "local/codebase_place@1"), member("ws/served", "local/codebase_served@1")],
    [member("ws", "local/desktop@1"),
     member("@824d5d896962e61293cae8f05f16106e01997a035622d4f466f833f6cee25465", "hirsel.ai/assets@1")],
  ];
  const compiler = {async call(method, request) {
    const rows = responses.shift();
    if (request.roots.length === 12) throw new Error("Compiler limit reached (wall).");
    return answer(rows);
  }};
  const {members} = await checkRevision(client, compiler, "saved");
  assert.equal(members.length, 30);
  assert.deepEqual(Object.fromEntries(["dev/agent", "dev/analysis", "dev/codebase", "dev/desktop", "os"].map(workspace =>
    [workspace, members.filter(m => m.workspace === workspace && m.coverage === "complete").length])),
    {"dev/agent": 0, "dev/analysis": 7, "dev/codebase": 4, "dev/desktop": 2, os: 2});
  assert.equal(members.filter(m => m.workspace === "dev/agent" && m.coverage === "unavailable").length, 15);
});
