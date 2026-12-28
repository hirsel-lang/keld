import assert from "node:assert/strict";
import {createInterface} from "node:readline";
import {press} from "./journey-browser/devices.mjs";
import {session} from "./journey-browser/session.mjs";
import {address} from "./journey-browser/qr.mjs";
import {button, open, paint, read, view} from "./journey-browser/mosaic.mjs";

const mode = process.argv[2];
assert.ok(["drive", "verify"].includes(mode), "Use drive or verify and supply the launch links on stdin.");
const input = createInterface({input: process.stdin, crlfDelay: Infinity});
const blank = Array(432).fill(0);
const first = blank.with(226, 8);
const kept = blank.with(227, 7);

async function expectBoard(client, version, cells) {
  await view(client).getByRole("status", {name: "Board version " + version, exact: true}).waitFor({state: "attached"});
  assert.deepEqual(await read(client), cells);
  client.record("readback", {version});
}

try {
  await session("mosaic-" + mode, async ({ada, jo}, step) => {
    step("host-open");
    const links = JSON.parse((await input[Symbol.asyncIterator]().next()).value);
    await open(ada, address(links.ada));
    if (mode === "verify") {
      step("restart-readback");
      await expectBoard(ada, 3, kept);
      await button(ada, "Undo v3").waitFor();
      await button(ada, "Bring back v1").waitFor();
      await paint(ada, 228, 2);
      await expectBoard(ada, 4, kept.with(228, 2));
      return;
    }
    await open(jo, address(links.jo));
    await expectBoard(ada, 0, blank);
    await expectBoard(jo, 0, blank);
    step("touch-stroke");
    await paint(jo, 226, 8);
    await expectBoard(jo, 1, first);
    await expectBoard(ada, 1, first);
    await view(jo).getByRole("slider", {name: "Board version"}).waitFor({state: "detached"});
    step("owner-undo");
    await press(ada, button(ada, "Undo v1"));
    await expectBoard(ada, 2, blank);
    await expectBoard(jo, 2, blank);
    step("owner-rewind");
    await press(ada, button(ada, "Decrease Board version"));
    await view(ada).locator('[role=slider][aria-valuenow="1"]').waitFor({state: "attached"});
    assert.deepEqual(await read(ada, true), first);
    await press(ada, button(ada, "Back to now"));
    await expectBoard(ada, 2, blank);
    step("owner-stroke");
    await paint(ada, 227, 7);
    await expectBoard(ada, 3, kept);
    await expectBoard(jo, 3, kept);
  });
} finally {
  input.close();
  process.stdin.pause();
}
