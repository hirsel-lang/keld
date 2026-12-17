// Owner app access in the real Agents view against installed services.
// Usage: node tests/agents-apps-live.mjs PROFILE OUTPUT_DIR
// PROFILE comes from `run --state STATE connect --view agents` on an installation
// with Accounts and an opted-in Mosaic, no Dev and no model allowance. The page
// creates its own agent, never sends a message and removes the agent at the end.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdir, readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const [file, output] = process.argv.slice(2);
assert.ok(file && output, "usage: agents-apps-live.mjs PROFILE OUTPUT_DIR");
const config = JSON.parse(await readFile(file, "utf8"));
assert.equal(config.app, "agents");
for (const absent of ["project", "devView", "codebase", "compiler"]) assert.equal(config[absent], undefined, absent);
const origin = new URL(config.browser).origin;
const wires = new Set([config.agent.url, config.accounts.url]);
const base = "apps-" + randomBytes(6).toString("hex");
const MOSAIC = "Mosaic";
const SMALL = {key: "sketch_small", label: "Sketch small"};
const FULL = {key: "paint_full", label: "Paint full"};
const READ = {key: "board_read", label: "Board read"};
await mkdir(output, {recursive: true});

const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
const faults = [], sockets = new Set();

async function open(step) {
  const ctx = await browser.newContext({viewport: {width: 1330, height: 900}});
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => faults.push([step, e.name]));
  page.on("request", r => {
    const url = new URL(r.url());
    if (!["data:", "ws:", "wss:"].includes(url.protocol) && url.origin !== origin) faults.push([step, "origin", url.origin]);
  });
  page.on("response", r => { if (!r.ok() && !r.url().startsWith("data:")) faults.push([step, new URL(r.url()).pathname, r.status()]); });
  page.on("websocket", s => { sockets.add(s.url()); if (!wires.has(s.url())) faults.push([step, "socket", new URL(s.url()).origin]); });
  await page.goto(config.browser + "/");
  await page.getByLabel("Choose the connection file for this app").setInputFiles(file);
  await page.locator(".ticket, .rail-empty").first().waitFor();
  await page.getByText("Loading agents…").waitFor({state: "detached"});
  return page;
}

async function nothingKept(page) {
  assert.deepEqual(await page.evaluate(async () => [
    localStorage.length, sessionStorage.length, document.cookie,
    (await indexedDB.databases()).length,
    self.caches ? (await caches.keys()).length : 0,
    navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0,
  ]), [0, 0, "", 0, 0, 0]);
  assert.deepEqual(await page.context().cookies(), []);
  await page.context().close();
}

const facts = page => page.locator(".head .facts");
const access = page => page.locator("dialog.access");
const mosaic = page => access(page).locator(`section.app[aria-label="${MOSAIC}"]`);
const badge = (page, k) => mosaic(page).locator(`.perm[data-key="${k.key}"] .badge`);

async function openAgent(page, name) {
  await page.locator(`.ticket[data-name="${name}"]`).click();
  await page.locator(`.ticket[aria-current="true"][data-name="${name}"]`).waitFor();
}

async function openAccess(page) {
  await page.locator(".head").getByRole("button", {name: "Apps", exact: true}).click();
  await mosaic(page).getByRole("heading", {name: MOSAIC}).waitFor();
}

async function states(page) {
  const read = async k => (await badge(page, k).getAttribute("class")).replace("badge", "").trim();
  return {[SMALL.key]: await read(SMALL), [FULL.key]: await read(FULL), [READ.key]: await read(READ)};
}

async function allow(page, k) {
  await mosaic(page).getByRole("button", {name: `Allow ${MOSAIC} ${k.label}`, exact: true}).click();
  assert.equal(await badge(page, k).getAttribute("class"), "badge off");
  await mosaic(page).getByRole("group", {name: `Confirm ${k.label}`}).getByRole("button", {name: "Allow", exact: true}).click();
  await access(page).getByRole("status").getByText(`Allowed ${k.label}.`, {exact: true}).waitFor();
  await badge(page, k).and(page.locator(".on")).waitFor();
}

async function revoke(page, k) {
  await mosaic(page).getByRole("button", {name: `Revoke ${MOSAIC} ${k.label}`, exact: true}).click();
  await access(page).getByRole("status").getByText(`Revoked ${k.label}.`, {exact: true}).waitFor();
  await badge(page, k).and(page.locator(".off")).waitFor();
}

async function closeAccess(page) {
  await access(page).getByRole("button", {name: "Close", exact: true}).click();
  await page.locator("dialog[open]").waitFor({state: "detached"});
}

let name;
try {
  {
    const page = await open("grant");
    await page.getByRole("button", {name: "New agent"}).first().click();
    await page.getByText("Creating an agent is free. Your draft stays in this tab until you send it or reload.", {exact: true}).waitFor();
    await page.getByText("It starts with no app access. Allow apps after you create it.", {exact: true}).waitFor();
    await page.locator("input.name").fill(base);
    await page.locator(".composer").getByRole("button", {name: "Create agent", exact: true}).click();
    const current = page.locator('.ticket[aria-current="true"]');
    await current.waitFor();
    name = await current.getAttribute("data-name");
    assert.match(name, new RegExp(`^${base}-[0-9a-f]{16,}$`));
    await facts(page).getByRole("button", {name: "No app access", exact: true}).waitFor();
    assert.equal(await page.getByRole("textbox", {name: "Message"}).inputValue(), "");
    assert.deepEqual(sockets, wires);

    await openAccess(page);
    assert.deepEqual(await states(page), {[SMALL.key]: "off", [FULL.key]: "off", [READ.key]: "off"});
    await mosaic(page).locator(`.perm[data-key="${SMALL.key}"]`).getByText(`Separate from ${FULL.label}, which uses the same action. Each is allowed on its own.`, {exact: true}).waitFor();
    await mosaic(page).locator(`.perm[data-key="${FULL.key}"]`).getByText(`Separate from ${SMALL.label}, which uses the same action. Each is allowed on its own.`, {exact: true}).waitFor();
    await page.screenshot({path: resolve(output, "access-off.png")});
    await mosaic(page).getByRole("button", {name: `Allow ${MOSAIC} ${SMALL.label}`, exact: true}).click();
    await mosaic(page).getByRole("group", {name: `Confirm ${SMALL.label}`}).getByRole("button", {name: "Cancel", exact: true}).click();
    assert.equal(await badge(page, SMALL).getAttribute("class"), "badge off");
    await allow(page, SMALL);
    await allow(page, FULL);
    assert.deepEqual(await states(page), {[SMALL.key]: "on", [FULL.key]: "on", [READ.key]: "off"});
    await mosaic(page).getByText("2 of 3 allowed", {exact: true}).waitFor();
    await page.screenshot({path: resolve(output, "access-two.png")});
    await closeAccess(page);
    await facts(page).getByRole("button", {name: `Apps: ${MOSAIC}`, exact: true}).waitFor();
    await page.locator(".composer").getByText(`Apps on: ${MOSAIC}`, {exact: true}).waitFor();
    await nothingKept(page);
  }
  {
    const page = await open("reload");
    await openAgent(page, name);
    await facts(page).getByRole("button", {name: `Apps: ${MOSAIC}`, exact: true}).waitFor();
    await openAccess(page);
    assert.deepEqual(await states(page), {[SMALL.key]: "on", [FULL.key]: "on", [READ.key]: "off"});
    await revoke(page, FULL);
    assert.deepEqual(await states(page), {[SMALL.key]: "on", [FULL.key]: "off", [READ.key]: "off"});
    await mosaic(page).getByText("1 of 3 allowed", {exact: true}).waitFor();
    await page.screenshot({path: resolve(output, "access-sibling.png")});
    await closeAccess(page);
    await facts(page).getByRole("button", {name: `Apps: ${MOSAIC}`, exact: true}).waitFor();
    await nothingKept(page);
  }
  {
    const page = await open("revoke");
    await openAgent(page, name);
    await openAccess(page);
    assert.deepEqual(await states(page), {[SMALL.key]: "on", [FULL.key]: "off", [READ.key]: "off"});
    await revoke(page, SMALL);
    assert.deepEqual(await states(page), {[SMALL.key]: "off", [FULL.key]: "off", [READ.key]: "off"});
    await mosaic(page).getByText("Nothing allowed", {exact: true}).waitFor();
    await closeAccess(page);
    await facts(page).getByRole("button", {name: "No app access", exact: true}).waitFor();
    await page.locator(".log").getByText("No messages yet.", {exact: true}).waitFor();
    await page.locator(".head").getByRole("button", {name: "Remove", exact: true}).click();
    await page.locator("dialog[open]").getByRole("button", {name: "Remove", exact: true}).click();
    await page.locator(`.ticket[data-name="${name}"]`).waitFor({state: "detached"});
    name = null;
    await nothingKept(page);
  }
  {
    const page = await open("removed");
    assert.equal(await page.locator(`.ticket[data-name^="${base}-"]`).count(), 0);
    await nothingKept(page);
  }
  assert.deepEqual(faults, []);
  console.log("Owner allowed two Mosaic keys on one action, saw them after a fresh sign-in, revoked one with its sibling kept, then removed all access.");
} catch (error) {
  console.error("page faults:", faults, name ? "left agent " + name : "");
  throw error;
} finally {
  await browser.close();
}
