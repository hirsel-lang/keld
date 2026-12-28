import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {setImmediate as settle} from "node:timers/promises";
import {openBoard, receivePort} from "../mosaic/web/entry.js";
import {CELLS, Session, rewind} from "../mosaic/web/model.js";

const pixel = {at: 0, from: 0, to: 4};
const some = value => ({tag: "Some", value});
const none = {tag: "None"};
const applied = version => ({tag: "Ok", value: {tag: "Applied", value: {stroke: version - 1n, version}}});
const board = (version, colour = 0) => ({version, cells: new Uint8Array(CELLS).fill(colour, 0, 1)});
function row(version, request, pixels, undoes = none) {
  return {version, device: "tablet", request, pixels, undoes, undone_by: none};
}

test("only the parent connects the board and a second port cannot replace the first", async t => {
  const win = new EventTarget();
  const ready = [];
  win.parent = {postMessage: message => ready.push(message)};
  const first = new MessageChannel(), second = new MessageChannel();
  t.after(() => [first, second].forEach(c => { c.port1.close(); c.port2.close(); }));
  const port = receivePort(win);
  const connect = (source, ...ports) => win.dispatchEvent(Object.assign(new Event("message"), {
    source, ports, data: {type: "mosaic-connect"},
  }));
  connect({}, second.port1);
  connect(win.parent, second.port1, first.port1);
  connect(win.parent, first.port1);
  connect(win.parent, second.port1);
  (await port).postMessage("drawing");
  assert.deepEqual(await once(first.port2, "message"), ["drawing"]);
  assert.deepEqual(ready, [{type: "mosaic-ready"}]);
});

async function connected(t, role, handle, timeout = 1000) {
  const {port1, port2} = new MessageChannel();
  t.after(() => { port1.close(); port2.close(); });
  port2.onmessage = ({data}) => {
    if (data.op === "open") return port2.postMessage({id: data.id, value: {role, board: board(0n)}});
    if (data.op !== "close") handle(data, port2);
  };
  const session = new Session(await openBoard(port1, timeout), {device: "tablet"});
  t.after(() => session.close());
  await session.open();
  return session;
}

function event(session, when) {
  return new Promise(resolve => {
    const stop = session.subscribe(e => {
      if (when(e)) { stop(); resolve(e); }
    });
  });
}

test("a board push cannot confirm a lost stroke and a retry recovers the identical request", async t => {
  let first, retry;
  const session = await connected(t, "guest", (data, port) => {
    if (!first) {
      first = data;
      port.postMessage({op: "board", value: board(1n, 4)});
    } else {
      retry = data;
      port.postMessage({id: data.id, value: applied(1n)});
    }
  }, 100);
  const warning = event(session, e => e.type === "notice");
  session.paint([pixel]);
  assert.match((await warning).text, /unconfirmed/i);
  assert.equal(session.version, 1);
  assert.equal(session.pending(), 1);
  assert.equal(session.undoLast(), false);
  assert.equal(first.id, Buffer.from(first.args.request).toString("hex"));
  session.device = "renamed";
  const recovered = event(session, () => !session.pending());
  session.retry();
  await recovered;
  assert.deepEqual(retry, first);
  assert.deepEqual(session.mine, [0]);
  assert.equal(session.display()[0], 4);
});

for (const lost of ["port closed", "board access withdrawn"]) {
  test(`${lost} with an outstanding undo leaves the write unconfirmed`, async t => {
    const session = await connected(t, "owner", ({id, op, args}, port) => {
      if (op === "stroke") {
        port.postMessage({id, value: applied(1n)});
        port.postMessage({op: "board", value: board(1n, 4)});
      } else if (op === "history") {
        port.postMessage({id, value: [row(args, new Uint8Array(16), [pixel])]});
      } else if (op === "undo") {
        if (lost === "port closed") port.close();
        else port.postMessage({op: "board", error: {code: "forbidden", message: "Withdrawn."}});
      }
    });
    const loaded = event(session, e => e.type === "history");
    session.paint([pixel]);
    await loaded;
    const warning = event(session, e => e.type === "notice");
    assert.ok(session.undoLast());
    assert.match((await warning).text, /unconfirmed/i);
    assert.equal(session.pending(), 1);
    assert.deepEqual(session.redos, []);
    assert.equal(session.display()[0], 4);
  });
}

test("owner replay crosses page boundaries and an undo before the reply retires the original", async () => {
  let push, finish, submitted;
  const source = {
    role: "owner",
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
    role: "guest",
    watchBoard(next) { next(board(0n)); return () => {}; },
    async stroke(args) {
      calls.push(args);
      if (calls.length === 1) return {tag: "Ok", value: {tag: "Clashed", value: {version: 1n, cells: [1]}}};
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
