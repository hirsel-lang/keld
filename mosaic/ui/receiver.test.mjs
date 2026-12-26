import assert from "node:assert/strict";
import {test} from "node:test";
import {setImmediate as settle} from "node:timers/promises";
import {CELLS, GuestSession, Session} from "../web/model.js";

const pixels = n => Array.from({length: n}, (_, at) => ({at, from: 0, to: 8}));
const returned = (tag, value) => ({tag: "Returned", value: {tag, value}});
const limit = "small stroke limit is 16 cells";
const refused = returned("Error", {tag: "Invalid", value: limit});
const alert = "Stroke refused: " + limit;

test("the 17-cell alert requires the checked sketch_small receiver's exact Invalid reply", async () => {
  const submitted = [], notices = [];
  const readOnly = new GuestSession({
    state: () => "open",
    listen: () => () => {},
    watchBoard() { throw new Error("Read-only offer used for drawing."); },
    close() {},
  });
  await assert.rejects(readOnly.open(), {code: "unavailable"});
  await readOnly.close();
  const cells = new Uint8Array(CELLS);
  let deliver, reply;
  const guest = new GuestSession({
    state: () => "open",
    listen: () => () => {},
    watchBoard(next) {
      deliver = next;
      next({version: 8n, cells});
      return () => { deliver = null; };
    },
    async sketch_small(paint) {
      submitted.push(paint);
      if (reply instanceof Error) throw reply;
      return reply;
    },
    close() {},
  }, {device: "Phone"});
  guest.subscribe(e => { if (e.type === "notice") notices.push(e.text); });
  await guest.open();
  assert.equal(guest.hasHistory, false);
  for (const [count, answer, expected] of [
    [17, refused, true],
    [16, refused, false],
    [18, refused, false],
    [17, returned("Error", {tag: "Invalid", value: "invalid pixel"}), false],
    [17, returned("Error", {tag: "Missing", value: limit}), false],
    [17, refused.value, false],
    [17, Object.assign(new Error(alert), {code: "invalid"}), false],
    [17, Object.assign(new Error(alert), {code: "unknown_outcome"}), false],
  ]) {
    reply = answer;
    guest.paint(pixels(count));
    assert.equal(guest.display()[count - 1], 8);
    await settle();
    assert.equal(submitted.length, 1);
    const paint = submitted.pop();
    assert.deepEqual(paint.pixels, pixels(count));
    assert.equal(paint.request.length, 16);
    assert.equal(paint.device, "Phone");
    assert.equal(notices.length, 1);
    assert.equal(notices.pop() === alert, expected);
    assert.equal(guest.pending(), 0);
    assert.equal(guest.version, 8);
    assert.deepEqual(guest.display(), cells);
  }
  reply = returned("Ok", {tag: "Applied", value: {version: 9n, stroke: 8n}});
  guest.paint(pixels(16));
  await settle();
  assert.deepEqual(submitted[0].pixels, pixels(16));
  assert.equal(guest.version, 8);
  deliver({version: 9n, cells: cells.slice().fill(8, 0, 16)});
  assert.equal(guest.version, 9);
  assert.equal(guest.display()[15], 8);
  assert.equal(guest.undoLast(), false);
  assert.deepEqual(guest.strokes, []);
  assert.deepEqual(notices, []);
  await guest.close();
  assert.equal(deliver, null);

  const artist = new Session({
    state: () => "open",
    async call(name, paint) {
      submitted.push({name, paint});
      throw Object.assign(new Error(limit), {code: "invalid"});
    },
  });
  artist.subscribe(e => { if (e.type === "notice") notices.push(e.text); });
  artist.paint(pixels(17));
  await settle();
  assert.equal(submitted.at(-1).name, "paint");
  assert.deepEqual(submitted.at(-1).paint.pixels, pixels(17));
  assert.equal(notices.length, 1);
  assert.notEqual(notices[0], alert);
});
