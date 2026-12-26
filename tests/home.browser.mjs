// Drive Home in a sandboxed browser under the production CSP with test-only catalog data.
// Usage: node tests/home.browser.mjs OUTPUT_DIR
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const output = process.argv[2];
assert.ok(output, "Pass a directory for screenshots");
await mkdir(output, {recursive: true});
const root = resolve(import.meta.dirname, "../home");
const origin = "http://home.localhost";
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const fonts = new Set(["fonts/archivo-black-latin.woff2", "fonts/inter-latin.woff2"]);
const assets = new Set(["index.html", "home.css", "home.js", "catalog.js", "canvas/model.js", "mark.svg", ...fonts]);
const hex = text => Buffer.from(text).toString("hex");
const session = {name: "Personal", label: "Signed in", method: "Your own device."};
const five = [
  {name: "Agents", icon: "conversation", view: "https://agents.example.test/", access: "Personal",
    description: "Name an agent, give it instructions and write a draft."},
  {name: "Accounts", icon: "accounts", view: "https://accounts.example.test/", access: "View only"},
  {name: "Keld Dev", icon: "dev", view: "https://dev.example.test/", access: "Read only"},
  {name: "Loops", icon: "loops", view: "https://loops.example.test/", access: "Saved in this browser"},
  {name: "Mosaic", icon: "mosaic", view: "https://mosaic.example.test/", access: "Shared board"},
];
const reach = (birth, port) => ({place: {text: birth}, base: `https://${birth}.apps.example.test:${port}/hirsel`});
const hub = {
  apps: [{key: hex("Café"), activation: "18446744073709551615", reach: reach("p1", 8443),
    handoff: {target: "https://p1.apps.example.test/hirsel/handoff", code: "ignored-fixture"}},
    {key: hex("Inventory ledger with a deliberately long descriptive name"), activation: "7", reach: reach("p3", 8443)}],
  services: [{name: "agent", reach: {tag: "Some", value: {place: {text: "p2"}, base: "http://p2.localhost:31250/hirsel"}}}, {name: "compiler", reach: {tag: "None"}}],
};
const linked = {session, hub: {apps: [], services: []}, links: five};
const mixed = {session, hub, links: five};
const many = {session, hub, links: [...five, ...Array.from({length: 40}, (_, i) =>
  ({name: `Tool ${i + 1}`, view: `https://tool${i + 1}.example.test/`, access: i % 3 ? "Personal" : undefined}))]};
let feed = linked, gate = null;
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
  const servedFonts = new Map();
  await context.route(/^https:\/\/[a-z0-9.-]+\.example\.test\//, route =>
    route.fulfill({contentType: "text/html", body: "<title>child</title><main>child</main>"}));
  await context.route(origin + "/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1).replace(/^$|\/$/, "$&index.html");
    if (file === "catalog.json") {
      const answer = () => feed ? route.fulfill({json: feed}) : route.fulfill({status: 503, body: ""});
      return gate ? gate.then(answer) : answer();
    }
    assert.ok(assets.has(file), "Unexpected asset " + file);
    if (fonts.has(file)) {
      servedFonts.set(file, "font/woff2");
      return route.fulfill({path: resolve(root, file), contentType: "font/woff2", headers: {"content-security-policy": csp}});
    }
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
  await page.goto(origin + "/");
  if (!gate) await page.waitForFunction(() => !document.querySelector("#results .monogram"));
  await page.evaluate(() => document.fonts.ready);
  const typography = await page.evaluate(() => {
    const faces = [...document.fonts].map(f => ({family: f.family.replace(/^["']|["']$/g, ""), weight: f.weight, status: f.status}));
    return {
      faces,
      brand: {family: getComputedStyle(document.querySelector(".brand")).fontFamily, weight: getComputedStyle(document.querySelector(".brand")).fontWeight},
      h1: {family: getComputedStyle(document.querySelector("h1")).fontFamily, weight: getComputedStyle(document.querySelector("h1")).fontWeight},
      body: getComputedStyle(document.body).fontFamily,
      mono: getComputedStyle(document.querySelector("kbd")).fontFamily,
      violations: window.violations,
    };
  });
  assert.deepEqual(typography.violations, [], "CSP violations on load");
  assert.deepEqual([...servedFonts.keys()].sort(), [...fonts].sort(), "Local font files must be served");
  assert.ok(typography.faces.some(f => f.family === "Archivo Black" && f.weight === "400" && f.status === "loaded"),
    "Archivo Black 400 did not load: " + JSON.stringify(typography.faces));
  assert.ok(typography.faces.some(f => f.family === "Inter" && f.status === "loaded"),
    "Inter did not load: " + JSON.stringify(typography.faces));
  assert.match(typography.brand.family, /^"Archivo Black"/);
  assert.equal(typography.brand.weight, "400");
  assert.match(typography.h1.family, /^"Archivo Black"/);
  assert.equal(typography.h1.weight, "400");
  assert.match(typography.body, /^Inter,/);
  assert.doesNotMatch(typography.mono, /JetBrains Mono/);
  return {context, page};
}
const items = page => page.locator("#results .item");
const names = page => items(page).evaluateAll(nodes => nodes.map(node => node.querySelector("a.go, .name").firstChild.textContent));
async function refresh(page, next) {
  feed = next;
  await page.locator("#refresh").click();
  await page.waitForFunction(() => !document.querySelector("#refresh").disabled);
}
async function popupFrom(page, action) {
  const popup = page.waitForEvent("popup");
  await action();
  const child = await popup;
  await child.waitForLoadState("load");
  const result = {url: child.url(), opener: await child.evaluate(() => window.opener)};
  await child.close();
  return result;
}
async function fits(page, label) {
  await page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
  const violations = await page.evaluate(() => window.violations);
  assert.deepEqual(violations, [], "CSP violations in " + label);
  const box = await page.evaluate(() => {
    const out = [...document.querySelectorAll(".top > *, .heading > *, .tools > *, .item, .item .head > *, footer")]
      .filter(node => node.checkVisibility() && node.getBoundingClientRect().right > innerWidth + 0.5).map(node => node.className || node.id);
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const top = [...document.querySelectorAll(".top > *")].filter(node => node.checkVisibility()).map(node => node.getBoundingClientRect());
    return {scroll: document.documentElement.scrollWidth - innerWidth, out,
      headerRows: new Set(top.map(r => Math.round(r.top + r.height / 2))).size > 1 ? top.map(r => r.height) : [],
      canvasBelowTitle: rect(".canvas-link").top >= rect("h1").bottom,
      targets: [...document.querySelectorAll("#results .more")].map(node => node.getBoundingClientRect())
        .filter(r => r.width < 32 || r.height < 32).length};
  });
  assert.equal(box.scroll, 0, "Document overflow in " + label);
  assert.deepEqual(box.out, [], "Overflowing parts in " + label);
  assert.equal(box.canvasBelowTitle, false, "Canvas wraps under the title in " + label);
  assert.equal(box.targets, 0, "Small detail targets in " + label);
  const heights = await page.locator(".top > *:visible").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
  assert.ok(Math.max(...heights) <= 36, "Header controls wrap in " + label);
  await page.waitForTimeout(260);
  await page.screenshot({path: resolve(output, label + ".png"), fullPage: true});
}

try {
  // Five linked apps: one entry each, no category filter, a single direct launch target per app.
  {
    const {context, page} = await open({viewport: {width: 1440, height: 900}, colorScheme: "dark"});
    assert.deepEqual(await names(page), five.map(app => app.name));
    assert.equal(await page.locator("#filters").isHidden(), true);
    assert.equal(await page.locator("#results img").count(), 0);
    for (const app of five) {
      assert.equal(await page.locator(`#results a[href="${app.view}"]`).count(), 1, "One launch target for " + app.name);
    }
    await fits(page, "five-1440-dark");
    const agents = items(page).filter({hasText: "Agents"});
    const box = await agents.locator(".status").boundingBox();
    assert.deepEqual(await popupFrom(page, () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)),
      {url: five[0].view, opener: null});
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin});
    const more = agents.getByRole("button", {name: "Details for Agents"});
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await agents.getByText(five[0].description).waitFor();
    assert.deepEqual(await agents.locator(".details dd").allTextContents(), ["agents.example.test"]);
    await agents.getByRole("button", {name: "Copy link"}).click();
    await agents.getByRole("button", {name: "Copied"}).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), five[0].view);
    await fits(page, "details-1440-dark");
    await page.keyboard.press("Escape");
    await page.locator("body").press("/");
    assert.equal(await page.evaluate(() => document.activeElement.id), "search");
    await page.keyboard.type("loo");
    assert.deepEqual(await names(page), ["Loops"]);
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.href), five[3].view);
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement, "::after").outlineStyle), "solid");
    assert.deepEqual(await popupFrom(page, () => page.keyboard.press("Enter")), {url: five[3].view, opener: null});
    // A background read while a result has focus keeps the search, the focus and arrow navigation.
    feed = {...linked, links: [...five, {name: "Loopback notes", view: "https://notes.example.test/"}]};
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => document.querySelectorAll("#results .item").length === 2);
    assert.equal(await page.locator("#search").inputValue(), "loo");
    assert.deepEqual(await names(page), ["Loops", "Loopback notes"]);
    assert.equal(await page.evaluate(() => document.activeElement.href), five[3].view);
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.href), "https://notes.example.test/");
    await page.locator("#search").fill("zzz");
    await page.getByText("No apps match this search.").waitFor();
    await context.close();
  }
  // Mixed inventory: filters appear, unavailable services stay non-links and open their details.
  for (const [width, height, colorScheme] of [[1280, 900, "light"], [390, 844, "dark"], [320, 640, "light"], [768, 1024, "dark"]]) {
    feed = mixed;
    const {context, page} = await open({viewport: {width, height}, colorScheme, hasTouch: width < 700, isMobile: width < 700});
    assert.deepEqual(await page.locator("#filters button").allTextContents(), ["All9", "Installed2", "Linked5", "Services2"]);
    await fits(page, `mixed-${width}-${colorScheme}`);
    const agent = items(page).filter({has: page.locator(".name", {hasText: /^agent$/})});
    assert.equal(await agent.locator("a").count(), 0);
    assert.equal(await agent.locator(".status").textContent(), "No browser view");
    const spot = await agent.locator(".status").boundingBox();
    await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
    assert.ok((await agent.locator(".details dd").allTextContents()).includes("http://p2.localhost:31250/hirsel"));
    const cafe = items(page).filter({hasText: "Café"});
    assert.equal(await cafe.locator("a, .copy").count(), 0);
    assert.equal(await cafe.locator(".status").textContent(), "Site access unavailable");
    assert.equal(await page.locator('form, input[name="code"]').count(), 0);
    await cafe.getByRole("button", {name: "Details for Café"}).click();
    assert.match(await cafe.locator(".details p").textContent(), /requires owner approval/);
    assert.equal(await cafe.locator("form, input, a, .copy").count(), 0);
    assert.ok(!(await page.content()).includes("ignored-fixture"));
    assert.ok((await cafe.locator(".details dd").allTextContents()).includes("18446744073709551615"));
    await fits(page, `mixed-details-${width}-${colorScheme}`);
    await page.getByRole("button", {name: /^Installed/}).click();
    assert.deepEqual(await names(page), ["Café", "Inventory ledger with a deliberately long descriptive name"]);
    await refresh(page, linked);
    assert.equal(await page.locator("#filters").isHidden(), true);
    assert.deepEqual(await names(page), five.map(app => app.name));
    await context.close();
  }
  // Five apps on phones, a long catalog and the failure state.
  for (const [label, next, viewport, colorScheme] of [
    ["five-390-light", linked, {width: 390, height: 844}, "light"], ["five-320-dark", linked, {width: 320, height: 640}, "dark"],
    ["many-1440-light", many, {width: 1440, height: 900}, "light"], ["many-390-dark", many, {width: 390, height: 844}, "dark"],
  ]) {
    feed = next;
    const {context, page} = await open({viewport, colorScheme, hasTouch: viewport.width < 700, isMobile: viewport.width < 700});
    assert.equal(await items(page).count(), next.links.length + next.hub.apps.length + next.hub.services.length);
    await fits(page, label);
    await context.close();
  }
  // The Keld monogram animates while the first read waits and holds its first pose under reduced motion.
  for (const [label, viewport, colorScheme, reducedMotion] of [
    ["loading-1440-light", {width: 1440, height: 900}, "light", "no-preference"], ["loading-390-dark", {width: 390, height: 844}, "dark", "reduce"],
  ]) {
    feed = linked;
    let release;
    gate = new Promise(resolve => { release = resolve; });
    const {context, page} = await open({viewport, colorScheme, reducedMotion});
    await page.locator("#results .monogram").waitFor();
    const poses = new Set();
    for (let i = 0; i < 12; i++) {
      poses.add(await page.$$eval(".monogram > span", spans => spans.findIndex(span => getComputedStyle(span).visibility === "visible")));
      await page.waitForTimeout(120);
    }
    assert.equal(poses.size > 1, reducedMotion !== "reduce", "Monogram motion in " + label);
    await fits(page, label);
    gate = null;
    release();
    await page.waitForFunction(() => !document.querySelector("#results .monogram"));
    assert.equal(await items(page).count(), five.length);
    await context.close();
  }
  {
    feed = null;
    const {context, page} = await open({viewport: {width: 1280, height: 800}, colorScheme: "light", reducedMotion: "reduce"});
    await page.getByRole("alert").filter({hasText: "Catalog unavailable"}).waitFor();
    assert.equal(await page.locator("#results a").count(), 0);
    await fits(page, "error-1280-light");
    const violations = await page.evaluate(() => window.violations);
    assert.deepEqual(violations, []);
    await context.close();
  }
  assert.deepEqual(faults, []);
  console.log("Home inspects installed endpoints, opens explicit links by pointer and keyboard, keeps search and focus through refresh, and fits phone and desktop in both themes");
} finally {
  await browser.close();
}
