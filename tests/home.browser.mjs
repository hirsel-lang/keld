// UI check against the display catalog. Build with node home/build.mjs first.
// Usage: node tests/home.browser.mjs OUTPUT_DIR
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const output = process.argv[2];
assert.ok(output, "Pass a directory for screenshots");
await mkdir(output, {recursive: true});
const root = resolve(import.meta.dirname, "../out/home");
const origin = "http://home.localhost";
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
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; " +
  "font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const types = {wasm: "application/wasm", ttf: "font/ttf", wgsl: "text/plain"};
const running = {birth: "board", generation: "5", activation: "9007199254740992", release: "v1"};
const owner = {...running, canActivate: true, review: "https://owner.example.test/review"};
const drawing = {key: "drawing-v1", content: "the drawing", view: "https://copy.example.test/drawing"};
const board = destination => ({
  name: "Ada’s board", view: "https://board.example.test/", icon: "mosaic",
  destination: {id: "grid", kind: "reference", state: "available", running,
    revision: "grid-1", editView: "https://edit.example.test/grid", ...destination},
});
const grid = board({fresh: "https://copy.example.test/new", export: drawing});
const dots = board({id: "dots", revision: "dots-2", editView: "https://edit.example.test/dots", owner});
const mine = {...board({id: "mine", kind: "copy", running: {...running, birth: "mine"}, editView: null}),
  name: "Ben’s board", view: "https://mine.example.test/"};
const inventory = (...links) => ({...linked, links});
const upgrade = {expected: running.birth, generation: running.generation, activation: running.activation,
  operation: "op-17", template: "v2"};
const role = (root, type, name) => root.getByRole(type, {name, exact: true});
const button = (root, name) => role(root, "button", name);
const link = (root, name) => role(root, "link", name);
const row = (page, name) => role(page, "listitem", name);
const details = (page, name) => button(page, "Details for " + name);
const names = page => page.getByRole("listitem").evaluateAll(nodes => nodes.map(n => n.ariaLabel));
const focus = page => page.evaluate(() => document.getElementById(document.querySelector("canvas").getAttribute("aria-activedescendant"))?.ariaLabel);
const painted = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
async function open(width, height, colorScheme, reducedMotion = "no-preference") {
  const touch = width < 700;
  const context = await browser.newContext({viewport: {width, height}, colorScheme, reducedMotion,
    hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 2 : 1});
  context.setDefaultTimeout(10000);
  context.on("request", r => {
    const url = new URL(r.url());
    if (r.method() !== "GET" || url.pathname === "/hirsel/handoff" || url.search || url.hash)
      faults.push("unexpected request");
  });
  await context.route(/^https:\/\/[a-z0-9.-]+\.example\.test\//, route =>
    route.fulfill({contentType: "text/plain", body: "Destination"}));
  await context.route(origin + "/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1).replace(/^$|\/$/, "$&index.html");
    if (file === "catalog.json") {
      const answer = () => feed ? route.fulfill({json: feed}) : route.fulfill({status: 503, body: ""});
      return gate ? gate.then(answer) : answer();
    }
    const contentType = types[file.split(".").at(-1)];
    return route.fulfill({path: resolve(root, file), ...(contentType ? {contentType} : {}),
      headers: {"content-security-policy": csp}});
  });
  await context.addInitScript(() => {
    window.violations = [];
    document.addEventListener("securitypolicyviolation", e => window.violations.push(e.violatedDirective));
    const fetch = window.fetch;
    window.fetch = (...args) => {
      if (args[0] === "./catalog.json" && args[1]?.cache !== "no-store") window.violations.push("cached catalog");
      return fetch(...args);
    };
  });
  const page = await context.newPage();
  page.on("pageerror", e => faults.push(String(e)));
  page.on("console", m => { if (m.type() === "error" && !/503/.test(m.text())) faults.push(m.text()); });
  await page.goto(origin + "/");
  await role(page, "application", "Keld Home").waitFor();
  await role(page, "heading", "Applications").waitFor();
  await role(page, "status", gate ? "Reading the Hub…" : feed?.hub ? "Hub connected" : "Hub unavailable").waitFor();
  return {context, page};
}

async function press(page, target, navigating = false) {
  await target.waitFor();
  const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
  const {width, height} = page.viewportSize();
  for (let attempt = 0; attempt < 8; attempt++) {
    const box = await target.boundingBox();
    assert.ok(box && box.width >= 32 && box.height >= 32, "Usable touch target");
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    assert.ok(x > 0 && x < width, "Target is on screen");
    if (y >= 0 && y < height && (y >= 57 || await target.evaluate(n => !n.closest('[role="list"]')))) {
      if (touch) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      if (!navigating) await painted(page);
      return;
    }
    await page.mouse.move(width / 2, height / 2);
    await page.mouse.wheel(0, y - height / 2);
    await painted(page);
  }
  assert.fail("Cannot reach control");
}

async function refresh(page, next) {
  feed = next;
  const reply = page.waitForResponse(origin + "/catalog.json");
  await press(page, button(page, "Refresh catalog"));
  await reply;
  await role(page, "status", feed?.hub ? "Hub connected" : "Hub unavailable").waitFor();
}

async function popupFrom(page, action, expected) {
  const popup = page.waitForEvent("popup");
  await action();
  const child = await popup;
  await child.waitForLoadState("load");
  assert.equal(child.url(), expected);
  assert.equal(await child.evaluate(() => window.opener), null);
  await child.close();
}

async function fits(page, label) {
  await painted(page);
  const state = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const controls = [...document.querySelectorAll("#semantics [role=button], #semantics [role=link], #semantics [role=textbox]")];
    const rects = controls.map(n => n.getBoundingClientRect());
    return {violations: window.violations, overflow: document.documentElement.scrollWidth - innerWidth,
      misfit: rects.filter(r => r.left < -0.5 || r.right > innerWidth + 0.5 || r.width < 32 || r.height < 32).length,
      scaled: canvas.width === innerWidth * devicePixelRatio && canvas.height === innerHeight * devicePixelRatio};
  });
  assert.deepEqual(state, {violations: [], overflow: 0, misfit: 0, scaled: true}, label);
  const png = await page.screenshot({path: resolve(output, label + ".png")});
  const paintedPixels = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], {type: "image/png"}));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i] - pixels[0]) > 120) ink++;
    return ink;
  }, png.toString("base64"));
  assert.ok(paintedPixels > 800, "The canvas must paint readable content in " + label);
}

async function swipe(page, from, to) {
  const session = await page.context().newCDPSession(page);
  try {
    const send = (type, y) => session.send("Input.dispatchTouchEvent", {type, touchPoints: y ? [{x: 150, y}] : []});
    await send("touchStart", from);
    await send("touchMove", Math.round((from + to) / 2));
    await send("touchMove", to);
    await send("touchEnd");
    await painted(page);
  } finally { await session.detach(); }
}

try {
  {
    const {context, page} = await open(1440, 900, "dark");
    assert.deepEqual(await names(page), five.map(app => app.name));
    assert.equal(await role(page, "group", "Filter applications").count(), 0);
    for (const app of five) assert.equal(await link(page, app.name).count(), 1);
    await fits(page, "five-1440-dark");
    await popupFrom(page, () => press(page, link(page, "Agents")), five[0].view);
    await press(page, button(page, "Signed in"));
    const sessionInfo = role(page, "group", "Your session");
    await sessionInfo.getByText("Personal", {exact: true}).waitFor();
    await sessionInfo.getByText(session.method).waitFor();
    await popupFrom(page, () => press(page, link(page, "Open Accounts ↗")), five[1].view);
    await page.keyboard.press("Escape");
    await sessionInfo.waitFor({state: "detached"});
    assert.equal(await focus(page), "Signed in");
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin});
    await press(page, details(page, "Agents"));
    assert.equal(await details(page, "Agents").getAttribute("aria-expanded"), "true");
    await page.getByText(five[0].description, {exact: true}).waitFor();
    await page.getByText("agents.example.test", {exact: true}).waitFor();
    await press(page, button(page, "Copy link"));
    await button(page, "Copied").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), five[0].view);
    await fits(page, "details-1440-dark");
    await page.keyboard.press("/");
    await painted(page);
    assert.equal(await focus(page), "Find an app");
    await page.keyboard.type("loo");
    await link(page, "Agents").waitFor({state: "detached"});
    assert.deepEqual(await names(page), ["Loops"]);
    await page.keyboard.press("ArrowDown");
    await painted(page);
    assert.equal(await focus(page), "Loops");
    await popupFrom(page, () => page.keyboard.press("Enter"), five[3].view);
    feed = {...linked, links: [...five, {name: "Loopback notes", view: "https://notes.example.test/"}]};
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await link(page, "Loopback notes").waitFor();
    assert.deepEqual(await names(page), ["Loops", "Loopback notes"]);
    assert.equal(await focus(page), "Loops");
    await page.keyboard.press("ArrowDown");
    await painted(page);
    assert.equal(await focus(page), "Loopback notes");
    await page.keyboard.press("/");
    await page.keyboard.type("zzz");
    await role(page, "status", "No apps match this search.").waitFor();
    await page.keyboard.press("Escape");
    await link(page, "Agents").waitFor();
    await press(page, details(page, "Agents"));
    const hit = await link(page, "Agents").boundingBox();
    await page.mouse.move(hit.x + 30, hit.y + 20);
    await page.mouse.down();
    await painted(page);
    feed = inventory(five[3], five[0]);
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await link(page, "Accounts").waitFor({state: "detached"});
    await page.mouse.up();
    await painted(page);
    assert.equal(context.pages().length, 1, "A press cannot activate the app replacing its row");
    await context.close();
  }
  for (const [width, height, scheme] of [[1280, 900, "light"], [390, 844, "dark"], [320, 640, "light"], [768, 1024, "dark"]]) {
    feed = mixed;
    const {context, page} = await open(width, height, scheme);
    const filters = role(page, "group", "Filter applications");
    assert.deepEqual(await filters.getByRole("button").evaluateAll(nodes => nodes.map(n => n.ariaLabel)),
      ["All 9", "Installed 2", "Linked 5", "Services 2"]);
    await fits(page, "mixed-" + width + "-" + scheme);
    const agent = details(page, "agent");
    assert.equal(await agent.textContent(), "No browser view");
    await press(page, agent);
    await page.getByText("http://p2.localhost:31250/hirsel", {exact: true}).waitFor();
    const cafe = row(page, "Café");
    assert.equal(await details(cafe, "Café").textContent(), "Site access unavailable");
    await press(page, details(cafe, "Café"));
    await cafe.getByText(/requires owner approval/).waitFor();
    assert.equal(await cafe.getByRole("link").count(), 0);
    assert.equal(await button(cafe, "Copy link").count(), 0);
    assert.equal(await page.locator('form, input[name="code"]').count(), 0);
    assert.ok(!(await page.content()).includes("ignored-fixture"));
    await cafe.getByText("18446744073709551615", {exact: true}).waitFor();
    await fits(page, "mixed-details-" + width + "-" + scheme);
    await press(page, button(page, "Installed 2"));
    assert.deepEqual(await names(page), ["Café", "Inventory ledger with a deliberately long descriptive name"]);
    await refresh(page, linked);
    assert.equal(await filters.count(), 0);
    assert.deepEqual(await names(page), five.map(app => app.name));
    await context.close();
  }
  for (const [width, height, scheme, next] of [[390, 844, "light", linked], [320, 640, "dark", linked],
    [1440, 900, "light", many], [390, 844, "dark", many]]) {
    feed = next;
    const {context, page} = await open(width, height, scheme);
    assert.equal((await names(page)).length, next.links.length + next.hub.apps.length + next.hub.services.length);
    await fits(page, (feed === many ? "many-" : "five-") + width + "-" + scheme);
    if (width === 390 && feed === many) {
      const before = await details(page, "Café").boundingBox();
      await swipe(page, 660, 240);
      assert.ok((await details(page, "Café").boundingBox()).y < before.y - 100);
      assert.equal(context.pages().length, 1, "A swipe cannot launch an app");
      await page.setViewportSize({width: 844, height: 390});
      await painted(page);
      await fits(page, "many-landscape");
      await page.setViewportSize({width: 390, height: 844});
      await painted(page);
      await fits(page, "many-portrait");
    }
    await context.close();
  }
  for (const [width, height, scheme, motion] of [[1440, 900, "light", "no-preference"], [390, 844, "dark", "reduce"]]) {
    feed = linked;
    let release;
    gate = new Promise(resolve => { release = resolve; });
    const {context, page} = await open(width, height, scheme, motion);
    await fits(page, "loading-" + width + "-" + scheme);
    await page.keyboard.press("/");
    await page.keyboard.type("loop");
    gate = null;
    release();
    await link(page, "Loops").waitFor();
    assert.deepEqual(await names(page), ["Loops"]);
    await context.close();
  }
  {
    feed = inventory(grid, dots, mine);
    const {context, page} = await open(390, 844, "light");
    const first = row(page, "Ada’s board · My view").nth(0);
    const second = row(page, "Ada’s board · My view").nth(1);
    assert.deepEqual(await names(page), ["Ada’s board · My view", "Ada’s board · My view", "Ben’s board · My Home"]);
    assert.match(await link(first, "Ada’s board · My view").textContent(), /Saved reference/);
    assert.match(await link(page, "Ben’s board · My Home").textContent(), /Independent copy/);
    for (const item of [first, second]) {
      await press(page, details(item, "Ada’s board · My view"));
      await press(page, button(item, "Change my view"));
      await link(item, "Continue · Changing my view").waitFor();
    }
    assert.equal(await button(first, "Change for everyone").count(), 0);
    assert.equal(await button(second, "Copy the drawing").count(), 0);
    await popupFrom(page, () => press(page, link(second, "Continue · Changing my view")), dots.destination.editView);
    await press(page, button(second, "Change for everyone"));
    await popupFrom(page, () => press(page, link(second, "Continue · Changing Ada’s board for everyone")), owner.review);
    await popupFrom(page, () => press(page, link(first, "Continue · Changing my view")), grid.destination.editView);
    await press(page, button(first, "Start my own"));
    await popupFrom(page, () => press(page, link(first, "Continue · Start fresh in My Home")), grid.destination.fresh);
    await press(page, button(first, "Copy the drawing"));
    await popupFrom(page, () => press(page, link(first, "Continue · Copy the drawing to My Home")), drawing.view);
    await fits(page, "copy-390");
    await refresh(page, inventory(board({...grid.destination, export: {...drawing, key: "drawing-v2"}}), dots, mine));
    assert.equal(await first.getByRole("link").count(), 1, "Changed exports require a fresh selection");
    await link(second, "Continue · Changing Ada’s board for everyone").waitFor();
    await press(page, button(first, "Change my view"));
    await refresh(page, inventory(board({...grid.destination, running: {...running, generation: "6"}}), dots, mine));
    assert.equal(await first.getByRole("link").count(), 1, "A new generation also requires a fresh selection");
    for (const state of ["revoked", "unavailable"]) {
      await refresh(page, inventory(board({...grid.destination, state}), dots, mine));
      assert.equal(await first.getByRole("link").count(), 0);
      assert.equal(await button(first, "Copy link").count(), 0);
      assert.match(await details(first, "Ada’s board · My view").textContent(),
        state === "revoked" ? /Access revoked/ : /Unavailable/);
      await link(second, "Ada’s board · My view").waitFor();
      await link(page, "Ben’s board · My Home").waitFor();
    }
    await popupFrom(page, () => press(page, link(page, "Ben’s board · My Home")), mine.view);
    await refresh(page, inventory(board({upgrade, acceptedSource: "source-2", owner})));
    const title = "Ada’s board · My view";
    assert.match(await link(page, title).textContent(), /Activation unconfirmed/);
    await page.reload();
    await press(page, details(page, title));
    const fact = (name, value) => role(page, "group", name).getByText(value, {exact: true}).waitFor();
    await fact("Accepted source", "source-2");
    await fact("Running release", "v1");
    await fact("Operation", upgrade.operation);
    feed = inventory(board({upgrade, running: {...running, activation: "9007199254740993", release: "v2"}}));
    await press(page, button(page, "Check running release"));
    await fact("Running release", "v2");
    assert.match(await link(page, title).textContent(), /requested release is running/);
    await fits(page, "recovery-390");
    await refresh(page, {hub: null, links: [five[0]]});
    await role(page, "alert", "Hub inventory unavailable. Refresh to check again.").waitFor();
    await link(page, "Agents").waitFor();
    await refresh(page, null);
    await role(page, "alert", "Catalog unavailable. Refresh to check again.").waitFor();
    assert.equal(await page.getByRole("listitem").count(), 0);
    assert.equal(await button(page, session.label).count(), 0);
    await fits(page, "error-390");
    await refresh(page, inventory());
    await role(page, "status", "No apps installed on this Hub.").waitFor();
    await press(page, link(page, "Canvas"), true);
    await page.waitForURL(origin + "/canvas/");
    await button(page, "Zoom in").waitFor();
    await context.close();
  }
  assert.deepEqual(faults, []);
  console.log("Home Hirsel UI check passed with the browser test catalog on Chromium " + browser.version());
} finally {
  await browser.close();
}
