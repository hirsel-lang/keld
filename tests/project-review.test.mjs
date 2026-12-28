import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {sha256, treeDigest} from "../web/lib/digest.js";
import {matchesProposal, parseReview, reviewLink} from "../web/lib/review.js";
import {Codebase} from "../dev/bindings/codebase.js";
import {digest, encoder, guard} from "../dev/bindings/wire.js";

test("the review selects the exact saved tip and proposal with its frozen edition", async () => {
  const change = "request-id-42";
  const tip = {rev: "a".repeat(64), generation: 3};
  const base = {rev: "b".repeat(64), generation: 1};
  const surface = "http://surface.localhost/";
  const link = new URL(reviewLink(surface, {change, tip: {...tip, generation: "3"}, proposal: 7}));
  assert.equal(link.origin + link.pathname, surface);
  const review = parseReview(link.hash);
  assert.deepEqual(review, {change, tip, proposal: 7});
  const row = {change, target: "main", base: guard(base), tip: guard(tip), state: {tag: "Pending"},
    proposer: encoder.encode("Ada"), edition: 29n, root: digest("c".repeat(64))};
  const client = new Codebase({state: () => "open", async read(name, id) {
    assert.equal(name, "read_proposal");
    assert.equal(id, 7n);
    return row;
  }}, "owner", "Mosaic");
  const point = await client.proposal(review.proposal);
  assert.equal(point.edition, 29);
  assert.equal(point.root, "c".repeat(64));
  const selected = {name: review.change, target: "main", tip: review.tip, base, proposal: review.proposal, state: "proposed"};
  assert.ok(matchesProposal(selected, point));
  for (const patch of [{tip: {...tip, generation: 4}}, {id: 8}, {state: "superseded"}]) {
    assert.ok(!matchesProposal(selected, {...point, ...patch}));
  }
  for (const patch of [{edition: null}, {root: new Uint8Array()}]) {
    const saved = {...row};
    Object.assign(row, patch);
    await assert.rejects(client.proposal(review.proposal), {code: "invalid"});
    Object.assign(row, saved);
  }
});

test("the reviewed revision covers the entire tree and the exact Mosaic source", async () => {
  const source = "mosaic/place/mosaic.hirsel";
  const content = path => readFile(new URL("../" + path, import.meta.url), "utf8");
  const entry = async (path, text) => ({path, file: await sha256(Buffer.from(text)), size: Buffer.byteLength(text), kind: "file"});
  const text = await content(source);
  const lock = await entry("hirsel.lock", await content("hirsel.lock"));
  const before = [lock, await entry(source, text)];
  const fixed = text.replace('Invalid("request id")', 'Invalid("A stroke needs a request id.")');
  const after = [lock, await entry(source, fixed)];
  const revision = await treeDigest(after);
  assert.notEqual(await treeDigest(before), revision);
  for (const other of [[], [{...lock, kind: "executable"}], [{...lock, file: "a".repeat(64)}]]) {
    assert.notEqual(await treeDigest([...other, after[1]]), revision);
  }
});
