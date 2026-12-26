import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {centre, portrait, press, reconnect, viewport, visit} from "./devices.mjs";

export const button = (client, name, state = {}) => client.page.getByRole("button", {name, exact: true, ...state});
const tile = (client, index) => button(client, new RegExp("^Cell " + index + " colour [0-9]+$"));
export const live = client => client.page.getByRole("status", {name: "Live", exact: true}).waitFor({state: "attached"});
const board = client => client.page.getByRole("application", {name: "Mosaic board", exact: true});

export async function open(client, url, redemption = false) {
  await visit(client, url);
  if (client.name !== "ada") {
    const accept = button(client, "Accept invitation");
    const recover = button(client, "Recover invitation");
    const launch = button(client, "Open Mosaic");
    const offered = launch.or(recover);
    const ready = redemption ? offered : offered.or(board(client));
    await accept.or(ready).first().waitFor();
    if (await accept.isVisible()) {
      await press(client, accept);
      client.record("accept-invitation");
      await ready.first().waitFor();
    }
    if (await recover.isVisible() && !await launch.isVisible()) {
      await press(client, recover);
      client.record("recover-invitation");
    }
    if (redemption || !await board(client).isVisible()) {
      await client.page.getByRole("status", {name: "Mosaic accepted", exact: true}).waitFor({state: "attached"});
      client.record("mosaic-accepted");
      await press(client, launch);
    }
  }
  await board(client).waitFor();
  await live(client);
  client.record("mosaic-live");
}

export async function read(client, history = false) {
  if (!history) await live(client);
  await tile(client, 431).waitFor({state: "attached"});
  const names = await client.page.getByRole("button", {name: /^Cell /}).evaluateAll(
    nodes => nodes.map(n => n.getAttribute("aria-label")));
  assert.equal(names.length, 432);
  const cells = Array(432).fill(null);
  for (const name of names) {
    const [, index, colour] = /^Cell (0|[1-9]\d*) colour (\d|1[0-2])$/.exec(name) ?? [];
    assert.ok(index < cells.length && cells[index] === null);
    cells[index] = Number(colour);
  }
  return cells;
}

async function observe(clients, expected, last, personal = true) {
  for (const client of clients) {
    if (last !== undefined) {
      await button(client, "Cell " + last + " colour " + expected[last]).waitFor({state: "attached"});
    }
    const cells = await read(client);
    assert.deepEqual(cells, expected);
    const pressed = personal && client.name === "ben";
    for (const name of ["Grid", "Accessible palette"]) {
      await button(client, name, {pressed}).waitFor({state: "attached"});
    }
    client.record("board", {cells: cells.length, sha256: createHash("sha256").update(Buffer.from(cells)).digest("hex"),
      grid: pressed, accessiblePalette: pressed, last, colour: cells[last]});
  }
}

async function pixel(client, index) {
  const {PNG} = await import("pngjs");
  const box = await tile(client, index).boundingBox();
  assert.ok(box && box.width >= 12 && box.height >= 12);
  // Sample the fill inside the border and clear of Ben's centred number.
  const clip = {x: Math.floor(box.x + box.width / 4), y: Math.floor(box.y + box.height / 2), width: 1, height: 1};
  const image = PNG.sync.read(await client.page.screenshot({clip, scale: "css"}));
  return [...image.data.subarray(0, 3)];
}

export async function paint(client, start, colour, length = 1) {
  const name = "Colour " + colour;
  await press(client, button(client, name));
  await button(client, name, {pressed: true}).waitFor({state: "attached"});
  if (length === 1) {
    await press(client, tile(client, start));
  } else {
    const {mouse} = client.page;
    await mouse.move(...await centre(tile(client, start)));
    await mouse.down();
    await mouse.move(...await centre(tile(client, start + length - 1)), {steps: length - 1});
    await mouse.up();
  }
}

export async function draw({ada, ben, jo}, step) {
  const all = [ada, ben, jo];
  step("initial-board");
  let expected = await read(ada);
  let operation = 0;
  async function stroke(actor, connected, start, colour, length = 1) {
    const before = expected.slice(start, start + length);
    const next = expected.slice().fill(colour, start, start + length);
    actor.record("attempt", {operation: ++operation, start, before, colour, input: actor === jo ? "touch" : "mouse"});
    await paint(actor, start, colour, length);
    await observe(connected, next, start + length - 1);
    actor.record("observed-by-peers", {operation});
    expected = next;
  }
  await observe(all, expected, undefined, false);
  await viewport(jo, portrait);

  step("ben-view");
  for (const name of ["Grid", "Accessible palette"]) {
    await press(ben, button(ben, name));
    await button(ben, name, {pressed: true}).waitFor({state: "attached"});
  }
  await observe(all, expected);

  step("jo-touch");
  const at = 9 * 24 + 10;
  const colour = expected[at] === 8 ? 3 : 8;
  await stroke(jo, all, at, colour);
  step("painted-colours");
  const [original, accessible, guest] = await Promise.all(all.map(c => pixel(c, at)));
  assert.deepEqual(original, guest);
  assert.notDeepEqual(original, accessible);
  for (const [i, rgb] of [original, accessible, guest].entries()) all[i].record("painted-colour", {at, rgb});
  step("rotate");
  await viewport(jo, {width: 844, height: 390});
  await observe([jo], expected);
  await viewport(jo, portrait);
  await observe([jo], expected);

  step("ben-stroke");
  const start = 3 * 24 + 2;
  const ink = Array.from({length: 12}, (_, i) => i + 1).find(c => !expected.slice(start, start + 16).includes(c));
  assert.ok(ink, "Need a 16-cell row segment with a common unused colour");
  await stroke(ben, all, start, ink, 16);

  step("jo-disconnect");
  const missed = at + 1;
  await reconnect(jo, async () => {
    step("ada-while-jo-offline");
    const ink = expected[missed] === 3 ? 8 : 3;
    await stroke(ada, [ada, ben], missed, ink);
    step("jo-reconnect");
  });
  await viewport(jo, portrait);
  await observe(all, expected, missed);
  step("jo-touch-after-reconnect");
  const next = at + 2;
  const nextInk = expected[next] === 8 ? 3 : 8;
  await stroke(jo, all, next, nextInk);
}
