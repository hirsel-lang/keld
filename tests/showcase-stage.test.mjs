import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {sha256, treeDigest} from "../web/lib/digest.js";
import {reviewLink} from "../web/lib/review.js";
import {checkAnalysis, frozenProposal, installation, prompt, readTurn, selection, source, verifyRevision} from "./journey-edit/evidence.mjs";

const sites = {
  fixture: "local/keld-edit", seed: 42, accounts: "http://accounts.localhost/",
  inbox: "http://inbox.localhost/", surface: "http://surface.localhost/",
  conversation: "http://conversation.localhost/", reader: "http://reader.localhost/",
};
const edit = (args, input = "") => spawnSync(process.execPath, ["tests/essentials.live.mjs", ...args], {
  cwd: new URL("../", import.meta.url), input, encoding: "utf8", timeout: 5000,
});

test("missing installations remain unavailable and stage cannot generate a site", () => {
  for (const input of ["", "unavailable\n"]) {
    const run = edit([], input);
    assert.equal(run.status, 2, run.stderr);
    assert.equal(run.stdout, "unavailable\n");
  }
  assert.equal(edit(["stage"]).status, 1);
  assert.equal(installation(sites).agent, "edit-42");
  for (const field of [{reader: undefined}, {fixture: "another/model"}, {accounts: sites.inbox},
    {conversation: "https://agent.example/?token=do-not-log"}, {seed: -1}, {admin: "do-not-log"}]) {
    const run = edit(["source"], JSON.stringify({...sites, ...field}) + "\n");
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "failed\n");
    assert.equal(run.stderr, "edit failed at installed-input\n");
  }
});

test("a review must match the installed site, exact guard, proposal and frozen edition", () => {
  const change = "request-id-42";
  const tip = {rev: "a".repeat(64), generation: 3};
  const link = reviewLink(sites.surface, {change, tip: {...tip, generation: "3"}, proposal: 7});
  const check = (url, guard, id) => selection(url, sites.surface, change, guard, id);
  assert.equal(check(link, tip, 7), new URL(link).hash);
  assert.throws(() => check(link, {...tip, generation: 4}, 7));
  assert.throws(() => check(link, tip, 8));
  assert.throws(() => check(link.replace(sites.surface, sites.reader), tip, 7));
  const row = {id: 7, change, tip, state: "pending"};
  const root = "c".repeat(64);
  const point = {...row, edition: 29, root};
  assert.deepEqual(frozenProposal(row, point), {id: 7, edition: 29, root});
  for (const field of [{edition: null}, {root: ""}, {tip: {...tip, generation: 4}}, {state: "superseded"}]) {
    assert.throws(() => frozenProposal(row, {...point, ...field}));
  }
});

test("only one matching tool result can precede exhaustion or a final answer", () => {
  const args = {target: "main"};
  const inline = text => ({tag: "Inline", value: new TextEncoder().encode(text)});
  const call = {name: "read_head", id: "local-1", args: inline('{"target":"main"}')};
  const user = {tag: "User", value: prompt(call.name, args)};
  const request = {tag: "Assistant", value: {calls: [call]}};
  const result = {tag: "ToolResult", values: [call.id, {tag: "Returned", value: inline("tip")}, {error: false}]};
  const answer = {tag: "Assistant", value: {calls: [], text: "Tool completed once."}};
  const some = value => ({tag: "Some", value});
  for (const index of [0, 1]) {
    const finish = index ? {tag: "Answered"} : {tag: "Stopped", value: "model failed"};
    const status = {model: sites.fixture, waiting: 0n, active: {tag: "None"}, scope: some({tag: "Propose"}),
      last: some([BigInt(index), {tag: "Finished", value: finish}])};
    const check = entries => readTurn({entries, status}, index, call.name, args);
    const entries = [user, request, result, ...(index ? [answer] : [])];
    assert.equal(check(entries), "tip");
    assert.throws(() => check([user, request, result, ...entries.slice(1)]));
    for (const corrupt of [
      log => log[1].value.calls.push(call),
      log => { log[1].value.calls[0].args = inline("{}"); },
      log => { log[2].values[0] = "local-9"; },
      log => { log[2].values[2].error = true; },
    ]) {
      const bad = structuredClone(entries);
      corrupt(bad);
      assert.throws(() => check(bad));
    }
  }
});

test("a truncated report, another package or unrelated diagnostics cannot explain a broken edit", () => {
  const member = (directory, identity) => ({directory, identity, coverage: "Complete", dropped: "0", diagnostics: []});
  const names = new Map([["ws", ""], ["ws/mosaic/place", "keld.hirsel.ai/mosaic@1"], ["ws/os/invitations", "keld.hirsel.ai/invitations@1"]]);
  const good = {include_tests: true, compiler_id: "kit", target: "test", revision: "b".repeat(64),
    members: [...names].map(row => member(...row))};
  const check = (row, broken) => checkAnalysis(JSON.stringify({Ok: [row]}), broken, names);
  assert.equal(check(good, false).snapshot, good.revision);
  assert.throws(() => check(good, 12));
  assert.throws(() => check({...good, members: good.members.slice(0, 2)}, false));
  for (const patch of [{identity: "other/issuer@1"}, {directory: "ws/invitations"}, {coverage: "Partial"}]) {
    const wrong = structuredClone(good);
    Object.assign(wrong.members[2], patch);
    assert.throws(() => check(wrong, false));
  }
  for (const field of [{identity: "local/other@1"}, {coverage: "Partial"}, {dropped: "1"}, {directory: "ws"}]) {
    const row = structuredClone(good);
    Object.assign(row.members[1], field);
    assert.throws(() => check(row, false));
  }
  const dirty = structuredClone(good);
  const diagnostic = {rule: "LANG-11", at: {file: "ws/mosaic/place/mosaic.hirsel", line: "12"}, message: "expected String"};
  dirty.members[1].diagnostics.push(diagnostic);
  assert.throws(() => check(dirty, false));
  assert.equal(check(dirty, 12).compiler, "kit");
  assert.throws(() => check(dirty, 13));
  diagnostic.at.file = "ws/mosaic/place/agent.hirsel";
  assert.throws(() => check(dirty, 12));
});

test("readback covers the entire tree and the exact installed Mosaic source", async () => {
  const content = path => readFile(new URL("../" + path, import.meta.url), "utf8");
  const entry = async (path, text) => ({path, file: await sha256(Buffer.from(text)), size: Buffer.byteLength(text), kind: "file"});
  const text = await content(source);
  const lock = await entry("hirsel.lock", await content("hirsel.lock"));
  const before = {text, entries: [lock, await entry(source, text)]};
  const fixed = text.replace('Invalid("request id")', 'Invalid("A stroke needs a request id.")');
  const after = {text: fixed, entries: [lock, await entry(source, fixed)]};
  assert.notEqual(await treeDigest(before.entries), await treeDigest(after.entries));
  verifyRevision(before, after, fixed);
  assert.throws(() => verifyRevision(before, {...after, text}, fixed));
  for (const other of [[], [{...lock, kind: "executable"}], [{...lock, file: "a".repeat(64)}]]) {
    assert.throws(() => verifyRevision(before, {...after, entries: [...other, after.entries[1]]}, fixed));
  }
});
