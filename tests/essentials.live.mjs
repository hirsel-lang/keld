// Proposal to landing across Inbox and Surface on one real Codebase Place under `hirsel dev`.
// Covers live arrival, read-only review, a confirmation contested by another writer, refusal
// of the wrong credentials and exact readback of the landed tree. No model is involved.
//
//   node tests/essentials.live.mjs stage DIR
//     DIR/ws is the Codebase package trusting only a fresh key and the two page origins.
//   From DIR, since Hirsel takes paths below its working directory:
//     hirsel lock ws --offline
//     hirsel sdk ts ws/place --frozen --browser-only --output web/sdk/codebase
//     hirsel dev ws/place --port PORT --no-reload
//   node tests/essentials.live.mjs drive DIR ws://127.0.0.1:PORT/hirsel OUTPUT_DIR [--bundle out/essentials]
//   After restarting the same Place on the same store:
//     node tests/essentials.live.mjs verify DIR ws://127.0.0.1:PORT/hirsel
//
// Drive and verify each end on a newly acknowledged proposal, recorded in DIR/kept.json.
// Verify requires everything recorded there, so a caller may kill the Place as soon as
// either step exits. The drive step expects a fresh store. Pages come from the staged sources, or from an
// assembled bundle whose generated SDK matches the served Place.
import assert from "node:assert/strict";
import {createHash, createPrivateKey, generateKeyPairSync, sign} from "node:crypto";
import {existsSync} from "node:fs";
import {cp, mkdir, readFile, readdir, rename, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";

const repo = resolve(import.meta.dirname, "..");
const origins = {inbox: "http://inbox.localhost", surface: "http://surface.localhost"};
const usage = "Usage: node tests/essentials.live.mjs stage DIR | drive DIR URL OUTPUT_DIR [--bundle BUNDLE_DIR] | verify DIR URL";
const change = "improve-greeting";

const manifest = version => `pkg_v1.Package(
    name: "local/greeting",
    version: "${version}",
    min_hirsel: "0.6.0",
    charge: ChargeV1,
    sources: [("greeting.hirsel", "greeting")],
    dependencies: [("std", Toolchain(package: "std", major: 1, authority: []))],
)
`;
const samples = {
  "sample-v1": {
    "hirsel.hdata": manifest("1.0.0"),
    "greeting.hirsel": 'pub fn greeting(name: String) -> String {\n    "Hello, \\(name)"\n}\n',
  },
  "sample-v2": {
    "hirsel.hdata": manifest("1.0.0"),
    "greeting.hirsel": 'pub fn greeting(name: String) -> String {\n    "Hello, \\(name)!"\n}\n',
    "docs/notes.md": "Greetings now end with an exclamation mark.\n",
  },
  "sample-v3": {
    "hirsel.hdata": manifest("1.1.0"),
    "greeting.hirsel": 'pub fn greeting(name: String) -> String {\n    if string.is_empty(name) {\n        return "Hello!"\n    }\n    "Hello, \\(name)!"\n}\n',
  },
};

async function stage(dir) {
  await mkdir(dir, {mode: 0o700});
  const ws = join(dir, "ws");
  for (const member of ["lib", "place"]) {
    await cp(join(repo, "dev/codebase", member), join(ws, member), {recursive: true, filter: src => !src.includes(".hirsel-dev")});
  }
  await writeFile(join(ws, "hirsel.hdata"), 'pkg_v1.Workspace(\n    members: ["lib", "place"],\n)\n');

  const {publicKey, privateKey} = generateKeyPairSync("ed25519");
  await writeFile(join(dir, "key.json"), JSON.stringify(privateKey.export({format: "jwk"})), {mode: 0o600});
  const jwks = JSON.stringify({keys: [{kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: publicKey.export({format: "jwk"}).x}]});
  const trust = join(ws, "place/trust.hirsel");
  const source = await readFile(trust, "utf8");
  const issuer = `pub const ISSUER_JWKS: String = ${JSON.stringify('{"keys":[]}')}`;
  assert.ok(source.includes(issuer) && source.includes("list.new()"));
  assert.ok(source.includes('pub const SESSION_JWKS: String = ""'));
  await writeFile(trust, source
    .replace(issuer, `pub const ISSUER_JWKS: String = ${JSON.stringify(jwks)}`)
    .replace("list.new()", "[" + Object.values(origins).map(o => JSON.stringify(o)).join(", ") + "]"));

  for (const [name, files] of Object.entries(samples)) {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name, path)), {recursive: true});
      await writeFile(join(dir, name, path), text);
    }
  }

  // wire.js reaches the generated client at ../sdk/client, so DIR/web mirrors a page root.
  await mkdir(join(dir, "web/bindings"), {recursive: true});
  await mkdir(join(dir, "web/sdk"));
  await cp(join(repo, "dev/bindings/wire.js"), join(dir, "web/bindings/wire.js"));
  for (const app of Object.keys(origins)) {
    const page = join(dir, "pages", app, "web");
    await cp(join(repo, app, "web"), page, {recursive: true});
    await cp(join(repo, "web/lib"), join(page, "web/lib"), {recursive: true});
    await mkdir(join(page, "bindings"));
    for (const name of ["codebase.js", "project.js", "start.js", "wire.js"]) {
      await cp(join(repo, "dev/bindings", name), join(page, "bindings", name));
    }
    // The same registration bundle/views.hirsel emits.
    await writeFile(join(page, "bindings/view.js"),
      `export const view = Object.freeze({app: "${app}", load: async () => ({codebase: await import("../sdk/codebase/entries.js")})});\n`);
  }
}

const sha = bytes => createHash("sha256").update(bytes).digest("hex");

async function tree(root) {
  const files = new Map();
  for (const entry of await readdir(root, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(path.slice(root.length + 1), new Uint8Array(await readFile(path)));
  }
  return files;
}

function edits(from, to) {
  const writes = [];
  for (const [path, bytes] of to) {
    if (!from.has(path) || sha(from.get(path)) !== sha(bytes)) writes.push({path, kind: "file", bytes});
  }
  for (const path of from.keys()) if (!to.has(path)) writes.push({path, delete: true});
  return writes;
}

// Clients of one staged Place, and the record of what it acknowledged.
async function project(dir, url) {
  const {Codebase} = await import("../dev/bindings/codebase.js");
  const {ref} = await import("../dev/bindings/wire.js");
  const web = join(dir, "web");
  const sdk = await import(pathToFileURL(join(web, "sdk/codebase/entries.js")));
  const {connect} = await import(pathToFileURL(join(web, "bindings/wire.js")));
  const issuer = createPrivateKey({key: JSON.parse(await readFile(join(dir, "key.json"), "utf8")), format: "jwk"});
  const {privateKey: stranger} = generateKeyPairSync("ed25519");
  const b64 = text => Buffer.from(text).toString("base64url");
  const token = (sub, {aud = "codebase", unknown = false} = {}) => {
    const unsigned = b64(JSON.stringify({alg: "EdDSA", typ: "JWT"})) + "." +
      b64(JSON.stringify({iss: "hirsel-os", aud, sub, exp: Math.floor(Date.now() / 1000) + 3000}));
    return unsigned + "." + sign(null, Buffer.from(unsigned), unknown ? stranger : issuer).toString("base64url");
  };
  const clients = [];
  const open = async sub => {
    const client = new Codebase(await connect(sdk, "codebase", url, token(sub)), sub, "Greeting");
    clients.push(client);
    return client.open();
  };
  const head = async client => ref(await client.wire.read("read_head", "main"));
  const proposalState = async (client, id) => (await client.wire.read("read_proposal", BigInt(id))).state.tag;
  const save = async (client, name, expected, from, to) => {
    const saved = await client.write({change: name, expected, writes: edits(from, to)});
    assert.equal(saved.outcome, "saved");
    return {tip: saved.tip, id: await client.propose({change: name, expected: saved.tip})};
  };
  const matches = async (client, rev, files) => {
    const entries = await client.revision(rev);
    assert.deepEqual(entries.map(e => [e.path, e.kind, e.file]).sort(),
      [...files].map(([path, bytes]) => [path, "file", sha(bytes)]).sort());
    for (const entry of entries) assert.equal(sha(await client.file(entry.file)), sha(files.get(entry.path)));
  };
  const refuseStrangers = async () => {
    for (const credential of [token("owner", {aud: "mosaic"}), token("visitor"), token("owner", {unknown: true})]) {
      await assert.rejects(connect(sdk, "codebase", url, credential), {code: "unavailable"});
    }
  };
  // Leaves one acknowledged proposal pending. `sample` is the tree now on main.
  const keep = async (owner, sample, settled) => {
    const current = await head(owner);
    const next = sample === "sample-v3" ? "sample-v2" : "sample-v3";
    const name = "kept-" + current.generation;
    const from = await owner.openChange({name, target: "main"});
    const {id} = await save(owner, name, from, await tree(join(dir, sample)), await tree(join(dir, next)));
    const record = {head: current, sample, settled, pending: {id, sample: next}};
    await writeFile(join(dir, "kept.json.part"), JSON.stringify(record));
    await rename(join(dir, "kept.json.part"), join(dir, "kept.json"));
  };
  const close = () => Promise.all(clients.map(client => client.close()));
  return {token, open, head, proposalState, save, matches, refuseStrangers, keep, close};
}

// The Place has restarted: what it acknowledged is still there and nobody gained a right.
async function verify(dir, url) {
  const {open, head, proposalState, matches, refuseStrangers, keep, close} = await project(dir, url);
  try {
    const kept = JSON.parse(await readFile(join(dir, "kept.json"), "utf8"));
    const {id, sample} = kept.pending;
    const [owner, reader] = [await open("owner"), await open("reader:dev")];
    assert.deepEqual(await head(reader), kept.head);
    await matches(reader, kept.head.rev, await tree(join(dir, kept.sample)));
    for (const [settled, state] of kept.settled) assert.equal(await proposalState(reader, settled), state);
    assert.equal(await proposalState(reader, id), "Pending");

    await refuseStrangers();
    await assert.rejects(reader.land({target: "main", expected: kept.head, proposal: id}), {code: "forbidden"});
    assert.deepEqual(await head(reader), kept.head);
    assert.equal(await proposalState(reader, id), "Pending");

    // The surviving proposal is usable, not merely listed.
    const landed = await owner.land({target: "main", expected: kept.head, proposal: id});
    assert.equal(landed.generation, kept.head.generation + 1);
    assert.deepEqual(await head(reader), landed);
    await matches(reader, landed.rev, await tree(join(dir, sample)));
    await keep(owner, sample, [...kept.settled, [id, "Accepted"]]);
    console.log("Essentials restart: main, file contents, proposals and refused rights survived");
  } finally {
    await close();
  }
}

// The page headers the installed Desktop Place sends.
async function desktopHeaders() {
  const source = await readFile(join(repo, "dev/desktop/place/main.hirsel"), "utf8");
  return Object.fromEntries(["Referrer-Policy", "Cross-Origin-Opener-Policy", "Content-Security-Policy"].map(name => {
    const value = source.match(new RegExp(`b"${name}",\\s*b"([^"]*)"`));
    assert.ok(value, "Desktop no longer sets " + name);
    return [name, value[1]];
  }));
}

async function drive(dir, url, output, bundle) {
  await mkdir(output, {recursive: true});
  const {chromium} = await import("playwright-core");
  const {ref} = await import("../dev/bindings/wire.js");
  const web = join(dir, "web");
  if (bundle) {
    for (const app of Object.keys(origins)) {
      assert.equal(sha(await readFile(join(bundle, app, "web/sdk/codebase/entries.js"))),
        sha(await readFile(join(web, "sdk/codebase/entries.js"))), app + " was bundled for a different Codebase Place");
    }
  }

  const {token, open, head, proposalState, save, matches, refuseStrangers, keep, close} = await project(dir, url);
  const [v1, v2, v3] = await Promise.all(Object.keys(samples).map(name => tree(join(dir, name))));
  const text = (files, path) => Buffer.from(files.get(path)).toString("utf8");

  let browser;
  const pages = [];
  const faults = [];
  try {
    const owner = await open("owner");
    const reader = await open("reader:dev");

    const empty = ref(await owner.wire.call("create_target", {name: "main"}));
    const seed = await save(owner, "seed", await owner.openChange({name: "seed", target: "main"}), new Map(), v1);
    const base = await owner.land({target: "main", expected: empty, proposal: seed.id});
    const headers = await desktopHeaders();
    browser = await chromium.launch({
      headless: true, chromiumSandbox: true,
      executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
    });

    const context = async (name, options = {}) => {
      // Routed pages count as public, so Chrome asks before they reach loopback.
      const context = await browser.newContext({viewport: {width: 1280, height: 860}, permissions: ["local-network-access"], ...options});
      context.setDefaultTimeout(15000);
      await context.route("**/*", route => {
        const target = new URL(route.request().url());
        const app = Object.keys(origins).find(key => origins[key] === target.origin);
        const path = target.pathname.slice(1) || "index.html";
        const file = app && (path.startsWith("sdk/") && !bundle ? join(web, path) : join(bundle ?? join(dir, "pages"), app, "web", path));
        if (!file || !existsSync(file)) {
          faults.push(name + ": unexpected request " + target.href);
          return route.abort();
        }
        return route.fulfill({path: file, headers});
      });
      context.on("page", page => {
        pages.push([name, page]);
        page.on("pageerror", e => faults.push(name + ": " + e.message));
        page.on("console", m => { if (m.type() === "error") faults.push(name + ": " + m.text()); });
      });
      return context;
    };
    const signIn = async (page, app, credential, extra = {}) => {
      const profile = {version: 1, app, browser: origins[app], project: "Greeting", codebase: {url, token: credential}, ...extra};
      await page.locator("input[type=file]").setInputFiles({
        name: app + ".json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(profile)),
      });
    };
    const shot = (page, name) => page.screenshot({path: join(output, name + ".png"), fullPage: true});
    const landButton = page => page.getByRole("button", {name: "Land proposal…", exact: true});
    const confirmButton = page => page.getByRole("button", {name: "Confirm landing", exact: true});
    // Every changed file, expanded, must show the exact bytes of both sides.
    const checkDiff = async (page, before, after) => {
      const files = page.locator("details.file");
      await files.first().waitFor();
      const expected = edits(before, after).map(e => e.path).sort();
      assert.deepEqual((await files.locator("bdi").allTextContents()).sort(), expected);
      for (const path of expected) {
        const row = files.filter({has: page.locator("bdi", {hasText: path})});
        const sides = [before, after].filter(side => side.has(path)).map(side => text(side, path));
        await row.locator("summary").click();
        await row.locator("pre").nth(sides.length - 1).waitFor();
        assert.deepEqual(await row.locator("pre").allTextContents(), sides);
      }
    };

    // Inbox is open and empty before the proposal exists, so its arrival is a live update.
    const readers = await context("reader");
    const inbox = await readers.newPage();
    await inbox.goto(origins.inbox + "/");
    await signIn(inbox, "inbox", token("reader:dev"), {surfaceView: origins.surface + "/"});
    await inbox.getByText("You’re caught up", {exact: false}).waitFor();
    const first = await save(owner, change, await owner.openChange({name: change, target: "main"}), v1, v2);
    const review = inbox.locator("li a");
    await review.waitFor();
    assert.equal(await review.innerText(), "Review ↗");
    assert.match(await inbox.locator("li").innerText(), new RegExp(`#${first.id} · owner[\\s\\S]*${change}`));
    assert.equal(await review.getAttribute("target"), "_blank");
    assert.equal(await review.getAttribute("rel"), "noopener noreferrer");
    const href = await review.getAttribute("href");
    const link = new URL(href);
    assert.equal(link.origin + link.pathname + link.search, origins.surface + "/");
    assert.deepEqual(JSON.parse(decodeURIComponent(link.hash.slice("#review=".length))),
      {change, tip: {rev: first.tip.rev, generation: String(first.tip.generation)}, proposal: first.id});
    const assertNothingStored = async page => assert.deepEqual(await page.evaluate(async () => ({
      local: localStorage.length, session: sessionStorage.length, cookie: document.cookie,
      databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
      workers: (await navigator.serviceWorker.getRegistrations()).length,
    })), {local: 0, session: 0, cookie: "", databases: 0, caches: 0, workers: 0});
    await assertNothingStored(inbox);
    await shot(inbox, "inbox");

    // The link carries only a selection. Surface asks for its own connection.
    const [readOnly] = await Promise.all([inbox.waitForEvent("popup"), review.click()]);
    await readOnly.locator("input[type=file]").waitFor();
    assert.equal(readOnly.url(), origins.surface + "/");
    assert.equal(await readOnly.evaluate(() => window.opener), null);
    await signIn(readOnly, "surface", token("reader:dev"));
    await readOnly.getByRole("heading", {name: change}).waitFor();
    await checkDiff(readOnly, v1, v2);
    assert.equal(await landButton(readOnly).count(), 0);
    await assertNothingStored(readOnly);
    assert.deepEqual(await readers.cookies(), []);
    await shot(readOnly, "surface-reader");
    await assert.rejects(reader.land({target: "main", expected: base, proposal: first.id}), {code: "forbidden"});
    assert.deepEqual(await head(reader), base);

    // Hold Codebase's frames to the owner's page so its confirmation is genuinely stale.
    const owners = await context("owner");
    const surface = await owners.newPage();
    let held = null;
    let release = () => {};
    await surface.routeWebSocket(url, socket => {
      const server = socket.connectToServer();
      server.onMessage(frame => { if (held) held.push(frame); else socket.send(frame); });
      release = () => {
        const frames = held;
        held = null;
        for (const frame of frames) socket.send(frame);
      };
    });
    await surface.goto(href);
    await signIn(surface, "surface", token("owner"));
    await checkDiff(surface, v1, v2);
    await landButton(surface).click();
    await surface.getByText(`Land #${first.id} by owner on main?`, {exact: true}).waitFor();
    await shot(surface, "surface-confirm");
    held = [];
    const rival = await open("owner");
    const second = await save(rival, change, first.tip, v2, v3);
    assert.notEqual(second.id, first.id);
    assert.equal(await proposalState(reader, first.id), "Superseded");

    // The reader's page, whose frames flow, has already dropped the outdated selection.
    await readOnly.getByText("A selected revision changed. Choose a current revision.", {exact: true}).waitFor();
    assert.equal(await readOnly.locator("details.file").count(), 0);

    await confirmButton(surface).click();
    await surface.getByText("Waiting for Codebase…", {exact: true}).waitFor();
    release();
    await surface.getByText("Codebase refused the landing. Check the current target and proposal.", {exact: true}).waitFor();
    assert.deepEqual(await head(reader), base);
    assert.equal(await proposalState(reader, second.id), "Pending");
    assert.equal(await landButton(surface).count() + await confirmButton(surface).count(), 0);
    assert.equal(await surface.locator("details.file").count(), 0);
    await shot(surface, "surface-refused");

    // Wrong credentials are refused by the Place, and by each page before it connects.
    await refuseStrangers();
    const strangers = await context("refused");
    for (const [app, credential, message] of [
      ["inbox", token("owner"), "This service or permission is outside the app."],
      ["inbox", token("reader:dev", {aud: "mosaic"}), "Use a current codebase credential issued by this deployment."],
      ["surface", token("visitor"), "This service or permission is outside the app."],
      ["surface", token("owner", {aud: "mosaic"}), "Use a current codebase credential issued by this deployment."],
      ["surface", token("owner", {unknown: true}), "Check the Place address, browser origin and sign-in credential."],
    ]) {
      const page = await strangers.newPage();
      await page.goto(origins[app] + "/");
      await signIn(page, app, credential);
      await page.getByText(message, {exact: true}).waitFor();
      assert.equal(await page.locator("li, select, details.file").count(), 0);
      await page.close();
    }
    assert.deepEqual(await head(reader), base);

    // A fresh review of the replacement lands exactly that tree.
    await surface.locator('select[aria-label="Change"]').selectOption(change);
    await surface.getByText(`Proposal #${second.id} by owner`, {exact: false}).waitFor();
    await checkDiff(surface, v1, v3);
    await landButton(surface).click();
    await surface.getByText(`Land #${second.id} by owner on main?`, {exact: true}).waitFor();
    await confirmButton(surface).click();
    await surface.getByText("Landed on main.", {exact: true}).waitFor();
    await inbox.getByText("You’re caught up", {exact: false}).waitFor();
    await shot(surface, "surface-landed");

    const landed = await head(reader);
    assert.deepEqual(landed, {rev: second.tip.rev, generation: base.generation + 1});
    assert.equal(await proposalState(reader, second.id), "Accepted");
    await matches(reader, landed.rev, v3);
    assert.deepEqual(faults.filter(f => !f.startsWith("refused: ")), []);
    await keep(owner, "sample-v3", [[first.id, "Superseded"], [second.id, "Accepted"]]);
    console.log("Essentials live: arrival, read-only review, contested refusal, wrong credentials and exact landing passed");
  } catch (error) {
    for (const [name, page] of pages) {
      const body = await page.locator("#app").innerText({timeout: 1000}).catch(() => "(closed)");
      console.error("--- " + name + "\n" + body.slice(0, 400));
    }
    console.error("faults:", faults);
    throw error;
  } finally {
    await browser?.close();
    await close();
  }
}

const [mode, dir, url, output, flag, bundle, ...rest] = process.argv.slice(2);
if (mode === "stage" && dir && !url) {
  await stage(resolve(dir));
} else if (mode === "verify" && url && !output) {
  await verify(resolve(dir), url);
} else {
  assert.ok(mode === "drive" && output && !rest.length && (flag === undefined || (flag === "--bundle" && bundle)), usage);
  await drive(resolve(dir), url, resolve(output), bundle && resolve(bundle));
}
