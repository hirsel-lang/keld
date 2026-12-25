// Two devices on one real Mosaic Place under `hirsel dev`.
// Covers live arrival, a stale stroke kept off another device's tiles, undo across
// devices, rewinding history, touch painting, and refusal of the wrong subject.
//
//   node tests/mosaic.live.mjs stage DIR
//     DIR/ws is the mosaic package trusting only a fresh key and http://mosaic.localhost.
//   hirsel sdk ts DIR/ws/place --frozen --browser-only --output DIR/web/sdk/mosaic
//   hirsel dev DIR/ws/place --port PORT --no-reload
//   node tests/mosaic.live.mjs drive DIR ws://127.0.0.1:PORT/hirsel OUTPUT_DIR
//   After restarting the same Place on the same store:
//     node tests/mosaic.live.mjs verify DIR ws://127.0.0.1:PORT/hirsel
//
// Drive and verify record the acknowledged board in DIR/kept.json, and verify requires it.
// The drive step expects a fresh store and starts one sandboxed Chrome with two contexts.
import assert from "node:assert/strict";
import {createPrivateKey, generateKeyPairSync, sign} from "node:crypto";
import {existsSync} from "node:fs";
import {cp, mkdir, readFile, rename, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import {join, resolve} from "node:path";
import {pathToFileURL} from "node:url";

const [mode, dir, url, output] = process.argv.slice(2);
const repo = resolve(import.meta.dirname, "..");
const origin = "http://mosaic.localhost";
const W = 24;

if (mode === "stage" && dir) {
  await mkdir(dir, {mode: 0o700});
  const ws = join(dir, "ws");
  await cp(join(repo, "mosaic"), ws, {recursive: true, filter: src => !src.includes(".hirsel-dev") && !src.endsWith("/web")});
  const {publicKey, privateKey} = generateKeyPairSync("ed25519");
  const pub = publicKey.export({format: "jwk"});
  await writeFile(join(dir, "key.json"), JSON.stringify(privateKey.export({format: "jwk"})), {mode: 0o600});
  const jwks = JSON.stringify({keys: [{kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pub.x}]});
  const trust = join(ws, "place/trust.hirsel");
  const source = await readFile(trust, "utf8");
  const empty = JSON.stringify('{"keys":[]}');
  const issuer = `pub const ISSUER_JWKS: String = ${empty}`;
  assert.ok(source.includes(issuer) && source.includes("list.new()"));
  assert.ok(source.includes(`pub const SESSION_JWKS: String = ${empty}`));
  await writeFile(trust, source
    .replace(issuer, `pub const ISSUER_JWKS: String = ${JSON.stringify(jwks)}`)
    .replace("list.new()", `[${JSON.stringify(origin)}]`));
  // wire.js reaches the generated client at ../sdk/client, so the page root mirrors that.
  await mkdir(join(dir, "web/bindings"), {recursive: true});
  await cp(join(repo, "dev/bindings/wire.js"), join(dir, "web/bindings/wire.js"));
  process.exit(0);
}
assert.ok(dir && url && (mode === "drive" ? output : mode === "verify" && !output),
  "Usage: node tests/mosaic.live.mjs stage DIR | drive DIR URL OUTPUT_DIR | verify DIR URL");
const priv = createPrivateKey({key: JSON.parse(await readFile(join(dir, "key.json"), "utf8")), format: "jwk"});
const b64 = s => Buffer.from(s).toString("base64url");
function token(sub = "artist") {
  const head = b64(JSON.stringify({alg: "EdDSA", typ: "JWT"}));
  const body = b64(JSON.stringify({iss: "hirsel-os", aud: "mosaic", sub, exp: Math.floor(Date.now() / 1000) + 3600}));
  return head + "." + body + "." + sign(null, Buffer.from(head + "." + body), priv).toString("base64url");
}
const web = join(dir, "web");
const sdkDir = join(web, "sdk");
let browser = null;
const faults = [];
const pages = [];

function until(what, check, ms = 15000) {
  return new Promise((ok, fail) => {
    const started = Date.now();
    const tick = () => {
      let value;
      try { value = check(); } catch (error) { return fail(error); }
      if (value) return ok(value);
      if (Date.now() - started > ms) return fail(new Error("Timed out waiting for " + what));
      setTimeout(tick, 25);
    };
    tick();
  });
}

const sdk = await import(pathToFileURL(join(sdkDir, "mosaic/entries.js")));
const {connect} = await import(pathToFileURL(join(web, "bindings/wire.js")));
const {Session} = await import(pathToFileURL(join(repo, "mosaic/web/model.js")));
const open = async device => new Session(await connect(sdk, "mosaic", url, token()), {device}).open();
async function keep(record) {
  await writeFile(join(dir, "kept.json.part"), JSON.stringify(record));
  await rename(join(dir, "kept.json.part"), join(dir, "kept.json"));
}

if (mode === "verify") {
  const kept = JSON.parse(await readFile(join(dir, "kept.json"), "utf8"));
  const session = await open("Returning");
  assert.equal(session.version, kept.version);
  assert.deepEqual([...session.display().entries()].filter(([, colour]) => colour !== 0), kept.painted);
  assert.deepEqual(session.strokes.map(s => [s.version, s.device, s.undoneBy !== null]), kept.strokes);
  await assert.rejects(connect(sdk, "mosaic", url, token("owner")), {code: "unavailable"});

  // The board still accepts strokes, and the next start must show this one too.
  const at = 200 + kept.version;
  assert.equal(session.display()[at], 0);
  session.paint([{at, from: 0, to: 7}]);
  await until("the stroke after restart", () => !session.pending() && session.version === kept.version + 1);
  assert.equal(session.display()[at], 7);
  await keep({
    version: kept.version + 1,
    painted: [...kept.painted, [at, 7]].sort(([a], [b]) => a - b),
    strokes: [...kept.strokes, [kept.version + 1, "Returning", false]],
  });
  await session.close();
  console.log("Mosaic restart: the board, its history and the refused subject survived");
  process.exit(0);
}
await mkdir(output, {recursive: true});
const {chromium} = await import("playwright-core");

try {

  // A device whose view lags paints over a cell another device just changed. The Place
  // refuses that cell, keeps the other device's colour, and the rest of the stroke lands.
  const lag = await open("Lagging");
  const quick = await open("Quick");
  let held = null;
  lag.onBoard = rows => { held = rows; };
  quick.paint([{at: 1, from: 0, to: 5}]);
  await until("the quick stroke", () => quick.version === 1 && !quick.pending());
  const clashes = [];
  lag.subscribe(e => { if (e.type === "clash") clashes.push(e.cells); });
  lag.paint([0, 1, 2].map(at => ({at, from: 0, to: 9})));
  await until("the lagging stroke to settle", () => !lag.pending());
  delete lag.onBoard;
  lag.onBoard(held);
  await until("both devices at v2", () => lag.version === 2 && quick.version === 2);
  assert.deepEqual(clashes, [[1]]);
  for (const s of [lag, quick]) assert.deepEqual([...s.display().slice(0, 3)], [9, 5, 9]);
  assert.deepEqual(quick.strokes.at(-1).pixels.map(p => p.at), [0, 2]);
  assert.equal(quick.strokes.at(-1).device, "Lagging");
  await lag.close();
  await quick.close();

  // Two browsers, a desktop and a phone, both under the page's own CSP.
  const files = new Map([
    ["index.html", join(repo, "mosaic/web/index.html")],
    ...["entry.js", "app.js", "app.css", "model.js"].map(f => [f, join(repo, "mosaic/web", f)]),
    ["bindings/wire.js", join(web, "bindings/wire.js")],
  ]);
  const startStub = `export async function start(mount) {
    const p = new URLSearchParams(location.hash.slice(1));
    const sdk = {mosaic: await import("../sdk/mosaic/entries.js")};
    await mount(document.getElementById("app"), {mosaic: {url: p.get("url"), token: p.get("token"), sub: "artist"}}, sdk);
  }`;
  browser = await chromium.launch({
    headless: true, chromiumSandbox: true,
    executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
  });
  async function device(name, options, sub = "artist") {
    // The test page is routed, so Chrome treats it as public and asks before it reaches loopback.
    const context = await browser.newContext({...options, permissions: ["local-network-access"]});
    await context.route(origin + "/**", route => {
      const path = new URL(route.request().url()).pathname.slice(1) || "index.html";
      if (path === "bindings/start.js") return route.fulfill({contentType: "text/javascript", body: startStub});
      const file = path.startsWith("sdk/") ? join(sdkDir, path.slice(4)) : files.get(path);
      assert.ok(file && existsSync(file), "Unexpected asset " + path);
      return route.fulfill({path: file});
    });
    const page = await context.newPage();
    pages.push([name, page]);
    page.on("pageerror", e => faults.push(name + ": " + e.message));
    page.on("console", m => { if (m.type() === "error") faults.push(name + ": " + m.text()); });
    await page.goto(`${origin}/#url=${encodeURIComponent(url)}&token=${encodeURIComponent(token(sub))}`);
    return page;
  }
  const tile = (page, at) => page.locator(".mz-tile").nth(at);
  const colours = (page, cells) => page.$$eval(".mz-tile", (tiles, cells) => cells.map(i => Number(tiles[i].dataset.c)), cells);

  const desk = await device("desk", {viewport: {width: 1280, height: 860}, colorScheme: "dark"});
  const phone = await device("phone", {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2});
  for (const [page, name] of [[desk, "Desk"], [phone, "Phone"]]) {
    await page.locator(".mz-live[data-state=open]").waitFor();
    await page.locator(".mz-device input").fill(name);
    await page.locator(".mz-device input").press("Tab");
  }
  assert.deepEqual(await colours(phone, [0, 1, 2]), [9, 5, 9]);

  // Desk drags a Poppy stroke along row 3. Phone sees it arrive, attributed to Desk.
  const row = [2, 3, 4, 5, 6, 7].map(x => 3 * W + x);
  await desk.getByRole("radio", {name: "Poppy"}).click();
  const box = await desk.locator(".mz-grid").boundingBox();
  const centre = at => [box.x + ((at % W) + 0.5) * box.width / W, box.y + (Math.floor(at / W) + 0.5) * box.height / 18];
  await desk.mouse.move(...centre(row[0]));
  await desk.mouse.down();
  await desk.mouse.move(...centre(row.at(-1)), {steps: 4});
  await desk.mouse.up();
  await phone.waitForFunction(cells => cells.every(i => document.querySelectorAll(".mz-tile")[i].dataset.c === "3"), row);
  const top = phone.locator(".mz-h-row").first();
  assert.match(await top.innerText(), /Painted 6 tiles[\s\S]*v3 · Desk/);
  await desk.screenshot({path: join(output, "desk.png")});
  await phone.screenshot({path: join(output, "phone.png"), fullPage: true});

  // Phone undoes Desk's stroke. Desk's tiles clear, and Desk has nothing left to undo.
  await top.getByRole("button", {name: "Undo v3"}).click();
  await desk.waitForFunction(cells => cells.every(i => document.querySelectorAll(".mz-tile")[i].dataset.c === "0"), row);
  assert.match(await desk.locator(".mz-h-row").first().innerText(), /Undid v3 · 6 tiles[\s\S]*v4 · Phone/);
  await desk.waitForFunction(() => document.querySelector(".mz-history-btns [aria-label=Undo]").disabled);

  // Rewinding the phone to v3 shows Desk's stroke again; v1 shows only the first tile.
  await phone.locator(".mz-scrub input").fill("3");
  assert.deepEqual(await colours(phone, [0, 1, 2, ...row]), [9, 5, 9, 3, 3, 3, 3, 3, 3]);
  await phone.locator(".mz-scrub input").fill("1");
  assert.deepEqual(await colours(phone, [0, 1, 2, ...row]), [0, 5, 0, 0, 0, 0, 0, 0, 0]);
  assert.match(await phone.locator(".mz-scrub output").innerText(), /^v1 of 4$/);
  await phone.screenshot({path: join(output, "phone-past.png"), fullPage: true});
  await phone.getByRole("button", {name: "Back to now"}).click();
  assert.deepEqual(await colours(phone, [0, 1, 2, ...row]), [9, 5, 9, 0, 0, 0, 0, 0, 0]);

  // The phone's brush paints only what it touched and shows up on the desk.
  await phone.getByRole("radio", {name: "Sky"}).click();
  const pbox = await phone.locator(".mz-grid").boundingBox();
  await phone.touchscreen.tap(pbox.x + 10.5 * pbox.width / W, pbox.y + 9.5 * pbox.height / 18);
  await desk.waitForFunction(() => document.querySelectorAll(".mz-tile")[9 * 24 + 10].dataset.c === "8");
  assert.equal(await tile(desk, 9 * W + 10).getAttribute("data-c"), "8");

  // A signed credential for another subject never opens the board.
  await desk.context().close();
  const owner = await device("owner", {viewport: {width: 800, height: 600}}, "owner");
  await owner.getByText("Mosaic is not reachable").waitFor();
  assert.equal(await owner.locator(".mz-grid").count(), 0);
  const refusals = faults.filter(f => f.startsWith("owner: "));
  assert.deepEqual(faults.filter(f => !refusals.includes(f)), []);
  await keep({
    version: 5,
    painted: [[0, 9], [1, 5], [2, 9], [9 * W + 10, 8]],
    strokes: [[1, "Quick", false], [2, "Lagging", false], [3, "Desk", true], [4, "Phone", false], [5, "Phone", false]],
  });
  console.log("Mosaic live: guarded clash, live arrival, cross-device undo, rewind, touch paint and refusal passed");
} catch (error) {
  for (const [name, page] of pages) {
    const text = await page.locator("#app").innerText({timeout: 1000}).catch(() => "(closed)");
    console.error("--- " + name + "\n" + text.slice(0, 400));
  }
  console.error("faults:", faults);
  throw error;
} finally {
  await browser?.close();
}
