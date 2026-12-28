// Load the emitted app and SDK modules. Keep connections and replies in memory.
import {activate, graphicsArgs, role} from "../essentials-ui/playwright.mjs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readdir, readFile, stat} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";
import {catalog} from "../home/catalog.js";
import {projectSDK, source, tip} from "./project-sdk.mjs";

const root = resolve(process.argv[2] || "out/essentials");
const rows = catalog(JSON.parse(await readFile(resolve(root, "catalog.json"))), new URL("https://home.example.test"));
assert.deepEqual(rows.map(row => row.name), ["Conversation", "Inbox", "Surface"]);
const sites = new Map();
for (const row of rows) {
  const name = row.name.toLowerCase();
  const origin = new URL(row.view);
  assert.equal(origin.protocol, "https:");
  assert.equal(origin.pathname, "/");
  assert.equal(origin.hostname.split(".")[0], name);
  const path = resolve(root, name, "web");
  const routes = new Set((await readFile(resolve(path, "routes"), "utf8")).split("|"));
  for (const asset of ["host.js", "dist/sdk/compute.wasm", "dist/ui_host_web/web/host.js"]) {
    assert.ok(routes.has("essentials-ui/" + asset), name + " missing " + asset);
  }
  assert.ok(![...routes].some(file => /editor|workspace|analysis|compiler/.test(file)));
  const components = name === "conversation" ? ["accounts", "agent", "client"] : ["client", "codebase"];
  assert.deepEqual((await readdir(resolve(path, "sdk"))).sort(), components);
  for (const component of components) {
    const prefix = "sdk/" + component + "/";
    const modules = JSON.parse(await readFile(resolve(path, prefix + "modules.json"), "utf8"));
    for (const module of modules) if (module.endsWith(".js")) routes.add(prefix + module);
  }
  sites.set(new URL(row.view).origin, {path, routes});
}
// PlaceAssets use Hirsel's length-delimited hirsel.text.v1 digest.
function assetDigest(bytes) {
  const hash = createHash("sha256");
  for (const field of [Buffer.from("hirsel.text.v1"), bytes]) {
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(field.length));
    hash.update(length).update(field);
  }
  return hash.digest("hex");
}

// Check stock inspection against every generated file before exercising the pages.
if (process.argv[3]) {
  const inspected = JSON.parse(await readFile(process.argv[3], "utf8"));
  assert.equal(inspected.exit, 0);
  assert.deepEqual(inspected.result.selected, ["conversation", "hub", "inbox", "surface"]);
  const expected = [];
  for (const row of rows) {
    const owner = row.name.toLowerCase();
    const dir = sites.get(new URL(row.view).origin).path;
    assert.ok(inspected.result.requested_grants[owner].includes('ReadOnlyDir("web")'));
    for (const name of await readdir(dir, {recursive:true})) {
      const file = await stat(resolve(dir, name));
      if (file.isFile()) {
        const digest = assetDigest(await readFile(resolve(dir, name)));
        expected.push([owner, "out/essentials/"+owner+"/web/"+name, "assets/web/"+name, file.size, digest]);
      }
    }
  }
  const assets = inspected.result.ship.files.filter(file => file.reason === "PlaceAssets");
  assert.deepEqual(assets.map(f => [f.owner, f.source, f.destination, f.len, f.digest]).sort(), expected.sort());
}

const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  args: graphicsArgs,
  executablePath: resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
const faults = [];
const sdk = {
  "/sdk/codebase/entries.js": projectSDK,
  "/sdk/client/live.js": `export class Client {
    static open({identity, kinds, wants, stubs}) {
      if (!identity || !stubs.length || stubs.length !== wants.length || stubs.length !== kinds.length) {
        throw new Error("Missing generated entry descriptors");
      }
      return new Client();
    }
    state = "Ready"; observe() { return () => {}; } observeState() { return () => {}; }
    whenReady() {} close() {}
  }`,
  "/sdk/agent/entries.js": `window.calls = [];
    export function bind() {
      const entries = {sessions() {window.calls.push("sessions"); return {tag:"Returned",value:{tag:"Ok",value:[]}};}};
      return {call:{modules:{main:{entries}}},subscribeDecoded:{modules:{}}};
    }`,
  "/sdk/accounts/entries.js": `export function bind() {
    const entries = {status:()=>({tag:"Returned",value:{tag:"Ok",value:{state:{tag:"Disconnected"},offer:{model:"",generation:0n},used:0n,limit:0n}}})};
    return {call:{modules:{main:{entries}}},subscribeDecoded:{modules:{}}};
  }`,
};
function service(aud, sub) {
  const payload = {iss:"keld", aud, sub, exp:Math.floor(Date.now()/1000) + 60};
  return {url:"wss://" + aud + ".example.test/hirsel",
    token:"test." + Buffer.from(JSON.stringify(payload)).toString("base64url") + ".fixture"};
}
async function signIn(page, app, fields) {
  const browser = new URL(rows.find(row => row.name.toLowerCase() === app).view).origin;
  const input = page.locator("input[type=file]");
  await input.waitFor();
  assert.equal(await page.evaluate(() => window.opener), null);
  const profile = {app, browser, project:"Home", version:1, ...fields};
  await input.setInputFiles({name:app+".json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(profile))});
}
async function follow(page, name) {
  const link = role(page, "link", name);
  const url = await link.getAttribute("data-href");
  assert.ok(decodeURIComponent(url).includes(tip));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const [next] = await Promise.all([page.context().waitForEvent("page"), activate(page, name, "link")]);
  await next.waitForLoadState("domcontentloaded");
  await page.close();
  return next;
}
try {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({viewport:{width,height:820}, hasTouch:width === 390, deviceScaleFactor:width === 390 ? 2 : 1, colorScheme:width === 390 ? "dark" : "light"});
    context.setDefaultTimeout(8000);
    context.on("page", page => page.on("pageerror", e => faults.push(e.message)));
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      const site = sites.get(url.origin);
      const file = url.pathname.slice(1) || "index.html";
      const stub = !url.search && sdk[url.pathname];
      if (!site || (file !== "index.html" && !site.routes.has(file))) {
        faults.push(url.href);
        return route.abort();
      }
      const path = resolve(site.path, file);
      if (stub) {
        // Keep the generated imports and identity. Override only Client.open and the bound services.
        const body = 'export * from "' + url.pathname + '?generated";\n' + stub;
        return route.fulfill({contentType:"text/javascript", body});
      }
      return route.fulfill({path, headers:{"Content-Security-Policy":
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
    });
    const inbox = await context.newPage();
    await inbox.goto(rows[1].view);
    await signIn(inbox, "inbox", {codebase:service("codebase", "reader:dev"), surfaceView:rows[2].view});
    await role(inbox, "heading", "menu-search").waitFor();
    assert.deepEqual(await inbox.evaluate(() => window.writes), []);
    const surface = await follow(inbox, "Review menu-search in Surface");
    await signIn(surface, "surface", {codebase:service("codebase", "owner"), conversationView:rows[0].view});
    await surface.getByRole("heading", {name:"menu-search"}).waitFor();
    assert.equal(surface.url(), rows[2].view);
    await activate(surface, "Added menu.js");
    await role(surface, "group", "menu.js").getByText(source.trim()).waitFor();
    await activate(surface, "Land proposal…");
    await activate(surface, "Cancel");
    assert.deepEqual(await surface.evaluate(() => window.writes), []);
    const chat = await follow(surface, "Discuss ↗");
    await signIn(chat, "conversation", {agent:service("agent","personal"), accounts:service("accounts","viewer"), surfaceView:rows[2].view});
    await chat.getByText(/Saved context · menu-search/).waitFor().catch(async error => {
      console.error({width, faults, text:await chat.locator("body").innerText()});
      throw error;
    });
    assert.equal(chat.url(), rows[0].view);
    assert.deepEqual(await chat.evaluate(() => window.calls), ["sessions"]);
    assert.ok(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await context.close();
  }
  assert.deepEqual(faults, []);
  console.log("Hirsel UI with simulated services passed on desktop and phone. No writes or automatic sends.");
} finally {
  await browser.close();
}
