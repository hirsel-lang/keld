// Build with node home/build.mjs before checking the two installed origins.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { press } from "./journey-browser/devices.mjs";

const pair = JSON.parse(await readFile(resolve(process.argv[2], "origins.json"), "utf8"));
assert.deepEqual(Object.keys(pair).sort(), ["copper", "indigo"]);
assert.notEqual(pair.copper, pair.indigo);
const inventory = JSON.parse(await readFile(resolve(process.argv[2], "catalog.json"), "utf8"));
assert.deepEqual(inventory.services, []);
assert.equal(inventory.apps.length, 2);

async function openFromHome(profile) {
  // Only Home uses the test transport. Both children still serve their own HTTP responses.
  const home = await profile.newPage();
  const click = target => press({page: home, name: "owner"}, target);
  const links = [];
  const assets = new Set([
    "index.html", "home.css", "home.js", "catalog.js", "inventory.js", "canvas/model.js", "mark.svg",
    "fonts/archivo-black-latin.ttf", "fonts/Geist-Regular.ttf",
    "sdk/index.js", "sdk/codec.js", "sdk/compute.wasm",
    "web/host.js", "web/outcome.js", "web/a11y_dom.js", "web/frame_trace.js", "web/notify.js",
    "web/presenter.js", "web/renderer_webgl2.js", "web/renderer_webgpu.js",
    "web/shaders/uber.wgsl", "web/shaders/post.wgsl",
  ]);
  const types = {wasm: "application/wasm", ttf: "font/ttf", wgsl: "text/plain"};
  await home.route("http://home.localhost/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1) || "index.html";
    if (file === "catalog.json") return route.fulfill({json: {hub: inventory, links}});
    assert.ok(assets.has(file));
    const contentType = types[file.split(".").at(-1)];
    return route.fulfill({path: resolve(import.meta.dirname, "../out/home", file), ...(contentType ? {contentType} : {})});
  });
  await home.goto("http://home.localhost/");
  const entries = home.getByRole("listitem");
  await entries.first().waitFor();
  assert.equal(await entries.count(), 2);
  assert.equal(await home.getByRole("group", {name: "Filter applications"}).count(), 0);
  for (const [site, origin] of Object.entries(pair)) {
    const entry = inventory.apps.find(item => item.key === Buffer.from(site).toString("hex"));
    assert.equal(entry.reach.base, origin + "/hirsel");
    const row = home.getByRole("listitem", {name: site, exact: true});
    const more = row.getByRole("button", {name: "Details for " + site});
    assert.equal(await more.textContent(), "Site access unavailable");
    await click(more);
    const instance = row.getByText(entry.reach.place.text, {exact: true});
    await instance.waitFor();
    await row.getByText(String(entry.activation), {exact: true}).waitFor();
    assert.equal(await row.getByRole("link").count(), 0);
    assert.equal(await row.getByRole("button", {name: "Copy link"}).count(), 0);
    assert.equal(await row.locator("form, input").count(), 0);
    await click(more);
    await instance.waitFor({state: "detached"});
  }
  // These ordinary test sites were read independently before this check. Only explicit
  // links can launch them. This does not exercise a private site handoff.
  for (const [site, origin] of Object.entries(pair)) links.push({name: site, view: origin + "/"});
  await home.reload();
  await click(home.getByRole("button", {name: "Linked 2", exact: true}));
  await entries.getByRole("link").first().waitFor();
  assert.equal(await entries.count(), 2);
  for (const [site, origin] of Object.entries(pair)) {
    const open = entries.getByRole("link", {name: site, exact: true});
    const popup = home.waitForEvent("popup");
    await click(open);
    const child = await popup;
    await child.waitForLoadState("load");
    assert.equal(child.url(), origin + "/");
    assert.equal(await child.title(), site);
    assert.equal(await child.locator("main").getAttribute("data-generation"), site);
    assert.equal(await child.evaluate(() => window.opener), null);
    assert.equal(await child.evaluate(() => localStorage.getItem("installation")), site);
    await child.close();
  }
  await home.close();
  console.log("Home inspected two endpoints and opened the two independently configured sites");
}
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
try {
  const profile = await browser.newContext();
  const tabs = {};
  for (const [site, origin] of Object.entries(pair)) {
    const url = new URL(origin);
    assert.ok(url.hostname.endsWith(".localhost") && url.protocol === "http:");
    assert.equal(url.origin, origin);
    const page = await profile.newPage();
    tabs[site] = page;
    const response = await page.goto(origin + "/");
    assert.equal(response.status(), 200);
    assert.equal(new URL(page.url()).origin, origin);
    assert.equal(await page.title(), site);
    assert.equal(await page.locator("main").textContent(), site);
    assert.equal(await page.locator("main").getAttribute("data-generation"), site);
    const old = await page.evaluate(site => {
      const prior = localStorage.getItem("installation");
      localStorage.setItem("installation", site);
      return prior;
    }, site);
    assert.equal(old, null);
  }
  for (const [name, tab] of Object.entries(tabs)) {
    await tab.reload();
    assert.equal(await tab.evaluate(() => localStorage.getItem("installation")), name);
  }
  console.log("The two ordinary installed sites have independent browser storage, HTML and scripts");
  await openFromHome(profile);
  await profile.close();
} finally {
  await browser.close();
}
