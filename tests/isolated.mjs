// Check actual issued origins with the same browser profile and real HTTP responses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const pair = JSON.parse(await readFile(resolve(process.argv[2], "origins.json"), "utf8"));
assert.deepEqual(Object.keys(pair).sort(), ["copper", "indigo"]);
assert.notEqual(pair.copper, pair.indigo);
const inventory = JSON.parse(await readFile(resolve(process.argv[2], "catalog.json"), "utf8"));
assert.deepEqual(inventory.services, []);
assert.equal(inventory.apps.length, 2);

async function openFromHome(profile) {
  // Only Home uses the test transport. Both children still serve their own HTTP responses.
  const home = await profile.newPage();
  const links = [];
  const assets = new Set([
    "index.html", "home.css", "home.js", "catalog.js", "canvas/model.js", "mark.svg",
    "fonts/archivo-black-latin.woff2", "fonts/inter-latin.woff2",
  ]);
  await home.route("http://home.localhost/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1) || "index.html";
    if (file === "catalog.json") return route.fulfill({json: {hub: inventory, links}});
    assert.ok(assets.has(file));
    const contentType = file.endsWith(".woff2") ? "font/woff2" : undefined;
    return route.fulfill({path: resolve(import.meta.dirname, "../home", file), ...(contentType ? {contentType} : {})});
  });
  await home.goto("http://home.localhost/");
  const entries = home.locator("#results .item");
  await entries.first().waitFor();
  assert.equal(await entries.count(), 2);
  assert.equal(await home.locator("#filters").isHidden(), true);
  for (const [site, origin] of Object.entries(pair)) {
    const entry = inventory.apps.find(item => item.key === Buffer.from(site).toString("hex"));
    assert.equal(entry.reach.base, origin + "/hirsel");
    const row = entries.filter({hasText: site});
    const more = row.getByRole("button", {name: "Details for " + site});
    await more.click();
    const facts = await row.locator(".details dd").allTextContents();
    assert.ok(facts.includes(entry.reach.place.text) && facts.includes(entry.activation));
    await more.click();
    assert.equal(await row.locator(".details").isHidden(), true);
    assert.equal(await row.locator("a, .copy").count(), 0);
    assert.equal(await row.locator(".status").textContent(), "Site access unavailable");
    assert.equal(await row.locator("form, input").count(), 0);
  }
  // These ordinary test sites were read independently before this check. Only explicit
  // links can launch them. This does not exercise a private site handoff.
  for (const [site, origin] of Object.entries(pair)) links.push({name: site, view: origin + "/"});
  await home.reload();
  await home.getByRole("button", {name: /^Linked/}).click();
  assert.equal(await entries.count(), 2);
  for (const [site, origin] of Object.entries(pair)) {
    const open = entries.getByRole("link", {name: site, exact: true});
    assert.equal(await open.getAttribute("href"), origin + "/");
    const popup = home.waitForEvent("popup");
    await open.click();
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
