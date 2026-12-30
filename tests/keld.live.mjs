// Signs in as an owner, shares Mosaic with a sketcher and a reader, then
// withdraws their keys one at a time. Mosaic must be installed.
// Usage: node tests/keld.live.mjs https://HUB_HOST [CHROMIUM_FLAG…] < owner.key
import assert from "node:assert/strict";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {text} from "node:stream/consumers";
import {chromium} from "playwright-core";
import {activate, control, fill, graphicsArgs, press, role} from "./playwright.mjs";

const [address, ...flags] = process.argv.slice(2);
assert.ok(address, "usage: node tests/keld.live.mjs https://HUB_HOST < owner.key");
const owner = (await text(process.stdin)).trim();
const name = "check-" + Date.now().toString(36);
const errors = [];
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true, args: [...graphicsArgs, ...flags],
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});

async function enter(key) {
  const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 1200, height: 900}});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(address + "/");
  await page.locator('input[name="key"]').fill(key);
  await page.locator("form button").click();
  return page;
}

const refused = page => page.getByText("This key opens nothing here").waitFor();
const live = page => role(page, "status", "Live").waitFor({state: "attached"});

async function share(mine, name, entries) {
  step = "read the reviewed Mosaic entries";
  await activate(mine, "New key…");
  await fill(mine, "Key name", name);
  await activate(mine, "Only some entries", "radio");
  await activate(mine, "Mosaic");
  for (const entry of entries) await activate(mine, "Add " + entry);
  assert.equal(await control(mine, /^(Add |Remove )(access\/)?synchronize$/).count(), 0);

  step = "make a limited key";
  await activate(mine, "Make key");
  await control(mine, "Copy key").waitFor();
  const key = await mine.getByText(/^[A-Za-z0-9_-]{32}$/).textContent();
  await activate(mine, "Done");
  step = "open only what the key opens";
  const guest = await enter(key);
  await role(guest, "link", "Open Mosaic").waitFor();
  assert.equal(await control(guest, "New key…").count(), 0);
  return guest;
}

async function withdraw(mine, name, guest) {
  await activate(mine, "Take back " + name);
  await activate(mine, "Confirm taking back " + name);
  await role(guest, "status", "Offline").waitFor({state: "attached"});
  await guest.goto(address + "/");
  await refused(guest);
}

let step;
try {
  step = "refuse a wrong key";
  await refused(await enter("nonsense"));

  step = "sign in as the owner";
  const mine = await enter(owner);
  const theirs = await share(mine, name, ["board", "sketch"]);
  const reader = await share(mine, name + "-reader", ["board"]);

  step = "share one drawing";
  await Promise.all([mine, theirs, reader].map(async page => {
    await page.goto(address + "/mosaic/");
    await live(page);
  }));
  assert.equal(await control(reader, "Brush").count(), 0);
  assert.equal(await control(theirs, "Undo").count(), 0);
  const cell = Math.floor(Math.random() * 432);
  const tile = page => page.getByRole("button", {name: new RegExp("^Cell " + cell + " colour [0-9]+$")});
  const before = await tile(mine).getAttribute("aria-label");
  const colour = before.endsWith(" 8") ? 7 : 8;
  await press(theirs, control(theirs, "Colour " + colour));
  await press(theirs, tile(theirs));
  for (const page of [mine, reader]) {
    await control(page, "Cell " + cell + " colour " + colour).waitFor({state: "attached"});
  }

  step = "withdraw only the sketcher's key";
  await mine.goto(address + "/");
  await withdraw(mine, name, theirs);
  await live(reader);
  step = "withdraw the reader's key";
  await withdraw(mine, name + "-reader", reader);
  assert.deepEqual(errors, []);
  console.log("pass");
} catch (error) {
  console.error("could not " + step);
  throw error;
} finally {
  await browser.close();
}
