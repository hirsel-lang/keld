import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {centre, drag, portrait, press, reconnect, viewport, visit} from "./devices.mjs";

export const view = client => client.page.frameLocator('iframe[title="Mosaic"]');
export const button = (client, name, state = {}) => view(client).getByRole("button", {name, exact: true, ...state});
const tile = (client, index) => button(client, new RegExp("^Cell " + index + " colour [0-9]+$"));
export const live = client => view(client).getByRole("status", {name: "Live", exact: true}).waitFor({state: "attached"});
const board = client => view(client).getByRole("application", {name: "Mosaic board", exact: true});

export async function open(client, url, redemption = false) {
  await visit(client, url);
  if (client.name !== "ada") {
    const action = name => client.page.getByRole("button", {name, exact: true});
    const accept = action("Accept invitation");
    const recover = action("Recover invitation");
    const launch = action("Open Mosaic");
    const offered = launch.or(recover);
    const frame = client.page.locator('iframe[title="Mosaic"]');
    const ready = redemption ? offered : offered.or(frame);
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
    if (redemption || !await frame.isVisible()) {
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
  const names = await view(client).getByRole("button", {name: /^Cell /}).evaluateAll(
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
    const path = Array.from({length}, (_, i) => centre(tile(client, start + i)));
    await drag(client, await Promise.all(path));
  }
}

const refusal = client => view(client).getByRole("alert", {
  name: "Stroke refused: small stroke limit is 16 cells", exact: true,
});

async function currentVersion(client) {
  const status = view(client).getByRole("status", {name: /^Board version [0-9]+$/});
  const label = await status.getAttribute("aria-label");
  const version = Number(/^Board version ([0-9]+)$/.exec(label)?.[1]);
  assert.ok(Number.isSafeInteger(version));
  return version;
}

export function pixelsFor(cells, start, length, to) {
  const pixels = Array.from({length}, (_, i) => ({at: start + i, from: cells[start + i], to}));
  assert.ok(pixels.every(p => p.from !== undefined && p.from !== p.to));
  return pixels;
}

export async function draw({ada, ben, jo}, step) {
  const all = [ada, ben, jo];
  step("initial-board");
  let expected = await read(ada);
  let operation = 0;
  async function stroke(actor, connected, start, colour, length = 1) {
    const pixels = pixelsFor(expected, start, length, colour);
    const submission = {actor: actor.name, id: ++operation, pixels};
    const oversized = length === 17;
    const before = await currentVersion(actor);
    for (const peer of connected) {
      if (peer !== actor) assert.equal(await currentVersion(peer), before);
    }
    if (oversized) assert.equal(await refusal(actor).count(), 0);
    actor.record("attempt", {stroke: submission, version: before, input: actor === jo ? "touch" : "mouse"});
    await paint(actor, start, colour, length);
    const next = expected.slice();
    if (oversized) {
      await refusal(actor).waitFor();
      actor.record("receiver-limit-refusal", {operation});
    } else {
      for (const {at, to} of pixels) next[at] = to;
    }
    await observe(connected, next, oversized ? undefined : start + length - 1);
    const version = oversized ? before : before + 1;
    for (const client of connected) {
      assert.equal(await currentVersion(client), version);
      client.record("view-checked", {operation, version});
    }
    if (length === 16) {
      await view(ada).getByLabel(new RegExp("^Painted 16 tiles · v" + version + " · ")).waitFor();
    }
    actor.record("browser-readback", {stroke: submission, version, outcome: oversized ? "refused" : "applied", undo: 0});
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

  for (const [actor, row] of [[ben, 3], [jo, 5]]) {
    const start = row * 24 + 2;
    for (const length of [16, 17]) {
      step(actor.name + "-stroke-" + length);
      const prior = expected.slice(start, start + length);
      const ink = Array.from({length: 12}, (_, i) => i + 1).find(c => !prior.includes(c));
      assert.ok(ink, "Need a row segment with a common unused colour");
      await stroke(actor, all, start, ink, length);
    }
  }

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
