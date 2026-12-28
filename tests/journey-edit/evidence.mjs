import assert from "node:assert/strict";
import {createHash} from "node:crypto";

export const model = "local/keld-edit";
export const source = "mosaic/place/mosaic.hirsel";
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const refText = point => point.rev + ":" + point.generation;
export const prompt = (tool, args) => "Call " + tool + " once with " + JSON.stringify(args);

export function installation(input) {
  const {seed, accounts, conversation, inbox, surface, reader} = input;
  assert.equal(input.fixture, model);
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
  const sites = [accounts, conversation, inbox, surface, reader];
  for (const site of sites) {
    const url = new URL(site);
    assert.ok(url.protocol === "https:" || (url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname === "127.0.0.1")));
    assert.ok(url.port !== "0");
    assert.equal(url.origin + "/", site);
  }
  assert.equal(new Set(sites).size, sites.length);
  assert.deepEqual(Object.keys(input).sort(), ["accounts", "conversation", "fixture", "inbox",
    "reader", "seed", "surface"]);
  return {accounts, conversation, inbox, surface, reader, agent: "edit-" + seed, change: "request-id-" + seed};
}

export function selection(link, surface, change, tip, id) {
  assert.ok(Number.isSafeInteger(id) && id >= 0);
  const url = new URL(link);
  assert.equal(url.origin + url.pathname + url.search, surface);
  assert.ok(!url.username && !url.password && url.hash.startsWith("#review="));
  assert.deepEqual(JSON.parse(decodeURIComponent(url.hash.slice(8))), {
    change, tip: {rev: tip.rev, generation: String(tip.generation)}, proposal: id,
  });
  return url.hash;
}

export function frozenProposal(row, point) {
  const {edition, root, ...fields} = point;
  assert.deepEqual(fields, row);
  assert.ok(Number.isSafeInteger(edition) && edition >= 0);
  assert.match(root, /^[0-9a-f]{64}$/);
  return {id: row.id, edition, root};
}

export function readTurn({status, entries}, index, tool, args) {
  assert.equal(status.model, model);
  assert.equal(status.waiting, 0n);
  assert.equal(status.active.tag, "None");
  assert.equal(status.scope.tag, "Some");
  assert.equal(status.scope.value.tag, "Propose");
  assert.equal(status.last.tag, "Some");
  const [run, phase] = status.last.value;
  assert.equal(run, BigInt(index));
  assert.equal(phase.tag, "Finished");
  const budget = index === 0;
  assert.equal(phase.value.tag, budget ? "Stopped" : "Answered");
  if (budget) assert.equal(phase.value.value, "model failed");
  const visible = entries.filter(e => !["Note", "System"].includes(e.tag));
  assert.deepEqual(visible.map(e => e.tag), ["User", "Assistant", "ToolResult", ...(budget ? [] : ["Assistant"])]);
  assert.equal(visible[0].value, prompt(tool, args));
  const {calls} = visible[1].value;
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.match(call.id, /^local-[0-9]+$/);
  assert.equal(call.name, tool);
  assert.equal(call.args.tag, "Inline");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(call.args.value)), args);
  const [id, outcome, shown] = visible[2].values;
  assert.equal(id, call.id);
  assert.equal(shown.error, false);
  assert.equal(outcome.tag, "Returned");
  assert.equal(outcome.value.tag, "Inline");
  if (!budget) {
    assert.deepEqual(visible[3].value.calls, []);
    assert.equal(visible[3].value.text, "Tool completed once.");
  }
  return new TextDecoder("utf-8", {fatal: true}).decode(outcome.value.value);
}

export function checkAnalysis(raw, brokenLine, issuer) {
  const result = JSON.parse(raw);
  assert.deepEqual(Object.keys(result), ["Ok"]);
  assert.equal(result.Ok.length, 1);
  const [answer] = result.Ok;
  assert.equal(answer.include_tests, true);
  assert.match(answer.compiler_id, /\S/);
  assert.match(answer.target, /\S/);
  assert.match(answer.revision, /^[0-9a-f]{64}$/);
  assert.match(issuer, /^[0-9a-f]{64}$/);
  const pin = "@" + issuer;
  assert.deepEqual(answer.members.map(m => m.directory).sort(), [pin, "ws", "ws/place"]);
  assert.equal(answer.members.find(m => m.directory === pin).identity, "keld.hirsel.ai/invitations@1");
  assert.equal(answer.members.find(m => m.directory === "ws").identity, "");
  const place = answer.members.find(m => m.directory === "ws/place");
  assert.equal(place.identity, "keld.hirsel.ai/mosaic@1");
  for (const m of answer.members) {
    assert.equal(m.dropped, "0");
    assert.equal(m.coverage, "Complete");
    if (m !== place || !brokenLine) assert.deepEqual(m.diagnostics, []);
  }
  if (brokenLine) {
    assert.ok(place.diagnostics.some(d => d.at.line === String(brokenLine)));
    for (const d of place.diagnostics) {
      assert.ok(d.rule && d.message);
      assert.match(d.at.line, /^[1-9][0-9]*$/);
      assert.match(d.at.file, /(^|\/)mosaic\.hirsel$/);
    }
  }
  return {compiler: answer.compiler_id, target: answer.target, snapshot: answer.revision};
}

export function verifyRevision(before, after, expected) {
  const file = before.entries.find(e => e.path === source);
  assert.equal(file.kind, "file");
  assert.equal(file.file, digest(before.text));
  assert.deepEqual(after.entries, before.entries.map(e => e.path === source ?
    {...e, file: digest(expected), size: Buffer.byteLength(expected)} : e));
  assert.equal(after.text, expected);
}
