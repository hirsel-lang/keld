import {test} from "node:test";
import assert from "node:assert/strict";
import {problem} from "../web/pages/lib/wire.js";
import {setImmediate as settle} from "node:timers/promises";
import {board as openBoard} from "../web/pages/mosaic/entry.js";
import {CELLS, Session, rewind} from "../web/pages/mosaic/model.js";

const pixel = {at: 0, from: 0, to: 4};
const some = value => ({tag: "Some", value});
const none = {tag: "None"};
const applied = version => ({tag: "Applied", value: {stroke: version - 1n, version}});
const board = (version, colour = 0) => ({version, cells: new Uint8Array(CELLS).fill(colour, 0, 1)});
function row(version, request, pixels, undoes = none) {
  return {version, device: "tablet", request, pixels, undoes, undone_by: none};
}

function event(session, when) {
  return new Promise(resolve => {
    const stop = session.subscribe(e => {
      if (when(e)) { stop(); resolve(e); }
    });
  });
}

const lost = () => { throw problem("unknown_outcome", "Confirmation was lost."); };

test("a board update cannot confirm a lost stroke and a retry recovers the identical request", async () => {
  const sent = [];
  let push;
  const session = await new Session({
    watchBoard(next) { push = next; next(board(0n)); return () => {}; },
    async stroke(args) {
      sent.push(structuredClone(args));
      if (sent.length > 1) return applied(1n);
      await push(board(1n, 4));
      return lost();
    },
    close() {},
  }, {device: "tablet"}).open();
  const warning = event(session, e => e.type === "notice");
  session.paint([pixel]);
  assert.match((await warning).text, /unconfirmed/i);
  assert.equal(session.version, 1);
  assert.equal(session.pending(), 1);
  assert.equal(session.undoLast(), false);
  session.device = "renamed";
  const recovered = event(session, () => !session.pending());
  session.retry();
  await recovered;
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(session.mine, [0]);
  assert.equal(session.display()[0], 4);
  await session.close();
});

test("a lost undo leaves the write unconfirmed", async () => {
  let push, request;
  const session = await new Session({
    watchBoard(next) { push = next; next(board(0n)); return () => {}; },
    async stroke(args) { request = args.request; await push(board(1n, 4)); return applied(1n); },
    async history() { return [row(1n, request, [pixel])]; },
    undo: async () => lost(),
    close() {},
  }).open();
  session.paint([pixel]);
  await settle();
  const warning = event(session, e => e.type === "notice");
  assert.ok(session.undoLast());
  assert.match((await warning).text, /unconfirmed/i);
  assert.equal(session.pending(), 1);
  assert.deepEqual(session.redos, []);
  assert.equal(session.display()[0], 4);
  await session.close();
});

test("owner replay crosses page boundaries and an undo before the reply retires the original", async () => {
  let push, finish, submitted;
  const source = {
    watchBoard(next) { push = next; next(board(0n)); return () => {}; },
    stroke(args) { submitted = args; return new Promise(resolve => { finish = resolve; }); },
    undo() { assert.fail("stroke was already undone"); },
    history(before) {
      if (before === 2n) return [row(2n, new Uint8Array(16), [{at: 0, from: 4, to: 0}], some(0n))];
      assert.equal(before, 1n);
      return [{...row(1n, submitted.request, [pixel]), undone_by: some(1n)}];
    },
    close() {},
  };
  const session = await new Session(source).open();
  session.paint([pixel]);
  await push(board(2n));
  finish(applied(1n));
  await settle();
  assert.equal(session.undoLast(), false);
  assert.equal(session.display()[0], 0);
  assert.equal(rewind(session.cells, 2, session.strokes, 1)[0], 4);
  assert.equal(rewind(session.cells, 2, session.strokes, 0)[0], 0);
  await session.close();
});

test("a stale stroke keeps a competing colour and gives the remaining cells a fresh request", async () => {
  const calls = [];
  const session = await new Session({
    watchBoard(next) { next(board(0n)); return () => {}; },
    async stroke(args) {
      calls.push(args);
      if (calls.length === 1) return {tag: "Clashed", value: {version: 1n, cells: [1]}};
      return applied(2n);
    },
    undo() {}, close() {},
  }).open();
  session.paint([pixel, {...pixel, at: 1}]);
  await settle();
  assert.deepEqual(calls[1].pixels, [pixel]);
  assert.notDeepEqual(calls[1].request, calls[0].request);
  assert.deepEqual(session.mine, [1]);
  await session.close();
});

test("read-only Mosaic keys cannot queue edits, and sketch and undo are independent", async () => {
  const calls = [];
  const allowed = new Set(["mosaic/history"]);
  const keld = {
    opens: (app, entry) => app === "mosaic" && allowed.has(entry),
    async open(name) {
      calls.push(name);
      return {
        follow(entry, _, next) { next(board(0n)); return () => {}; },
        call(entry) { calls.push(entry); return applied(1n); },
        close() {},
      };
    },
  };
  await assert.rejects(openBoard(keld), {code: "forbidden"});
  assert.deepEqual(calls, []);

  allowed.add("mosaic/board");
  const reader = await new Session(await openBoard(keld)).open();
  assert.ok(reader.hasHistory && !reader.canDraw && !reader.canUndo);
  reader.paint([pixel]);
  assert.equal(reader.pending(), 0);
  assert.deepEqual(calls, ["mosaic"]);
  await reader.close();

  allowed.delete("mosaic/history");
  allowed.add("mosaic/sketch");
  const guest = await new Session(await openBoard(keld)).open();
  assert.ok(guest.canDraw && !guest.hasHistory && !guest.canUndo);
  guest.paint([pixel]);
  await settle();
  assert.equal(guest.undoLast(), false);
  assert.deepEqual(calls, ["mosaic", "mosaic", "sketch"]);
  await guest.close();

  allowed.add("mosaic/paint");
  allowed.add("mosaic/undo");
  const editor = await new Session(await openBoard(keld)).open();
  editor.paint([pixel]);
  await settle();
  assert.equal(editor.undoLast(), true);
  await settle();
  assert.deepEqual(calls.slice(-3), ["mosaic", "paint", "undo"]);
  await editor.close();
});
