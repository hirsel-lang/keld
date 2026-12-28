import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {makeClient} from "../dev/web/test/fixture.js";
import {inspectLock} from "./locks.mjs";
import {inspectLock as inspectRemote} from "../dev/bindings/locks.js";
import {checkDraft, checkRevision, offset, queryRevision} from "../dev/bindings/analysis.js";
import {Dev} from "../dev/bindings/dev.js";
import {profile} from "../dev/bindings/profile.js";
import {digest, encoder, hex, option, result} from "../dev/bindings/wire.js";

function layout(bytes) {
  const {dirs, roots} = inspectLock(bytes);
  return {dirs, roots};
}

const bytes = s => encoder.encode(s);
const locked = async path => readFile(new URL("../" + path + "/hirsel.lock", import.meta.url));

test("the compiler receives only the frozen bytes and maps workspace and library identities", async () => {
  const lock = await locked(".");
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
    return {members: [["hub", "keld.hirsel.ai/mosaic@1"]], pins: []};
  }};
  await assert.rejects(inspectRemote(null, bytes("x")), {code: "forbidden"});
  await assert.rejects(inspectRemote(remote, new Uint8Array(245761)), {code: "too_large"});
  assert.equal(calls, 0);
  await assert.rejects(inspectRemote(remote, new Uint8Array(245760), options), {code: "cancelled"});
  await assert.rejects(inspectRemote(remote, bytes("x"), options), {code: "cancelled"});
  assert.equal(calls, 1);
});

test("the Keld lock links its own libraries directly and imports the Lash closure", async () => {
  const lock = await locked(".");
  const keld = layout(lock);
  const rootOf = id => lock.toString().split(`("${id}", LockRow(`)[1].match(/sha256:([0-9a-f]{64})/)[1];
  // The owner test adds a toolchain edge. Dev still needs the same files and pinned frames.
  assert.deepEqual(layout(await readFile(new URL("../hirsel.test.lock", import.meta.url))), keld);
  assert.deepEqual(keld.dirs, [
    "accounts/lib", "accounts/place", "agents/manager", "agents/offers", "agents/session", "bundle",
    "dev/analysis/cli", "dev/analysis/engine", "dev/analysis/lib", "dev/analysis/place", "dev/analysis/reader",
    "dev/codebase/cli", "dev/codebase/lib", "dev/codebase/place", "dev/codebase/served", "dev/desktop/place",
    "mosaic/place", "os/guest", "os/hub", "os/installer", "os/invitations", "owner", "tests/site"
  ]);
  // Every library a manifest pins, and Lash's own libraries, but none that the toolchain supplies.
  const pinned = [];
  for (const dir of [".", ...keld.dirs]) {
    const manifest = await readFile(new URL("../" + dir + "/hirsel.hdata", import.meta.url), "utf8");
    pinned.push(...[...manifest.matchAll(/root: "sha256:([0-9a-f]{64})"/g)].map(m => m[1]));
  }
  assert.ok(pinned.length >= 2);
  for (const root of [...pinned, rootOf("hirsel.ai/mcp@2")]) assert.ok(keld.roots.includes(root), root);
  const h2 = lock.toString().match(/\("(hirsel\.ai\/h2@\d+)", LockRow\(/);
  assert.ok(h2);
  assert.ok(!keld.roots.includes(rootOf(h2[1])));
  assert.throws(() => layout(bytes("// unfinished")), {code: "invalid"});
});

const invitations = "keld.hirsel.ai/invitations@1";
const issuer = "e34465d136afaa3c0b66703e28142328139feb6e74b9c109e479084640305692";
const nested = bytes(`// hirsel.lock: written by hirsel; do not edit.
pkg_v1.Lock(
    packages: [
        ("${invitations}", LockRow(
            kind: Published(
                version: "1.0.0",
                root: "sha256:${issuer}",
                source: Archive("place/library.hpkg"),
            ),
            edges: ["std@1"],
        )),
        ("keld.hirsel.ai/mosaic@1", LockRow(
            kind: Member(
                version: "1.0.0",
                dir: "place",
            ),
            edges: ["${invitations}", "std@1"],
        )),
        ("std@1", LockRow(
            kind: Toolchain,
            edges: [],
        )),
    ],
)
`);

test("a lock's layout survives formatting and rejects malformed graph edges", async () => {
  const lock = new TextDecoder().decode(nested);
  const reformatted = lock.replace(/^ +/gm, "");
  assert.notEqual(reformatted, lock);
  assert.equal(inspectLock(nested).names.get("@" + issuer), invitations);
  assert.deepEqual(layout(bytes(reformatted)), {dirs: ["place"], roots: [issuer]});
  const bad = lock.replace('edges: ["std@1"]', 'edges: ["missing@1"]');
  assert.notEqual(bad, lock);
  assert.throws(() => layout(bytes(bad)), {code: "invalid"});
});

test("a missing dependency row keeps a project from reporting complete coverage", async () => {
  const lock = await locked(".");
  const source = {inspectLock, revision: async () => [{path: "hirsel.lock", file: "lock"}, {path: "hirsel.hdata", file: "manifest"}],
                  file: async key => key === "lock" ? lock : bytes("manifest")};
  const {names, roots} = inspectLock(lock);
  const omit = "@" + roots[0];
  const rows = [...names].filter(([dir]) => dir !== omit).map(([dir, id]) => member(dir, id));
  const report = await checkRevision(source, {call: async () => answer(rows)}, "saved");
  assert.equal(report.members.length, names.size);
  assert.equal(report.members.filter(m => m.coverage === "complete").length, names.size - 1);
  assert.equal(report.members.at(-1).coverage, "unavailable");
  assert.equal(report.members.at(-1).package, omit);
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
    ["mosaic/hirsel.lock", nested],
    ["mosaic/hirsel.hdata", bytes("workspace")],
    ["mosaic/place/hirsel.hdata", bytes("package")],
    ["mosaic/place/main.hirsel", bytes("fn π😀()")],
    ["mosaic/private.key", bytes("unrelated")],
    ["mosaic/ceiling/hirsel.hdata", bytes("ceiling")],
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
const invitationMember = () => member("@" + issuer, invitations);
const answer = members => [{members, compiler_id: "id", revision: "snapshot", target: "test-host", include_tests: true}];

test("saved workspace check preserves inputs and maps diagnostics and safe fixes", async () => {
  const {client, data} = await fixture();
  const compiler = {async call(name, request) {
    assert.equal(name, "analyze");
    assert.deepEqual(request.members.map(m => m.directory), ["ws", "ws/place"]);
    assert.equal(request.members[0].files.length, 1);
    assert.deepEqual(request.members[0].files[0].content, data.get("mosaic/hirsel.hdata"));
    assert.deepEqual(request.members[1].files.map(f => f.path), ["hirsel.hdata", "main.hirsel"]);
    assert.deepEqual(request.queries, [{tag: "Diagnostics"}]);
    const at = {file: "ws/place/main.hirsel", line: 1n, column: 4n, end_line: 1n, end_column: 6n};
    const edits = [{at, text: "name"}];
    const d = {at, rule: "name", message: "Invalid name", declared: option(null), required: option("identifier"),
               related: [{at, role: "use"}],
               fixes: [{applicability: {tag: "Safe"}, edits}, {applicability: {tag: "Maybe"}, edits}]};
    return answer([member("ws"), {...member("ws/place", "keld.hirsel.ai/mosaic@1"), diagnostics: [d], dropped: 1n}, invitationMember()]);
  }};
  const result = await checkRevision(client, compiler, "saved");
  assert.equal(result.rev, "saved");
  assert.equal(result.truncated, true);
  const [d] = result.diagnostics;
  assert.equal(d.path, "mosaic/place/main.hirsel");
  assert.equal(d.start, 3);
  assert.equal(d.end, 9);
  assert.equal(d.fixes.length, 1);
  assert.equal(d.fixes[0].edits[0].replacement, "name");
  assert.equal(d.notes[0].path, d.path);
});

test("a stopped check never reads the next workspace or returns a partial verdict", async () => {
  const {client, data} = await fixture();
  data.set("other/hirsel.lock", nested);
  const progress = [], controller = new AbortController();
  const options = {signal: controller.signal, progress: status => progress.push(status)};
  let calls = 0;
  const compiler = {async call() {
    calls++;
    controller.abort();
    return answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()]);
  }};
  await assert.rejects(checkRevision(client, compiler, "saved", options), {code: "cancelled"});
  assert.deepEqual(progress, [{index: 1, total: 2, workspace: "mosaic"}]);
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
  assert.deepEqual(broken.members.map(m => m.package), ["mosaic/ (workspace)", "keld.hirsel.ai/mosaic@1", invitations, "broken/"]);
  assert.ok(broken.members.every(m => m.coverage === "unavailable"));
  assert.ok(broken.members.some(m => m.reason === "Missing root"));
});

test("a worker refusal retains every declared agent entry and the successful sibling results", async () => {
  const {client, data} = await fixture();
  const lock = await locked(".");
  const declared = inspectLock(lock).names.size;
  data.set("agents/hirsel.lock", lock);
  const compiler = {async call(name, request) {
    if (request.roots.length !== 1) throw new Error("Compiler limit reached (wall).");
    return answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()]);
  }};
  const report = await checkRevision(client, compiler, "saved");
  const unavailable = report.members.filter(row => row.coverage === "unavailable");
  assert.equal(report.members.length, declared + 3);
  assert.equal(report.members.filter(row => row.coverage === "complete").length, 3);
  assert.equal(unavailable.length, declared);
  assert.ok(unavailable.every(row => row.reason === "Compiler limit reached (wall)."));
  const names = new Set(unavailable.map(row => row.package));
  assert.equal(names.size, declared);
  for (const id of ["agents/ (workspace)", "local/agent_manager@1", "local/agent_session@1",
                    "hirsel.ai/lash@2", "hirsel.ai/inference@1", "hirsel.ai/codebase@1", "hirsel.ai/analysis@1"]) assert.ok(names.has(id), id);
  assert.ok(!names.has("std@1") && !names.has("hirsel.ai/analytics@1"));
});

test("input refusal after reading the lock cannot silently erase a member", async () => {
  const {client, data} = await fixture();
  data.set("mosaic/place/main.hirsel", new Uint8Array(1572865));
  let attempts = 0;
  const report = await checkRevision(client, {async call() { attempts++; }}, "saved");
  assert.equal(attempts, 0);
  assert.equal(report.members.length, 3);
  assert.ok(report.members.every(m => m.coverage === "unavailable" && /call limit/.test(m.reason)));
});

test("a complete directory with the wrong identity cannot yield a clean verdict", async () => {
  const {client} = await fixture();
  const report = await checkRevision(client, {call: async () =>
    answer([member("ws"), member("ws/place", "other/hub@1"), invitationMember()])}, "saved");
  assert.equal(report.members.length, 3);
  assert.ok(report.members.every(m => m.coverage === "unavailable" && /identity/.test(m.reason)));
});

test("unexpected and duplicate coverage rows cannot yield a clean verdict", async () => {
  const {client} = await fixture();
  for (const extra of ["ws/outside", "ws/place"]) {
    const report = await checkRevision(client, {call: async () => answer([
      member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember(), member(extra),
    ])}, "saved");
    assert.equal(report.members.length, 3);
    assert.ok(report.members.every(row => row.coverage === "unavailable"));
  }
});

test("symbol queries use the nearest saved lock and preserve native site byte offsets", async () => {
  const {client, data} = await fixture();
  data.set("hirsel.lock", bytes("invalid outer workspace"));
  const path = "mosaic/place/main.hirsel";
  const name = "main.π";
  const calls = [];
  const compiler = {async call(method, request) {
    assert.equal(method, "analyze");
    assert.equal(request.include_tests, true);
    assert.deepEqual(request.changes, []);
    assert.deepEqual(request.roots, [issuer]);
    assert.deepEqual(request.members.map(m => m.directory), ["ws", "ws/place"]);
    calls.push(...request.queries);
    return [{...answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()])[0],
      resolution: {tag: "Resolved"}, definition: option(name),
      sites: [{path: "ws/place/main.hirsel", start: 3n, end: 5n, definition: name},
              {path: "@inert/lib.hirsel", start: 0n, end: 1n, definition: name}],
      authority: option({kinds: ["Clock"], unresolved: option(null)}),
    }];
  }};
  for (const kind of ["Definition", "References", "Dependents", "Authority"]) {
    const report = await queryRevision(client, compiler, "saved", {kind, path, offset: 3, symbol: "  π  ", transitive: true});
    assert.equal(report.rev, "saved");
    assert.equal(report.workspace, "mosaic");
    assert.equal(report.definition, name);
    assert.equal(report.resolution, "Resolved");
    assert.deepEqual(report.authority, {kinds: ["Clock"], unresolved: null});
    assert.deepEqual(report.sites[0], {path, definition: name, start: 3, end: 5, external: false});
    assert.equal(report.sites[1].external, true);
    assert.equal(report.members.length, 3);
  }
  assert.deepEqual(calls, [
    {tag: "Definition", value: {path: "ws/place/main.hirsel", offset: 3n}},
    {tag: "References", value: "π"},
    {tag: "Dependents", value: {name: "π", transitive: true}},
    {tag: "Authority", value: "π"},
  ]);
  const query = fields => queryRevision(client, compiler, "saved", {kind: "Definition", offset: 0, path, ...fields});
  await assert.rejects(query({offset: 4}), /character/);
  await assert.rejects(query({offset: 99}), /character/);
  await assert.rejects(query({path: "mosaic/ceiling/main.hirsel"}), /declared/);
  await assert.rejects(query({kind: "References", symbol: " "}), /name/);
  assert.equal(calls.length, 4);
});

test("incomplete symbol answers expose missing members and reject unusable ranges", async () => {
  const {client} = await fixture();
  const question = {kind: "References", path: "mosaic/place/main.hirsel", symbol: "π"};
  const result = {...answer([member("ws")])[0], resolution: {tag: "Unresolved"},
                  definition: option(null), sites: [], authority: option(null)};
  const lookup = () => queryRevision(client, {call: async () => [result]}, "saved", question);
  assert.equal((await lookup()).members[1].coverage, "unavailable");
  result.sites.push({path: "ws/place/main.hirsel", start: 3n, end: 4n});
  await assert.rejects(lookup(), /range/);
  result.sites[0].end = 99n;
  await assert.rejects(lookup(), /range/);
});

test("the browser cannot use an installer token, read-only account or shared origin for analysis", () => {
  const token = (aud, sub) => "x." + Buffer.from(JSON.stringify({
    aud, sub, iss: "keld", exp: Math.floor(Date.now()/1000) + 60,
  })).toString("base64url") + ".x";
  const browser = "https://desk.test";
  const make = (subject, host = "compiler.test", reader = false) => profile(JSON.stringify({
    version: 1, project: "Keld", browser,
    codebase: {url: "wss://source.test/hirsel", token: token("codebase", reader ? "reader:user" : "owner")},
    compiler: {url: "wss://" + host + "/hirsel", token: token("compiler", subject)},
  }), browser);
  assert.ok(make("dev").compiler);
  assert.throws(() => make("installer"));
  assert.throws(() => make("dev", "desk.test"));
  assert.throws(() => make("dev", "source.test"));
  assert.throws(() => make("dev", "compiler.test", true));
});

test("a failed Keld workspace leaves both sibling inventories complete", async () => {
  const {data, client} = await fixture();
  const lock = await locked(".");
  const {names, roots} = inspectLock(lock);
  data.set("hirsel.lock", lock);
  data.set("other/hirsel.lock", nested);
  const compiler = {async call(method, request) {
    if (request.roots.length === roots.length) throw new Error("Compiler limit reached (wall).");
    assert.deepEqual(request.roots, [issuer]);
    return answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()]);
  }};
  const {members} = await checkRevision(client, compiler, "saved");
  assert.equal(members.length, names.size + 6);
  assert.equal(members.filter(m => m.workspace === "." && m.coverage === "unavailable").length, names.size);
  assert.equal(members.filter(m => m.workspace === "mosaic" && m.coverage === "complete").length, 3);
  assert.equal(members.filter(m => m.workspace === "other" && m.coverage === "complete").length, 3);
});

test("a draft check applies unsaved puts and deletions over the saved snapshot and maps ranges onto the edited bytes", async () => {
  const {client, data} = await fixture();
  data.set("mosaic/place/old.hirsel", bytes("fn old()"));
  data.set("other/hirsel.lock", nested);
  const edited = bytes("// 😀\nfn x()");
  const added = bytes("fn new()");
  const requests = [];
  const compiler = {async call(name, request) {
    assert.equal(name, "analyze");
    requests.push(request);
    const at = {file: "ws/place/main.hirsel", line: 2n, column: 4n, end_line: 2n, end_column: 5n};
    const d = {at, rule: "name", message: "Invalid name", declared: option(null), required: option(null),
               related: [], fixes: [{applicability: {tag: "Safe"}, edits: [{at, text: "y"}]}]};
    return answer([member("ws"), {...member("ws/place", "keld.hirsel.ai/mosaic@1"), diagnostics: [d]}, invitationMember()]);
  }};
  const result = await checkDraft(client, compiler, "saved", [
    {path: "mosaic/place/main.hirsel", kind: "file", bytes: edited},
    {path: "mosaic/place/new.hirsel", kind: "executable", bytes: added},
    {path: "mosaic/place/old.hirsel", delete: true},
    {path: "mosaic/README.md", kind: "file", bytes: bytes("ignored")},
  ]);
  assert.equal(requests.length, 1, "the untouched workspace is not checked");
  const [request] = requests;
  assert.deepEqual(request.members[1].files.map(f => [f.path, new TextDecoder().decode(f.content)]),
                   [["hirsel.hdata", "package"], ["main.hirsel", "fn π😀()"], ["old.hirsel", "fn old()"]]);
  assert.deepEqual(request.changes, [
    {tag: "Put", value: {directory: "ws/place", file: {path: "main.hirsel", content: edited}}},
    {tag: "Put", value: {directory: "ws/place", file: {path: "new.hirsel", content: added}}},
    {tag: "Delete", value: {directory: "ws/place", path: "old.hirsel"}},
  ]);
  assert.deepEqual(request.queries, [{tag: "Diagnostics"}]);
  assert.equal(result.rev, "saved");
  assert.deepEqual(result.members.map(m => [m.workspace, m.coverage]), Array(3).fill(["mosaic", "complete"]));
  const [d] = result.diagnostics;
  // Line 2, columns 4..5 of the edited text, not of the saved one.
  assert.deepEqual([d.path, d.start, d.end], ["mosaic/place/main.hirsel", 11, 12]);
  assert.deepEqual([d.fixes[0].edits[0].start, d.fixes[0].edits[0].end], [11, 12]);
});

test("draft bytes are pinned before reads and a broken sibling stays visible without a saved fallback", async () => {
  const {client, data} = await fixture();
  data.set("broken/hirsel.lock", bytes("invalid"));
  const edits = bytes("fn selected()");
  const calls = [];
  const checking = checkDraft(client, {async call(name, request) {
    calls.push(request.changes);
    return answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()]);
  }}, "saved", [
    {path: "mosaic/place/main.hirsel", kind: "file", bytes: edits},
    {path: "broken/main.hirsel", kind: "file", bytes: bytes("fn broken()")},
  ]);
  edits.fill(0);
  const report = await checking;
  assert.deepEqual(calls, [[{tag: "Put", value: {directory: "ws/place", file: {path: "main.hirsel", content: bytes("fn selected()")}}}]]);
  assert.deepEqual(report.members.map(m => m.coverage), ["complete", "complete", "complete", "unavailable"]);
});

test("a draft the saved inventory cannot answer is refused before the compiler sees it", async () => {
  const {client, data} = await fixture();
  data.set("mosaic/stray.hirsel", bytes("fn stray()"));
  let calls = 0;
  const compiler = {async call() { calls++; return answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()]); }};
  const put = (path, extra) => ({path, kind: "file", bytes: bytes("fn x()"), ...extra});
  const refusals = [
    [[put("mosaic/hirsel.lock")], /lock/],
    [[put("mosaic/place/main.hirsel"), put("mosaic/hirsel.test.lock")], /lock/],
    [[{path: "hirsel.test.lock", delete: true}, put("mosaic/place/main.hirsel")], /lock/],
    [[put("mosaic/place/hirsel.hdata")], /manifests/],
    [[{path: "mosaic/hirsel.hdata", delete: true}], /manifests/],
    [[put("fresh/hirsel.lock")], /lock/],
    [[put("mosaic/stray.hirsel")], /declared member/],
    [[put("elsewhere/a.hirsel")], /declared member/],
    [[{path: "mosaic/place/gone.hirsel", delete: true}], /saved revision/],
    [[put("mosaic/place/main.hirsel", {kind: "symlink"})], /symbolic/],
    [[put("mosaic/place/main.hirsel", {bytes: "fn x()"})], /bytes/],
    [[put("mosaic/place/../x.hirsel")], /Invalid draft path/],
    [[put("mosaic/place/a\\b.hirsel")], /Invalid draft path/],
    [[put("mosaic/place/x.hirsel", {bytes: new Uint8Array(1572865)})], /call limit/],
    [[put("mosaic/place/main.hirsel"), put("mosaic/place/main.hirsel")], /twice/],
    [[put("mosaic/notes.md"), put("mosaic/private.key")], /no Hirsel source/],
    [[], /no Hirsel source/],
  ];
  for (const [writes, reason] of refusals) {
    await assert.rejects(checkDraft(client, compiler, "saved", writes), reason, JSON.stringify(writes.map(w => w.path)));
  }
  assert.equal(calls, 0);
  await assert.rejects(checkDraft(client, null, "saved", [put("mosaic/place/main.hirsel")]), {code: "forbidden"});
});

test("Dev advertises draft checks only with a compiler and never writes to the Codebase", async () => {
  const {client} = await fixture();
  const wire = {state: () => "open", async call(name) { throw new Error("unexpected Codebase call " + name); },
                async close() {}};
  const compiler = {async call(name, request) {
    if (name === "inspect_lock") return {members: [["place", "keld.hirsel.ai/mosaic@1"]], pins: [[issuer, invitations]]};
    assert.equal(request.changes.length, 1);
    return answer([member("ws"), member("ws/place", "keld.hirsel.ai/mosaic@1"), invitationMember()]);
  }};
  const dev = Object.assign(new Dev(wire, "owner", "Dev", compiler), {revision: client.revision, file: client.file});
  assert.ok((await dev.session()).operations.includes("compiler.draft"));
  assert.ok(!(await new Dev(wire, "owner", "Dev").session()).operations.includes("compiler.draft"));
  const report = await dev.checkDraft("saved", [{path: "mosaic/place/main.hirsel", kind: "file", bytes: bytes("fn y()")}]);
  assert.deepEqual(report, {rev: "saved", truncated: false, diagnostics: [], workspaces: [
    {workspace: "mosaic", lock: "mosaic/hirsel.lock", snapshot: "snapshot", compiler: "id", target: "test-host"},
  ], members: [
    {workspace: "mosaic", package: "mosaic/ (workspace)", coverage: "complete", reason: undefined},
    {workspace: "mosaic", package: "keld.hirsel.ai/mosaic@1", coverage: "complete", reason: undefined},
    {workspace: "mosaic", package: invitations, coverage: "complete", reason: undefined},
  ]});
});

test("Dev reopens the reviewed files and pins on eviction while another change advances", async () => {
  const {cb} = makeClient({files: {
    "hirsel.hdata": "notes", "hirsel.lock": "formatter 1.2", "notes.hirsel": "fn notes() {}",
    "tests.hirsel": "@test fn check() {}", "icon.png": Uint8Array.of(0, 1),
  }});
  cb.openChange("notes-42");
  cb.openChange("notes-43");
  const reviewed = cb.foreignWrite("notes-42", [{path: "hirsel.lock", bytes: "formatter 1.3 + helper"}]);
  const wire = {
    state: () => "open",
    async read(name, request) {
      if (name === "read_tree") {
        const entries = cb.entries(hex(request.rev)).map(e => ({
          path: e.path, file: digest(e.file), kind: {tag: "Regular"}, size: BigInt(e.size),
        }));
        return {entries: entries.reverse(), next: option(null)};
      }
      if (name === "read_file") return {size: BigInt(cb.blobs.get(hex(request)).length)};
      assert.equal(name, "read_part");
      return cb.blobs.get(hex(request.file));
    },
  };
  const old = "1".repeat(64), upgrade = "2".repeat(64), helper = "3".repeat(64);
  const inspected = [], sent = [];
  let evictions = 1;
  const compiler = {async call(name, request) {
    if (name === "inspect_lock") {
      const lock = new TextDecoder().decode(request.content);
      inspected.push(lock);
      const pins = lock === "formatter 1.2" ? [[old, "fmt@1"]] : [[helper, "helper@1"], [upgrade, "fmt@1"]];
      return {members: [[".", "notes@1"]], pins};
    }
    assert.equal(name, "analyze");
    sent.push(structuredClone(request));
    if (evictions-- > 0) {
      cb.foreignWrite("notes-43", [{path: "notes.hirsel", bytes: "fn later() {}"}]);
      return result({tag: "Returned", value: {tag: "Error", value: {tag: "Evicted"}}});
    }
    const pins = request.roots.map(root => member("@" + root, root === helper ? "helper@1" : "fmt@1"));
    return answer([member("ws", "notes@1"), ...pins]);
  }};
  const dev = new Dev(wire, "owner", "Notes", compiler);
  const report = await dev.check(reviewed.rev);
  assert.equal(report.rev, reviewed.rev);
  assert.deepEqual(report.members.map(row => row.coverage), ["complete", "complete", "complete"]);
  assert.deepEqual(report.workspaces, [{workspace: ".", lock: cb.entries(reviewed.rev).find(e => e.path === "hirsel.lock").file,
    compiler: "id", target: "test-host", snapshot: "snapshot"}]);
  assert.deepEqual(inspected, ["formatter 1.3 + helper"]);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[0].roots, [upgrade, helper]);
  assert.equal(sent[0].include_tests, true);
  assert.deepEqual(sent[0].changes, []);
  const files = request => Object.fromEntries(request.members[0].files.map(f => [f.path, f.content]));
  assert.deepEqual(files(sent[0]), {"hirsel.hdata": bytes("notes"), "notes.hirsel": bytes("fn notes() {}"),
    "tests.hirsel": bytes("@test fn check() {}")});
  const other = await dev.check(cb.changes.get("notes-43").tip.rev);
  assert.notEqual(other.rev, reviewed.rev);
  assert.deepEqual(sent[2].roots, [old]);
  assert.deepEqual(files(sent[2])["notes.hirsel"], bytes("fn later() {}"));
  evictions = 2;
  const refused = await dev.check(reviewed.rev);
  assert.equal(sent.length, 5);
  assert.deepEqual(refused.workspaces, []);
  assert.deepEqual(refused.members.map(m => m.coverage), ["unavailable", "unavailable", "unavailable"]);
});

test("incomplete or duplicate lock scope cannot become a successful workspace check", async () => {
  const root = "a".repeat(64), pkg = [".", "notes@1"], pin = [root, "helper@1"];
  for (const [members, pins] of [[[], []], [[pkg, pkg], []], [[pkg], [pin, pin]]]) {
    const compiler = {async call() { return {members, pins}; }};
    await assert.rejects(inspectRemote(compiler, bytes("lock")), {code: "invalid"});
  }
});
