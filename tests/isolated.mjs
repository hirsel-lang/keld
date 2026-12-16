// Check actual issued origins with the same browser profile and real HTTP responses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const pair = JSON.parse(await readFile(resolve(process.argv[2], "origins.json"), "utf8"));
assert.deepEqual(Object.keys(pair).sort(), ["copper", "indigo"]);
assert.notEqual(pair.copper, pair.indigo);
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
  await profile.close();
} finally {
  await browser.close();
}
