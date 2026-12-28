import assert from "node:assert/strict";
import {createInterface} from "node:readline";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";
import {graphicsArgs, press} from "../essentials-ui/playwright.mjs";

const view = client => client.frameLocator('iframe[title="Mosaic"]');
const button = (client, name, state = {}) => view(client).getByRole("button", {name, exact: true, ...state});
const tile = (client, index) => button(client, new RegExp("^Cell " + index + " colour [0-9]+$"));
const live = client => view(client).getByRole("status", {name: "Live", exact: true}).waitFor({state: "attached"});
const board = client => view(client).getByRole("application", {name: "Mosaic board", exact: true});

async function open(client, raw) {
  assert.equal(typeof raw, "string");
  const url = new URL(raw);
  assert.ok(["http:", "https:"].includes(url.protocol) && !url.username && !url.password);
  const response = await client.goto(url.href, {waitUntil: "domcontentloaded"});
  assert.ok(response?.ok());
  await board(client).waitFor();
  await live(client);
}

async function read(client, history = false) {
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

async function paint(client, index, colour) {
  const name = "Colour " + colour;
  await press(client, button(client, name));
  await button(client, name, {pressed: true}).waitFor({state: "attached"});
  await press(client, tile(client, index));
}

const mode = process.argv[2];
assert.ok(["drive", "verify"].includes(mode), "Use drive or verify and supply the launch links on stdin.");
const input = createInterface({input: process.stdin, crlfDelay: Infinity});
const blank = Array(432).fill(0);
const first = blank.with(226, 8);
const kept = blank.with(227, 7);

async function expectBoard(client, version, cells) {
  await view(client).getByRole("status", {name: "Board version " + version, exact: true}).waitFor({state: "attached"});
  assert.deepEqual(await read(client), cells);
}

const errors = [];
let browser, step = "launch";
async function page(options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => errors.push(error.name));
  return page;
}

async function run(links) {
  const ada = await page({viewport: {width: 1280, height: 860}});
  await open(ada, links.ada);
  if (mode === "verify") {
    step = "restart-readback";
    await expectBoard(ada, 3, kept);
    await button(ada, "Undo v3").waitFor();
    await button(ada, "Bring back v1").waitFor();
    await paint(ada, 228, 2);
    await expectBoard(ada, 4, kept.with(228, 2));
    return;
  }
  const jo = await page({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2});
  await open(jo, links.jo);
  await expectBoard(ada, 0, blank);
  await expectBoard(jo, 0, blank);
  step = "touch-stroke";
  await paint(jo, 226, 8);
  await expectBoard(jo, 1, first);
  await expectBoard(ada, 1, first);
  await view(jo).getByRole("slider", {name: "Board version"}).waitFor({state: "detached"});
  step = "owner-undo";
  await press(ada, button(ada, "Undo v1"));
  await expectBoard(ada, 2, blank);
  await expectBoard(jo, 2, blank);
  step = "owner-rewind";
  await press(ada, button(ada, "Decrease Board version"));
  await view(ada).locator('[role=slider][aria-valuenow="1"]').waitFor({state: "attached"});
  assert.deepEqual(await read(ada, true), first);
  await press(ada, button(ada, "Back to now"));
  await expectBoard(ada, 2, blank);
  step = "owner-stroke";
  await paint(ada, 227, 7);
  await expectBoard(ada, 3, kept);
  await expectBoard(jo, 3, kept);
}

try {
  const links = JSON.parse((await input[Symbol.asyncIterator]().next()).value);
  browser = await chromium.launch({
    chromiumSandbox: true, headless: true, args: graphicsArgs,
    executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
  });
  step = "host-open";
  await run(links);
  assert.deepEqual(errors, []);
  console.log("pass", mode);
} catch (error) {
  console.error("Mosaic", mode, "failed at", step, error.name);
  process.exitCode = 1;
} finally {
  await browser?.close();
  input.close();
  process.stdin.pause();
}
