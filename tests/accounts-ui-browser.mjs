// Renders Accounts in a sandboxed browser with a stand-in for its connection. No
// network: every request is answered from the built pages or here.
import assert from "node:assert/strict";
import {mkdir, readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const [output] = process.argv.slice(2);
assert.ok(output, "usage: accounts-ui-browser.mjs <output dir>");
await mkdir(output, {recursive: true});
const pages = new URL("../out/pages/", import.meta.url);
const origin = "https://accounts.test";
const keld = `
const scene = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const row = scene.row && {state: {tag: scene.row[0]}, offer: {generation: 3n, model: scene.row[1]}, limit: BigInt(scene.row[2]), used: BigInt(scene.row[3])};
export const pages = {home: "/", conversation: "/conversation/"};
export function page(title, mount) {
  return mount(document.getElementById("app"), {name: "ada", opens: () => scene.owner, async open() {
    if (!row) throw Object.assign(new Error("Could not connect. Check your connection and try again."), {code: "unavailable"});
    return {state: () => scene.link ?? "open", listen: () => () => {}, close: async () => {},
      call: async name => {
        if (name === "configure" && scene.lose) throw Object.assign(new Error("The Place did not confirm the operation."), {code: "unknown_outcome"});
        return row;
      }};
  }});
}`;
const types = {html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml", ttf: "font/ttf"};
const scenes = [
  ["owner-active", {owner: true, row: ["Enabled", "deepseek/deepseek-v4.1-flash-1214", 400, 137]}, true],
  ["owner-off", {owner: true, row: ["Disconnected", "deepseek/deepseek-v4.1-flash-1214", 0, 0]}],
  ["viewer", {owner: false, row: ["Enabled", "anthropic/claude-sonnet-5.5", 1000, 12]}],
  ["offline", {owner: false, row: null}],
  ["owner-reconnecting", {owner: true, link: "reconnecting", row: ["Enabled", "a/b", 10, 4]}],
  ["owner-lost-reply", {owner: true, lose: true, row: ["Paused", "openai/gpt-oss-120b", 50, 31]}, true],
];
const faults = [];
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  // Keep the sandboxed renderer within the consumer's 128-task limit.
  args: ["--disable-gpu", "--disable-software-rasterizer", "--num-raster-threads=1", "--renderer-process-limit=2"],
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
try {
  for (const [width, height, scheme] of [[1280, 860, "light"], [390, 844, "light"], [390, 844, "dark"]]) {
    const page = await browser.newPage({viewport: {width, height}, colorScheme: scheme});
    page.on("pageerror", e => faults.push(String(e)));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname.slice(1).replace(/\/$/, "/index.html");
      if (path === "lib/keld.js") return route.fulfill({contentType: types.js, body: keld});
      try {
        const body = await readFile(new URL(path, pages));
        return route.fulfill({contentType: types[path.split(".").pop()] ?? "application/octet-stream", body});
      } catch { faults.push("missing " + path); return route.fulfill({status: 404}); }
    });
    for (const [name, scene, review] of scenes) {
      await page.goto(origin + "/accounts/#" + encodeURIComponent(JSON.stringify(scene)));
      await page.reload();
      await page.locator(".allowance .badge").filter({hasNotText: "Loading"}).waitFor({state: "attached"});
      assert.equal(await page.locator(".card").count(), 2);
      if (review) {
        await page.locator("#acct-calls").fill("250");
        await page.getByRole("button", {name: "Review"}).click();
        await page.getByRole("button", {name: "Confirm and enable"}).waitFor();
        if (scene.row[0] !== "Disconnected") await page.getByText(/starts a new count at 0/).waitFor();
        if (scene.lose) {
          await page.getByRole("button", {name: "Confirm and enable"}).click();
          await page.locator(".notice").filter({hasText: /not confirmed and is not applied as of/}).waitFor();
        }
      }
      if (scene.link === "reconnecting") {
        await page.locator(".lede").filter({hasText: /^Reconnecting\./}).waitFor();
        assert.equal(await page.locator(".allowance :is(button,input):not(:disabled)").count(), 0);
      }
      const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.equal(scroll, inner, "horizontal overflow in " + name + " at " + width);
      await page.screenshot({path: resolve(output, `${name}-${width}-${scheme}.png`), fullPage: true});
    }
    await page.close();
  }
} finally {
  await browser.close();
}
assert.deepEqual(faults, []);
console.log("accounts-ui-browser ok", output);
