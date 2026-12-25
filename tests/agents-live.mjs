// The operator seeds one distinctly named agent, checks it is still there after
// the browser exits, and owns cleanup. No messages or provider calls are needed.
import assert from "node:assert/strict";
import {mkdir, readFile} from "node:fs/promises";
import {dirname, resolve} from "node:path";
import {homedir} from "node:os";
import {chromium} from "playwright-core";

const [file, output] = process.argv.slice(2);
const config = JSON.parse(await readFile(file, "utf8"));
const parent = JSON.parse(await readFile(resolve(dirname(file), "session.json"), "utf8"));
assert.equal(config.app, "conversation");
assert.equal(config.forkReady, true, "This installation has not confirmed that it can fork sessions.");
assert.equal(config.codebase, undefined);
assert.equal(config.compiler, undefined);
assert.match(parent.name, /^check-[0-9a-f]{12}$/);
await mkdir(output, {recursive: true});
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
try {
  const page = await browser.newPage({viewport: {width: 1330, height: 900}});
  page.setDefaultTimeout(10000);
  const errors = [], sockets = new Set();
  page.on("pageerror", e => errors.push(e.name));
  page.on("response", r => { if (!r.ok()) errors.push([new URL(r.url()).pathname, r.status()]); });
  page.on("websocket", s => sockets.add(s.url()));
  await page.goto(config.browser + "/");
  await page.getByLabel("Choose the connection file for this app").setInputFiles(file);
  const row = page.locator('.ticket[data-name="' + parent.name + '"]');
  await row.click();
  const head = page.locator(".head");
  await head.locator(".facts").getByText(parent.model, {exact: true}).waitFor();
  assert.deepEqual(sockets, new Set([config.agent.url, config.accounts.url]));
  const before = await page.locator(".ticket").evaluateAll(nodes => nodes.map(node => node.dataset.name).sort());
  const action = async name => {
    await head.getByRole("button", {name, exact: true}).click();
    await page.locator("dialog").getByRole("button", {name, exact: true}).click();
  };
  await action("Fork");
  const child = page.locator('.ticket[aria-current="true"]:not([data-name="' + parent.name + '"])');
  await child.waitFor();
  const childName = await child.getAttribute("data-name");
  assert.ok(childName && !before.includes(childName));
  await head.locator(".facts").getByText(parent.model, {exact: true}).waitFor();
  await page.screenshot({path: resolve(output, "fork.png")});
  assert.equal(await child.getAttribute("data-name"), childName);
  await action("Remove");
  await page.locator('.ticket[data-name="' + childName + '"]').waitFor({state: "detached"});
  await row.click();
  await head.locator(".facts").getByText(parent.model, {exact: true}).waitFor();
  assert.deepEqual(await page.locator(".ticket").evaluateAll(nodes => nodes.map(node => node.dataset.name).sort()), before);
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [0, 0, ""]);
  assert.deepEqual(errors, []);
  console.log("The independent Conversation view forked and removed only its test branch.");
} finally {
  await browser.close();
}
