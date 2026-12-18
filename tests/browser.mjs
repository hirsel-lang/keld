// A sandboxed browser uses the actual desktop and Codebase Place origins.
import assert from "node:assert/strict";
import {mkdir, readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const [file, output] = process.argv.slice(2);
const config = JSON.parse(await readFile(file, "utf8"));
const home = config.browser + "/";
const faults = [];
await mkdir(output, {recursive: true});
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
try {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}, colorScheme: "light"});
  page.setDefaultTimeout(15000);
  page.on("pageerror", e => faults.push(e.name));
  page.on("crash", () => faults.push("renderer crash"));
  page.on("response", r => { if (!r.ok()) faults.push([new URL(r.url()).pathname, r.status()]); });
  async function snapshot(label) {
    await page.screenshot({path: resolve(output, label + ".png")});
    const box = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.equal(box[0], box[1], "Document overflow in " + label);
  }
  const wire = {handshake: [], sentFrames: 0, receivedFrames: 0, socketErrors: 0};
  const trace = await page.context().newCDPSession(page);
  await trace.send("Network.enable");
  // Count transport progress only. Upgrade protocols and frames contain private credentials.
  trace.on("Network.webSocketHandshakeResponseReceived", x => wire.handshake.push(x.response.status));
  trace.on("Network.webSocketFrameSent", () => wire.sentFrames++);
  trace.on("Network.webSocketFrameReceived", () => wire.receivedFrames++);
  trace.on("Network.webSocketFrameError", x => {
    wire.socketErrors++;
    wire.error = String(x.errorMessage).match(/net::[A-Z_]+|response code: \d+|permission denied|blocked|not allowed|closed|failed|forbidden/ig);
  });
  await page.goto(home);
  await page.locator("#profile").waitFor();
  await snapshot("login");
  const connect = page.getByRole("button", {name: "CONNECT", exact: true});
  await page.locator("#profile").setInputFiles({
    name: "unrelated.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({version: 1, project: "Other", browser: "https://other.invalid"})),
  });
  await connect.click();
  await page.locator("#status").filter({hasText: "different workspace address"}).waitFor();
  await page.locator("#profile").setInputFiles(file);
  await connect.click();
  try {
    await page.locator(".conn-ok").waitFor();
    await page.locator(".change-row").filter({hasText: "application-policy"}).click();
    await page.locator('[role="treeitem"][data-path="app.hirsel"]').click();
    const editor = page.locator(".ed-input");
    await editor.waitFor();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes("app.class("));
    await snapshot("source");
    const text = await editor.inputValue();
    const changed = "// A reviewed application policy.\n" + text;
    await editor.fill(changed);
    await page.evaluate(async () => {
      const {Codebase} = await import("/bindings/codebase.js");
      const {write, change} = Codebase.prototype;
      window.receipts = {saved: 0, reads: 0};
      Codebase.prototype.write = async function (...args) {
        const result = await write.apply(this, args);
        if (result.outcome === "saved" && ++window.receipts.saved === 1) {
          throw new TypeError("Test dropped the first accepted write reply");
        }
        return result;
      };
      Codebase.prototype.change = async function (...args) {
        const result = await change.apply(this, args);
        window.receipts.reads++;
        return result;
      };
    });
    await editor.press("Control+s");
    const retry = page.getByRole("button", {name: "RECONCILE", exact: true});
    await retry.waitFor();
    await snapshot("unconfirmed");
    await retry.click();
    await page.locator(".status").filter({hasText: "DIGEST VERIFIED"}).waitFor();
    assert.deepEqual(await page.evaluate(() => window.receipts), {saved: 1, reads: 1});
    await page.getByRole("button", {name: "NO EDITS", exact: true}).waitFor();
    assert.equal(await editor.inputValue(), changed);
    await page.getByRole("button", {name: "PROPOSE", exact: true}).click();
    await page.locator(".deck-title .state-proposed").waitFor();
    await page.getByRole("tab", {name: /REVIEW/}).click();
    await page.locator(".view-review .dl-add").first().waitFor();
    assert.equal(await page.locator(".diff-counts").innerText(), "+1 −0");
    await snapshot("review");
    await page.emulateMedia({colorScheme: "dark"});
    await snapshot("dark");
    await page.setViewportSize({width: 390, height: 844});
    await snapshot("mobile");
    for (const width of [390, 320, 768]) {
      await page.setViewportSize({width, height: 844});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (width === 320) await snapshot("small");
      const overflows = await page.evaluate(() => {
        const selectors = ".mast-top, .mast-meta, .mast-deck, .rail, .status, .st-left, .deck-cmds, .diff-head, .switcher";
        return [...document.querySelectorAll(selectors)]
          .filter(x => x.getBoundingClientRect().right > innerWidth + 1 || x.scrollWidth > x.clientWidth + 1)
          .map(x => x.className);
      });
      assert.deepEqual(overflows, [], "Controls must fit the " + width + "px viewport");
    }
    await page.setViewportSize({width: 1440, height: 900});
    await page.locator(".change-row").filter({hasText: "retain-modes"}).click();
    await page.locator("#hd-tab-review").click();
    await page.locator(".view-review").getByRole("button", {name: "REBASE ONTO TOOLS", exact: true}).click();
    await page.getByRole("button", {name: "APPLY AS UNSAVED EDITS", exact: true}).click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value === "run");
    assert.equal(await editor.evaluate(node => node.readOnly), true);
    await page.locator("#hd-tab-review").click();
    const diff = page.locator(".view-review .diff");
    await diff.getByText("symlink", {exact: true}).waitFor();
    await diff.getByText("executable", {exact: true}).waitFor();
    assert.equal(await diff.locator(".dl-add").count(), 3);
    await snapshot("file-kinds");
    await page.getByRole("button", {name: "SAVE 2", exact: true}).click();
    await page.getByRole("button", {name: "NO EDITS", exact: true}).waitFor();
    const retained = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]));
    const tokens = [config.codebase.token, config.compiler?.token].filter(Boolean);
    for (const token of tokens) assert.ok(!retained.includes(token), "A credential persisted outside browser memory");
    if (config.conversationView) {
      // The handoff opens a separate tab; record it instead of following it.
      await page.evaluate(() => { window.opened = []; window.open = (...args) => { window.opened.push(args); return null; }; });
      await page.getByRole("button", {name: "ASK AN AGENT", exact: true}).click();
      const [[href, target, features]] = await page.evaluate(() => window.opened);
      assert.deepEqual([target, features], ["_blank", "noopener,noreferrer"]);
      const {parseContext} = await import("../conversation/web/model.js");
      const url = new URL(href);
      assert.equal(href.split("#")[0], new URL(config.conversationView).href);
      assert.deepEqual(Object.keys(parseContext(url.hash)).sort(), ["change", "selections", "tip"]);
      for (const token of tokens) assert.ok(!decodeURIComponent(href).includes(token), "The Agents link carries a credential");
    }
    await page.close();
    assert.deepEqual(faults, []);
    console.log("Origin check, sign-in, lost save, fresh point read, proposal, review, dark and mobile passed");
  } catch (error) {
    await snapshot("failure").catch(() => {});
    console.error("Transport", wire, "Stage", await page.evaluate(() => ({
      status: document.getElementById("status")?.textContent,
      connection: document.querySelector(".conn")?.textContent,
      landing: document.querySelector(".deck-name")?.textContent,
      alerts: [...document.querySelectorAll('[role="alert"]')].map(e => e.textContent.slice(0, 130)),
    })).catch(() => null), "faults", faults);
    throw error;
  }
} finally {
  await browser.close();
}
