import assert from "node:assert/strict";
import {test} from "node:test";
import {setImmediate as settle} from "node:timers/promises";
import {CELLS, Session} from "../web/model.js";

const pixels = n => Array.from({length: n}, (_, at) => ({at, from: 0, to: 8}));
const limit = "small stroke limit is 16 cells";
const refused = {tag: "Error", value: {tag: "Invalid", value: limit}};
const alert = "Stroke refused: " + limit;

test("the 17-cell alert requires the checked receiver's exact Invalid reply", async () => {
  for (const [count, reply, expected] of [
    [17, refused, true],
    [16, refused, false],
    [18, refused, false],
    [17, {tag: "Error", value: {tag: "Invalid", value: "invalid pixel"}}, false],
    [17, {tag: "Error", value: {tag: "Missing", value: limit}}, false],
    [17, refused.value, false],
    [17, Object.assign(new Error(alert), {code: "invalid"}), false],
    [17, Object.assign(new Error(alert), {code: "unknown_outcome"}), false],
  ]) {
    let submitted, notice;
    const session = await new Session({
      watchBoard(next) { next({version: 8n, cells: new Uint8Array(CELLS)}); return () => {}; },
      async stroke(args) {
        submitted = args;
        if (reply instanceof Error) throw reply;
        return reply;
      },
      undo() {}, close() {},
    }, {device: "Phone"}).open();
    session.subscribe(e => { if (e.type === "notice") notice = e.text; });
    session.paint(pixels(count));
    assert.equal(session.display()[count - 1], 8);
    await settle();
    assert.deepEqual(submitted.pixels, pixels(count));
    assert.equal(submitted.device, "Phone");
    assert.equal(notice === alert, expected);
    assert.deepEqual(session.display(), new Uint8Array(CELLS));
    assert.equal(session.version, 8);
    await session.close();
  }
});

test("a tab can undo its acknowledged stroke without access to history", async () => {
  let target;
  const ack = version => ({tag: "Ok", value: {tag: "Applied", value: {version, stroke: version - 1n}}});
  const session = await new Session({
    watchBoard(next) { next({version: 8n, cells: new Uint8Array(CELLS)}); return () => {}; },
    history() { assert.fail("unexpected history read"); },
    stroke: () => ack(9n),
    undo(args) { target = args.stroke; return ack(10n); },
    close() {},
  }).open();
  session.paint(pixels(16));
  await settle();
  assert.equal(session.display()[15], 8);
  assert.ok(session.undoLast());
  await settle();
  assert.equal(target, 8n);
  assert.deepEqual(session.display(), new Uint8Array(CELLS));
  await session.close();
});
