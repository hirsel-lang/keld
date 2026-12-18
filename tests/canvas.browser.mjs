// Drive the canvas in a sandboxed browser under the production CSP with test-only catalog data.
// Usage: node tests/canvas.browser.mjs OUTPUT_DIR
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const output = process.argv[2];
assert.ok(output, "Pass a directory for screenshots");
await mkdir(output, {recursive: true});
const root = resolve(import.meta.dirname, "../home");
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const assets = new Set(["canvas/index.html", "canvas/canvas.css", "canvas/canvas.js", "canvas/model.js", "catalog.js",
  "mark.svg", ...["dev", "conversation", "inbox", "surface", "accounts", "loops", "mosaic", "app", "service", "link"].map(k => `canvas/art/${k}.svg`)]);
const hex = text => Buffer.from(text).toString("hex");
const links = [
  {name: "Hirsel Dev", view: "https://dev.example.test/", icon: "dev", description: "Edit and review projects", access: "Owner"},
  {name: "agents", view: "https://agents.example.test/"},
  {name: "ACCOUNTS — sign-in & keys", view: "https://accounts.example.test/"},
  {name: "Loops", view: "https://loops.example.test/", description: "Recurring jobs"},
  {name: "mosaic-board", view: "https://mosaic.example.test/"},
  {name: "<img src=x onerror=alert(1)>", view: "https://odd.example.test/"},
];
const reach = (birth, port) => ({place: {text: birth}, base: `https://${birth}.apps.example.test:${port}/hirsel`});
const hub = {
  apps: [{key: hex("Café"), activation: "18446744073709551615", reach: reach("p1", 8443),
    handoff: {target: "https://p1.apps.example.test/hirsel/handoff", code: "ignored-fixture"}}],
  services: [{name: "agent", reach: {tag: "Some", value: {place: {text: "p2"}, base: "http://p2.localhost:31250/hirsel"}}}, {name: "compiler", reach: {tag: "None"}}],
};
let feed = {hub, links, session: {label: "Signed in", name: "Owner"}};
const faults = [];

const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  args: ["--disable-gpu", "--disable-software-rasterizer", "--num-raster-threads=1", "--renderer-process-limit=2"],
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
async function open(options) {
  const context = await browser.newContext(options);
  context.on("request", r => {
    if (r.method() !== "GET" || new URL(r.url()).pathname === "/hirsel/handoff") faults.push("unexpected owner request");
  });
  await context.route(/^https:\/\/[a-z0-9.-]+\.example\.test\//, route =>
    route.fulfill({contentType: "text/html", body: "<title>child</title><main>child</main>"}));
  await context.route("http://home.localhost/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1).replace(/\/$/, "/index.html");
    if (file === "catalog.json") {
      return feed ? route.fulfill({json: feed}) : route.fulfill({status: 503, body: ""});
    }
    assert.ok(assets.has(file), "Unexpected asset " + file);
    return route.fulfill({path: resolve(root, file), headers: {"content-security-policy": csp}});
  });
  await context.addInitScript(() => {
    window.violations = [];
    document.addEventListener("securitypolicyviolation", e => window.violations.push(e.violatedDirective + " " + e.blockedURI));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => faults.push(String(e)));
  page.on("console", m => { if (m.type() === "error" && !/503/.test(m.text())) faults.push(m.text()); });
  await page.goto("http://home.localhost/canvas/");
  await page.locator(".tile").first().waitFor();
  return {context, page};
}
const settle = page => page.evaluate(() => new Promise(r => setTimeout(() => requestAnimationFrame(() => r()), 450)));
const zoom = page => page.locator("#zoom-level").innerText().then(t => parseInt(t, 10));
async function refresh(page, next, count) {
  feed = next;
  await page.locator("#refresh").click();
  await page.waitForFunction(n => document.querySelectorAll(".tile").length === n && !document.querySelector("#refresh").disabled, count);
}
async function noOverflow(page, label) {
  const box = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth,
    [...document.querySelectorAll(".bar, .dock, #inspector:not([hidden])")].filter(x => x.getBoundingClientRect().right > innerWidth + 1).map(x => x.className || x.id)]);
  assert.equal(box[0], box[1], "Document overflow in " + label);
  assert.deepEqual(box[2], [], "Chrome overflow in " + label);
}

try {
  const {context, page} = await open({viewport: {width: 1440, height: 900}, colorScheme: "light"});
  assert.equal(await page.locator(".tile").count(), 9);
  const kinds = await page.$$eval(".tile", ts => Object.fromEntries(ts.map(t => [t.querySelector("h3").textContent, t.dataset.kind])));
  assert.deepEqual(kinds, {"Hirsel Dev": "dev", agents: "conversation", "ACCOUNTS — sign-in & keys": "accounts", Loops: "loops",
    "mosaic-board": "mosaic", "<img src=x onerror=alert(1)>": "link", "Café": "app", agent: "conversation", compiler: "service"});
  assert.equal(await page.locator("#world img:not(.tile img)").count(), 0, "A catalog name became markup");
  const srcs = await page.$$eval("img", xs => xs.map(x => new URL(x.src).pathname));
  assert.ok(srcs.every(s => /^\/(canvas\/art\/[a-z]+\.svg|mark\.svg)$/.test(s)), srcs.join());
  assert.ok(await page.$$eval("img.tile img, .plate img", xs => xs.every(x => x.complete && x.naturalWidth > 0)));
  assert.equal(await page.locator("iframe, object, embed").count(), 0);
  // Only independently configured views get launch targets.
  const anchors = await page.$$eval("#world a", as => as.map(a => [a.href, a.target, a.rel]));
  assert.deepEqual(anchors.map(a => a[0]).sort(), links.map(l => l.view).sort());
  assert.ok(anchors.every(([, t, r]) => t === "_blank" && r === "noopener noreferrer"));
  await settle(page);
  await page.screenshot({path: resolve(output, "desktop.png")});

  await page.locator('.tile[data-type="Installed"]').press("Enter");
  await page.locator("#inspector h2").filter({hasText: "Café"}).waitFor();
  assert.match(await page.locator("#inspector .explain").textContent(), /requires owner approval/);
  assert.equal(await page.locator("#inspector a, #inspector .copy, form, input[name=code]").count(), 0);
  assert.ok(!(await page.content()).includes("ignored-fixture"));
  await page.getByRole("button", {name: "Close details"}).click();
  await settle(page);

  // Drag a tile by its picture; the new spot survives a reload and storage holds numbers only.
  const loops = page.locator(".tile[data-kind=loops]");
  const before = await loops.boundingBox();
  await page.mouse.move(before.x + 80, before.y + 60);
  await page.mouse.down();
  await page.mouse.move(before.x + 180, before.y + 110, {steps: 6});
  await page.mouse.move(before.x + 300, before.y + 180, {steps: 6});
  await page.mouse.up();
  const after = await loops.boundingBox();
  assert.ok(Math.abs(after.x - before.x - 220) < 12 && Math.abs(after.y - before.y - 120) < 12, JSON.stringify([before, after]));
  assert.equal(await page.locator("#inspector").isHidden(), true, "A drag must not also select");
  await settle(page);
  const stored = JSON.parse(await page.evaluate(() => localStorage.getItem("hirsel-os.canvas")));
  const numbers = JSON.stringify(stored, (k, v) => typeof v === "object" ? v : typeof v === "number" ? 0 : "BAD");
  assert.ok(!numbers.includes("BAD"), numbers);
  assert.deepEqual(Object.keys(stored.items).sort(), (await page.$$eval(".tile", ts => ts.map(t => t.dataset.id))).sort());
  await page.reload();
  await page.locator(".tile").first().waitFor();
  const kept = await loops.boundingBox();
  assert.ok(Math.abs(kept.x - after.x) < 10 && Math.abs(kept.y - after.y) < 10, "Layout did not persist");

  // Wheel pans, Ctrl+wheel zooms around the pointer, keys fit and zoom.
  const z0 = await zoom(page);
  await page.mouse.move(700, 450);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -200);
  await page.keyboard.up("Control");
  assert.ok(await zoom(page) > z0);
  await page.locator("#viewport").focus();
  await page.keyboard.press("0");
  await settle(page);
  for (const t of await page.locator(".tile").all()) {
    const b = await t.boundingBox();
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 1440 && b.y + b.height <= 900, "Fit left a tile outside");
  }
  const fitted = await zoom(page);
  await page.keyboard.press("+");
  await settle(page);
  assert.ok(await zoom(page) > fitted);

  // Search dims the rest, Enter flies to the match and inspects it.
  await page.keyboard.press("/");
  await page.keyboard.type("keys");
  assert.equal(await page.locator(".tile:not(.dim)").count(), 1);
  await page.keyboard.press("Enter");
  await page.locator("#inspector h2").filter({hasText: "ACCOUNTS"}).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".tile.dim").count(), 0);

  // Keyboard: Tab reaches a tile, Enter inspects, the inspector link opens an isolated tab.
  await page.locator(".tile[data-kind=dev]").focus();
  await page.keyboard.press("Enter");
  await page.locator("#inspector dd").filter({hasText: "dev.example.test"}).waitFor();
  const popup = page.waitForEvent("popup");
  await page.locator("#inspector a.open").click();
  const child = await popup;
  await child.waitForLoadState();
  assert.equal(child.url(), "https://dev.example.test/");
  assert.equal(await child.evaluate(() => window.opener), null);
  await child.close();
  await settle(page);
  await page.screenshot({path: resolve(output, "inspector.png")});

  // Shift+arrows move the focused tile and the move is remembered.
  const dev = page.locator(".tile[data-kind=dev]");
  const d0 = await dev.boundingBox();
  await dev.focus();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await settle(page);
  const d1 = await dev.boundingBox();
  assert.ok(d1.x - d0.x > 20, "Shift+Arrow did not move the tile");

  // Returning from another app picks up the latest catalog. No change keeps keyboard focus.
  const resume = async () => {
    const read = page.waitForResponse(r => r.url().endsWith("/catalog.json"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await read;
    await page.waitForFunction(() => !document.querySelector("#refresh").disabled);
  };
  await resume();
  assert.ok(await dev.evaluate(tile => tile === document.activeElement));
  feed = {hub, links: [...links, {name: "New view", view: "https://new.example.test/"}]};
  await resume();
  await page.locator(".tile", {hasText: "New view"}).waitFor();
  assert.deepEqual(await dev.boundingBox(), d1);

  // A failed read removes every launch target; a Hub outage leaves only operator links.
  await refresh(page, null, 0);
  assert.equal(await page.locator("a[href*='example.test']").count(), 0);
  assert.equal(await page.locator("#inspector").isHidden(), true);
  assert.match(await page.locator("#empty").innerText(), /Cannot load/);
  await refresh(page, {hub: null, links: [links[1]]}, 1);
  assert.equal(await page.locator("#state").getAttribute("data-live"), "no");
  await page.locator("#fit").click();
  await settle(page);
  assert.ok(await zoom(page) <= 100, "Fit must not enlarge a lone tile");
  await page.screenshot({path: resolve(output, "one-link.png")});

  // Many inconsistent names; Arrange tidies everything into view.
  const many = Array.from({length: 36}, (_, i) => ({name: ["dev", "Agent Pool " + i, "loop_" + i,
    "x".repeat(i * 3 + 1), "عربي " + i, "🙂 mosaic"][i % 6], view: `https://n${i}.example.test/`}));
  await refresh(page, {hub, links: many}, 39);
  await page.locator("#arrange").click();
  await settle(page);
  await page.screenshot({path: resolve(output, "many.png")});
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  await context.close();

  // Phone: dark scheme, touch pinch zooms, the bottom sheet fits.
  feed = {hub, links};
  const phone = await open({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, colorScheme: "dark", deviceScaleFactor: 2});
  await settle(phone.page);
  await phone.page.screenshot({path: resolve(output, "phone.png")});
  await noOverflow(phone.page, "phone");
  const cdp = await phone.context.newCDPSession(phone.page);
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", {type, touchPoints: pts.map(([x, y], id) => ({x, y, id}))});
  const z1 = await zoom(phone.page);
  await touch("touchStart", [[160, 420], [230, 420]]);
  for (let i = 1; i <= 8; i++) await touch("touchMove", [[160 - i * 10, 420], [230 + i * 10, 420]]);
  await touch("touchEnd", []);
  assert.ok(await zoom(phone.page) > z1 * 1.5, "Pinch did not zoom");
  await phone.page.locator(".tile[data-kind=conversation]").first().tap();
  await phone.page.locator("#inspector h2").waitFor();
  await settle(phone.page);
  await noOverflow(phone.page, "phone inspector");
  await phone.page.screenshot({path: resolve(output, "phone-inspector.png")});
  for (const width of [320, 768]) {
    await phone.page.setViewportSize({width, height: 760});
    await settle(phone.page);
    await noOverflow(phone.page, width + "px");
  }
  assert.deepEqual(await phone.page.evaluate(() => window.violations), []);
  await phone.context.close();
  assert.deepEqual(faults, []);
  console.log("Canvas: layout, drag, zoom, pinch, search, keys, isolated open and refresh clearing all held");
} finally {
  await browser.close();
}
