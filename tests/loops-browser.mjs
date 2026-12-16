// Loops in the sandboxed Chrome: the app is served at its own origin from loops/web with its CSP,
// and driven by keyboard, mouse and touch on a laptop and a phone viewport.
// Run: /home/sam/.cache/hirsel-scratch/hirsel-os/browser --test tests/loops-browser.mjs
import {test, after, before} from "node:test";
import assert from "node:assert/strict";
import {readdir, readFile, mkdir} from "node:fs/promises";
import {homedir, tmpdir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const root = resolve(import.meta.dirname, "../loops/web");
const origin = "http://loops.localhost";
const shots = process.env.LOOPS_SHOTS || resolve(tmpdir(), "loops-shots");
let browser;

before(async () => {
  await mkdir(shots, {recursive: true});
  browser = await chromium.launch({
    headless: true, chromiumSandbox: true,
    executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
    args: ["--autoplay-policy=user-gesture-required"],
  });
});
after(() => browser?.close());

async function open(options = {}) {
  const assets = new Set(await readdir(root));
  const context = await browser.newContext({viewport: {width: 1440, height: 900}, ...options});
  const faults = [];
  await context.route(origin + "/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1) || "index.html";
    if (!assets.has(file)) { faults.push("missing " + file); return route.fulfill({status: 404}); }
    return route.fulfill({path: resolve(root, file)});
  });
  await context.route(url => !url.href.startsWith(origin), route => { faults.push("external " + route.request().url()); route.abort(); });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => faults.push("pageerror " + e.message));
  page.on("console", m => { if (m.type() === "error" || m.type() === "warning") faults.push("console " + m.text()); });
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", e => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
  });
  await page.goto(origin + "/");
  await page.locator(".cell").first().waitFor();
  return {context, page, faults};
}

const cell = (page, track, step) => page.locator(`.row[data-track="${track}"] .cell`).nth(step);
const pressed = async loc => (await loc.getAttribute("aria-pressed")) === "true";
const pattern = page => page.evaluate(() => structuredClone(window.loops.state.ws));

async function clean(page, faults, label) {
  await page.screenshot({path: resolve(shots, label + ".png"), fullPage: true});
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.equal(scroll, width, "horizontal overflow in " + label);
  assert.deepEqual(await page.evaluate(() => window.__csp), [], "CSP violations in " + label);
  assert.deepEqual(faults, [], "faults in " + label);
}

test("Laptop: the starter plays without autoplay, keyboard edits are single toggles, and the playhead moves", async () => {
  const {context, page, faults} = await open();
  assert.equal(await page.evaluate(() => window.loops.engine.ctx), null, "audio started before any gesture");
  assert.equal(await page.locator(".cell.on").count() > 20, true);
  await clean(page, faults, "laptop-start");

  const kick1 = cell(page, "kick", 1);
  assert.equal(await pressed(kick1), false);
  await cell(page, "kick", 0).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Kick, step 2, off");
  await page.keyboard.press("Enter");
  assert.equal(await pressed(kick1), true, "Enter toggled twice or not at all");
  await page.keyboard.press(" ");
  assert.equal(await pressed(kick1), false, "Space toggled twice or not at all");
  assert.equal(await page.evaluate(() => window.loops.engine.playing), false, "Space on a step started playback");

  // Bass step 1 is D2 in the starter; Shift+Up moves it one scale degree to E2.
  await cell(page, "bass", 0).focus();
  await page.keyboard.press("Shift+ArrowUp");
  assert.match(await cell(page, "bass", 0).getAttribute("aria-label"), /, E2, accent$/);
  assert.match(await page.locator("#cell-info").textContent(), /Bass · step 1 · E2 · accent/);
  await page.keyboard.press("Control+z");
  assert.match(await cell(page, "bass", 0).getAttribute("aria-label"), /, D2, accent$/);

  await page.getByRole("button", {name: "Play"}).click();
  await page.waitForFunction(() => window.loops.engine.ctx?.state === "running");
  await page.locator(".cell.now").first().waitFor();
  const seen = new Set();
  for (let i = 0; i < 12 && seen.size < 3; i++) {
    seen.add(await page.locator(".row[data-track=kick] .cell.now").getAttribute("data-s"));
    await page.waitForTimeout(90);
  }
  assert.ok(seen.size >= 3, "playhead did not advance: " + [...seen]);
  assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "true");
  await page.locator("#tempo").fill("150");
  assert.equal(await page.locator("#tempo-out").textContent(), "150");
  await page.locator("body").press("p");
  assert.equal(await page.evaluate(() => window.loops.engine.playing), false);
  assert.equal(await page.locator(".cell.now").count(), 0);
  await clean(page, faults, "laptop-stopped");
  await context.close();
});

test("Fork, change and compare: A stays exact while B changes, revert and drop recover", async () => {
  const {context, page, faults} = await open();
  const start = (await pattern(page)).a;
  await page.getByRole("button", {name: /Fork a variation/}).click();
  assert.equal(await page.locator("#slot-b").getAttribute("aria-pressed"), "true");
  await cell(page, "snare", 2).click();
  await cell(page, "hat", 0).click();
  await page.locator("#tempo").fill("124");
  assert.equal(await page.locator(".cell.changed").count(), 2);
  assert.match(await page.locator("#ab-note").textContent(), /2 steps and tempo/);
  await page.getByRole("button", {name: /Play/}).click();
  await page.locator("body").press("a");
  const ws = await pattern(page);
  assert.deepEqual(ws.a, start, "editing B changed A");
  assert.equal(await pressed(cell(page, "snare", 2)), false);
  assert.equal(await page.locator("#tempo-out").textContent(), "112");
  await page.locator("body").press("b");
  assert.equal(await pressed(cell(page, "snare", 2)), true);
  assert.equal(await page.evaluate(() => window.loops.engine.getPattern().tempo), 124, "the engine is not hearing B");
  await page.getByRole("button", {name: "Revert B to A"}).click();
  assert.deepEqual((await pattern(page)).b, start);
  assert.equal(await page.locator(".cell.changed").count(), 0);
  await page.getByRole("button", {name: "Drop B"}).click();
  assert.equal(await page.locator("#slot-b").isHidden(), true);
  await page.locator("#play").click();
  await clean(page, faults, "laptop-ab");
  await context.close();
});

test("Versions are saved in this browser, survive a reload, and any version reopens exactly", async () => {
  const {context, page, faults} = await open();
  await page.locator("#name").fill("Harbour Lights");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+s");
  await page.locator(".item").filter({hasText: "Harbour Lights"}).waitFor();
  assert.equal(await page.locator("#saved").textContent(), "Saved in this browser");
  const v1 = (await pattern(page)).a;
  await cell(page, "perc", 0).click();
  assert.equal(await page.locator("#saved").textContent(), "Unsaved changes");
  await page.getByRole("button", {name: "Save version"}).click();
  await page.locator(".item .meta").filter({hasText: "2 versions"}).waitFor();
  const v2 = (await pattern(page)).a;

  await page.reload();
  await page.locator(".item").filter({hasText: "Harbour Lights"}).waitFor();
  assert.deepEqual((await pattern(page)).a, v2, "the working draft did not survive reload");
  assert.equal(await page.locator("#saved").textContent(), "Saved in this browser");
  await page.getByRole("button", {name: "History"}).click();
  await page.locator(".versions li").filter({hasText: "v1"}).getByRole("button", {name: "Open this version"}).click();
  assert.deepEqual((await pattern(page)).a, v1);
  assert.equal(await pressed(cell(page, "perc", 0)), false);
  await page.keyboard.press("Control+z");
  assert.deepEqual((await pattern(page)).a, v2, "undo did not return to the work before opening");

  // Delete needs a second, explicit press.
  await page.getByRole("button", {name: "Delete Harbour Lights"}).click();
  assert.equal(await page.locator(".item").count(), 1);
  await page.getByRole("button", {name: "Confirm delete Harbour Lights"}).click();
  assert.equal(await page.locator(".item").count(), 0);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("loops.library.v1")).compositions.length), 0);
  await clean(page, faults, "laptop-library");
  await context.close();
});

test("Files: a downloaded loop opens back exactly, a foreign file is refused, and WAV renders sound", async () => {
  const {context, page, faults} = await open();
  await page.getByRole("button", {name: /Fork a variation/}).click();
  await cell(page, "keys", 0).click();
  const before = await pattern(page);
  const [json] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", {name: "Download file"}).click()]);
  assert.equal(json.suggestedFilename(), "low-tide.loops.json");
  const text = await readFile(await json.path(), "utf8");

  await page.getByRole("button", {name: "New from Low Tide"}).click();
  assert.equal((await pattern(page)).b, null);
  await page.locator("#import").setInputFiles({name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{\"format\":\"other\"}")});
  await page.locator("#problem").filter({hasText: "Not a Loops file"}).waitFor();
  await page.locator("#import").setInputFiles({name: "x.loops.json", mimeType: "application/json", buffer: Buffer.from(text)});
  await page.locator("#problem").waitFor({state: "hidden"});
  const back = await pattern(page);
  assert.deepEqual([back.a, back.b], [before.a, before.b]);

  const [wav] = await Promise.all([page.waitForEvent("download", {timeout: 30000}), page.getByRole("button", {name: "Render WAV"}).click()]);
  const data = await readFile(await wav.path());
  assert.equal(data.toString("ascii", 0, 4), "RIFF");
  assert.equal(data.toString("ascii", 8, 12), "WAVE");
  assert.equal(data.readUInt16LE(22), 2);
  let peak = 0;
  for (let i = 44; i < data.length; i += 2) peak = Math.max(peak, Math.abs(data.readInt16LE(i)));
  assert.ok(peak > 3000 && peak < 32767, "render is silent or clipped: peak " + peak);
  await clean(page, faults, "laptop-files");
  await context.close();
});

test("Phone: touch taps toggle, hold accents, and a vertical drag re-pitches a bass step", async () => {
  const {context, page, faults} = await open({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, deviceScaleFactor: 2});
  await clean(page, faults, "phone-start");
  const at = async (track, step) => { await cell(page, track, step).scrollIntoViewIfNeeded(); return cell(page, track, step).boundingBox(); };
  const box = await at("kick", 1);
  assert.ok(box.width >= 30 && box.height >= 30, "touch target too small: " + JSON.stringify(box));
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  assert.equal(await pressed(cell(page, "kick", 1)), true);

  // Hold and drag use pointer events from CDP touch input.
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x, y}]});
  const hat = await at("hat", 0);
  await touch("touchStart", hat.x + hat.width / 2, hat.y + hat.height / 2);
  await page.waitForTimeout(600);
  await touch("touchEnd");
  assert.match(await cell(page, "hat", 0).getAttribute("aria-label"), /accent$/);
  assert.equal(await pressed(cell(page, "hat", 0)), true, "hold also toggled the step");

  const bass = await at("bass", 2);
  const x = bass.x + bass.width / 2, y = bass.y + bass.height / 2;
  assert.match(await cell(page, "bass", 2).getAttribute("aria-label"), /, D2$/);
  await touch("touchStart", x, y);
  for (let dy = 6; dy <= 30; dy += 6) await touch("touchMove", x, y - dy);
  await touch("touchEnd");
  assert.match(await cell(page, "bass", 2).getAttribute("aria-label"), /, F2$/, "a 30px drag should move two degrees");
  assert.equal(await pressed(cell(page, "bass", 2)), true);
  await page.locator("#play").tap();
  await page.waitForFunction(() => window.loops.engine.ctx?.state === "running");
  await page.locator(".cell.now").first().waitFor();
  await page.screenshot({path: resolve(shots, "phone-playing.png")});
  await page.locator("#play").tap();
  await clean(page, faults, "phone-edited");
  await context.close();
});
