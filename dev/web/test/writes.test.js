import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../workspace.js";
import { makeClient } from "./fixture.js";

async function project(t) {
  const {client, cb} = makeClient({files: {"a": "original\n", "b": "unchanged\n"}});
  cb.openChange("one");
  cb.openChange("two");
  const ws = new Workspace(client);
  t.after(() => ws.dispose());
  await ws.boot();
  await ws.openChange("one");
  await ws.openFile("a");
  ws.edit("a", "saved\n");
  return {client, cb, ws};
}

test("two simultaneous saves send one captured tree and keep later typing unsaved", async t => {
  const {ws, cb} = await project(t);
  const first = ws.save(), second = ws.save();
  ws.edit("a", "another edit\n");
  await Promise.all([first, second]);
  assert.equal(cb.calls.filter(([name]) => name === "write").length, 1);
  assert.equal(cb.text(cb.changes.get("one").tip.rev, "a"), "saved\n");
  assert.deepEqual(ws.dirtyPaths(), ["a"]);
  assert.equal(ws.state.open.buffers.get("a").text, "another edit\n");
  await ws.save();
  assert.equal(cb.text(cb.changes.get("one").tip.rev, "a"), "another edit\n");
  assert.deepEqual(ws.dirtyPaths(), []);
});

test("abandoning a change while hashing never writes into the next change", async t => {
  const {ws, cb} = await project(t);
  const write = ws.save();
  await ws.openChange("two");
  await write;
  assert.equal(cb.writes, 0);
  assert.equal(ws.state.open.write, null);
  assert.equal(ws.state.open.lastSave, null);
});

test("a save receipt confirms exactly one generation as well as the content", async t => {
  const {ws, client} = await project(t);
  const write = client.write;
  client.write = async args => {
    const saved = await write(args);
    saved.tip.generation += 2;
    return saved;
  };
  await ws.save();
  assert.equal(ws.state.open.write?.status, "mismatch");
  assert.equal(ws.state.open.lastSave, null);
  assert.deepEqual(ws.dirtyPaths(), ["a"]);
});

test("an unavailable point read cannot resend a write or resolve its outcome", async t => {
  const {ws, cb, client} = await project(t);
  cb.faults.write = [new TypeError("disconnected")];
  await ws.save();
  const request = ws.state.open.write.request;
  client.change = async name => {
    assert.equal(name, "one");
    throw {code: "missing", message: "No current tip"};
  };
  await ws.reconcileWrite();
  assert.equal(ws.state.open.write?.status, "unknown");
  assert.strictEqual(ws.state.open.write.request, request);
  assert.equal(cb.calls.filter(([name]) => name === "write").length, 1);
  assert.equal(cb.writes, 0);
});

test("equal content at a later generation cannot confirm an earlier lost write", async t => {
  const {ws, cb} = await project(t);
  cb.faults.write = ["apply-then-lose"];
  await ws.save();
  cb.foreignWrite("one", [{path: "a", bytes: "other\n"}]);
  const later = cb.foreignWrite("one", [{path: "a", bytes: "saved\n"}]);
  await ws.reconcileWrite();
  assert.equal(ws.state.open.lastSave, null);
  assert.equal(ws.state.open.recovery?.status, "ready");
  assert.deepEqual(ws.state.open.recovery.theirs, later);
  assert.equal(cb.writes, 1);
});

test("a lost write cannot be retried on a change opened while reconciling", async t => {
  const {ws, cb, client} = await project(t);
  cb.faults.write = [new TypeError("disconnected")];
  await ws.save();
  const current = cb.changes.get("one");
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  client.changes = async () => { await wait; return [current]; };
  client.change = async () => { await wait; return current; };
  const retry = ws.reconcileWrite();
  await ws.openChange("two");
  release();
  await retry;
  assert.equal(cb.writes, 0);
  assert.equal(ws.state.open.write, null);
  assert.equal(ws.state.open.name, "two");
});

test("failed recovery leaves all old buffers and the original base intact for a retry", async t => {
  const {ws, cb} = await project(t);
  const o = ws.state.open, before = o.pinned, tree = o.tree;
  const next = cb.foreignWrite("one", [{path: "b", bytes: "different\n"}]);
  await ws.startRecovery({kind: "tip", theirs: next});
  ws.cache.clear();
  cb.faults.file = [new TypeError("offline")];
  await ws.applyRecovery();
  assert.strictEqual(o.tree, tree);
  assert.deepEqual(o.pinned, before);
  assert.deepEqual(ws.dirtyPaths(), ["a"]);
  assert.equal(o.buffers.get("a").text, "saved\n");
  assert.equal(o.recovery?.status, "ready");
  assert.match(o.recovery.error.message, /offline/);
  const newer = cb.foreignWrite("one", [{path: "b", bytes: "newer\n"}]);
  await ws.applyRecovery();
  assert.equal(o.recovery, null);
  assert.deepEqual(o.pinned, next);
  assert.deepEqual(o.moved, newer);
  assert.equal(o.buffers.get("a").text, "saved\n");
  assert.equal(cb.writes, 0);
});
