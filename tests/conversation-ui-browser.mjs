// Conversation in a sandboxed Chromium against local doubles of both wires.
// Usage: node tests/conversation-ui-browser.mjs OUTPUT_DIR
import {activate, control, fill, frame, graphicsArgs, role, textbox} from "../essentials-ui/playwright.mjs";
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";
import {source, tip, projectSDK} from "./project-sdk.mjs";
import {treeRev} from "../dev/web/test/fixture.js";
import {checkDraftInEditor} from "./dev-draft.mjs";

const output = resolve(process.argv[2] ?? "/tmp/conversation-ui-shots");
const web = resolve(import.meta.dirname, "../conversation/web");
const assets = new Set(["index.html", "entry.js", "app.js", "client.js", "model.js", "conversation.css"]);
const REV = "c0ffee".padEnd(64, "0");
const context = {change: "home-menu", tip: {rev: REV, generation: 7}, selections: [{path: "home/home.js", start: 10, end: 42}]};

// The page's start.js stands in for the lead's shared bindings/start.js.
const start = `
import {Manager, Accounts} from "/test/double.js";
export function start(mount) {
  const q = new URLSearchParams(location.search);
  const manager = new Manager();
  if (q.get("seed") === "1") {
    manager.seed("menu", {entries: [
      {tag: "User", value: "Make the app menu searchable"},
      {tag: "Assistant", value: {text: "", calls: [{id: "c1", name: "read_file", args: {}}]}},
      {tag: "ToolResult", values: ["c1", {tag: "Returned", value: {}}, {text: "home.js (212 lines)", error: false}]},
      {tag: "Inform", value: "I added a search field above the list and kept keyboard focus order intact."},
    ], plan: [{text: "Read home.js", status: {tag: "Done"}}, {text: "Add the search field", status: {tag: "Active"}},
      {text: "Check narrow layout", status: {tag: "Pending"}}]});
    manager.agents.get("menu").last = [0n, {tag: "Finished", value: {tag: "Answered"}}];
    manager.seed("old-model", {model: "acme/retired-0", entries: [{tag: "User", value: "Summarize last week's notes"}]});
  } else if (q.get("seed") === "doubt") {
    manager.seed("in-doubt", {entries: [{tag: "User", value: "Check the billing draft"}]});
    manager.agents.get("in-doubt").last = [0n, {tag: "Finished", value: {tag: "Stopped", value: "model call in doubt"}}];
    manager.seed("known-fail", {entries: [{tag: "User", value: "Check the release notes"}]});
    manager.agents.get("known-fail").last = [0n, {tag: "Finished", value: {tag: "Stopped", value: "model failed"}}];
  }
  if (q.get("seed") === "work") {
    // Results as agents/session/repo.hirsel words them; arguments are inline JSON bytes.
    const inline = value => ({tag: "Inline", value: new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value))});
    const use = (id, name, args) => ({tag: "Assistant", value: {text: "", calls: [{id, name, args: inline(args)}]}});
    const done = (id, text) => ({tag: "ToolResult", values: [id, {tag: "Returned", value: inline(text)}, {text, error: false}]});
    const A = "${treeRev([])}", B = "${tip}";
    manager.seed("search", {entries: [
      {tag: "User", value: "Make the app menu searchable"},
      use("o1", "open_change", {name: "menu-search", target: "main"}), done("o1", A + ":4"),
      use("w1", "write_files", {change: "menu-search", expected: A + ":4", files: [{path:"menu.js", text:${JSON.stringify(source)}, executable:false}], delete: []}),
      done("w1", "saved; the change tip is " + B + ":5"),
      use("p1", "propose", {change: "menu-search", expected: B + ":5"}), done("p1", "proposal 12"),
      use("w2", "write_files", {change: "menu-docs", expected: A + ":1", files: [], delete: ["x"]}),
      {tag: "ToolResult", values: ["w2", {tag: "Failed", value: "change not found"}, {text: "change not found", error: true}]},
      {tag: "Inform", value: "Proposed menu-search. The docs change couldn't be written."},
    ]});
    manager.agents.get("search").last = [0n, {tag: "Finished", value: {tag: "Answered"}}];
  }
  if (q.has("wire")) {
    manager.listen = fn => { window.wireState = fn; fn("open"); return () => {}; };
  }
  if (q.get("apps") === "1") {
    const perm = (key, action, name, description) => ({app: "mosaic", birth: "mosaic-birth-1", key, action, name, description,
      tool: "app_mosaic_" + key, input: '{"type":"object"}'});
    manager.apps = [
      perm("paint_small", "paint", "Paint a few tiles", "Change up to 4 tiles at once."),
      perm("paint_large", "paint", "Paint many tiles", "Change any number of tiles at once."),
      perm("read", "read", "Look at the board", "See every tile's colour."),
      {...perm("post", "post", "Post a note", "Pin a short note beside the board."), app: "notes", birth: "notes-birth-1", tool: "app_notes_post"},
    ];
  }
  const accounts = new Accounts({state: q.get("account") || "Enabled"});
  window.doubles = {manager, accounts};
  const profile = {
    agent: {url: "wss://agent.example.test/hirsel", token: "test"}, accounts: {url: "wss://accounts.example.test/hirsel", token: "test"},
    home: "https://home.example.test/", surfaceView: "https://surface.example.test/", accountsView: "https://accounts.example.test/",
    project: q.get("project") || undefined, forkReady: q.get("fork") !== "off",
  };
  const connect = async bindings => {
    if (bindings.kind === "agent" && q.has("unavailable")) {
      await new Promise(resolve => { window.rejectConnection = resolve; });
      throw Object.assign(new Error("Service unavailable"), {code: "unavailable"});
    }
    return bindings.kind === "agent" ? manager : accounts;
  };
  const refreshMs = Number(q.get("refresh")) || undefined;
  return mount(document.getElementById("app"), profile, {agent: {kind: "agent"}, accounts: {kind: "accounts"}}, {connect, refreshMs});
}`;

const compilerSDK = `
const returned = value => ({tag:"Returned",value:{tag:"Ok", value}});
window.checks = [];
const entries = {
  inspect_lock:({content}) => {
    if (new TextDecoder().decode(content) !== "menu pins") throw Error("wrong lock");
    return returned({members:[[".","local/menu@1"]],pins:[]});
  },
  analyze:({members,changes,include_tests,queries}) => {
    const text = f => new TextDecoder().decode(f.content);
    window.checks.push({base:members[0].files.map(text), include_tests, query:queries[0].tag,
      edits:changes.map(c => [c.tag,c.value.directory,c.value.file.path,text(c.value.file)])});
    const diagnostics = window.checks.at(-1).edits[0][3].startsWith("fn damaged(")
      ? [{at:{file:"ws/menu.hirsel",line:1n,column:13n,end_line:1n,end_column:14n},
          rule:"syntax",message:"Expected a parameter",related:[],fixes:[]}] : [];
    return returned([{revision:"snapshot",compiler_id:"fixture",target:"test-host",include_tests,
      members:[{directory:"ws",identity:"local/menu@1",coverage:{tag:"Complete"},diagnostics,dropped:0n}]}]);
  },
};
export function bind() {return {call:{modules:{main:{entries}}},subscribeDecoded:{modules:{}}};}
`;

function devRoute(route, path) {
  const js = body => route.fulfill({contentType:"text/javascript", body});
  if (path === "/sdk/codebase/entries.js") return js(projectSDK);
  if (path === "/sdk/compiler/entries.js") return js(compilerSDK);
  if (path === "/sdk/client/memory.js") return js("export class MemoryStorage {}");
  if (path === "/sdk/client/live.js") return js(`export class Client {
    static open() { return new Client(); }
    state = "Ready"; observe() { return () => {}; } observeState() { return () => {}; }
    whenReady() {} close() {}
  }`);
  if (path === "/") path = "/bindings/index.html";
  if (/^\/web\/lib\/(review|digest|dom|text|comparison)\.js$/.test(path)) {
    return route.fulfill({path:resolve(import.meta.dirname, "..", path.slice(1))});
  }
  if (!/^\/(web|bindings)\/(lib\/|views\/)?[a-z-]+\.(js|css|html)$/.test(path)) return route.abort();
  return route.fulfill({path:resolve(import.meta.dirname, "../dev", path.slice(1))});
}

await mkdir(output, {recursive: true});
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  args: graphicsArgs,
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
const faults = [];

async function page(viewport, colorScheme = "light") {
  const ctx = await browser.newContext({viewport, colorScheme, hasTouch:viewport.width === 390, deviceScaleFactor:viewport.width === 390 ? 2 : 1});
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {origin: "http://conversation.localhost"});
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", e => faults.push(e.message));
  p.on("console", m => { if (m.type() === "error") faults.push(m.text()); });
  await ctx.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === "https://dev.example.test") return devRoute(route, url.pathname);
    if (url.origin !== "http://conversation.localhost") { faults.push("external " + url.href); return route.abort(); }
    const file = url.pathname.slice(1) || "index.html";
    if (file === "essentials-ui/host.js" || file.startsWith("essentials-ui/dist/") || ["web/lib/review.js", "web/lib/digest.js"].includes(file)) {
      return route.fulfill({path: resolve(import.meta.dirname, "..", file)});
    }
    if (file === "bindings/start.js") return route.fulfill({contentType: "text/javascript", body: start});
    if (file === "test/double.js") return route.fulfill({path: resolve(import.meta.dirname, "conversation-ui-double.mjs"), contentType: "text/javascript"});
    if (!assets.has(file)) { faults.push("unexpected " + file); return route.fulfill({status: 404}); }
    return route.fulfill({path: resolve(web, file)});
  });
  return p;
}

async function shot(p, label) {
  await p.screenshot({path: resolve(output, label + ".png"), animations: "disabled"});
  const [scroll, width] = await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.equal(scroll, width, "horizontal overflow in " + label);
}

const calls = (p, op) => p.evaluate(op => JSON.stringify(window.doubles.manager.calls.filter(c => c[0] === op).map(c => c[1]),
  (_, v) => typeof v === "bigint" ? v.toString() + "n" : v), op).then(JSON.parse);

const status = (p, name) => role(p, "status", name).waitFor();
const heading = (p, name) => role(p, "heading", name).waitFor();
const field = (p, name) => textbox(p, name).textContent();
const viewports = [["desktop", {width:1280, height:800}], ["phone", {width:390, height:844}]];
async function open(viewport, query, dark = false) {
  const p = await page(viewport, dark ? "dark" : "light");
  await p.goto("http://conversation.localhost/" + query);
  await role(p, "application", "Conversation").waitFor();
  return p;
}

async function conversations() {
  const desktop = viewports[0][1], phone = viewports[1][1];
  {
    const p = await open(desktop, "");
    await status(p, /calls left/);
    await fill(p, "Message", "Help me plan the launch");
    assert.equal(await p.getByRole("radiogroup").count(), 0);
    assert.equal(await textbox(p, "Instructions").count(), 0);
    assert.deepEqual(await calls(p, "create"), []);
    assert.deepEqual(await calls(p, "submit"), []);
    await shot(p, "desktop-first-draft");
    await activate(p, "Start");
    await status(p, "Working");
    assert.deepEqual((await calls(p, "create")).map(c => c.system), [{tag:"None"}]);
    assert.deepEqual((await calls(p, "submit")).map(c => [c.text, c.scope.tag]), [["Help me plan the launch","Chat"]]);
    await p.context().close();
  }
  {
    const p = await open(desktop, "?unavailable");
    await status(p, "Connecting…");
    assert.equal(await control(p, "New agent").count(), 0);
    await p.evaluate(() => window.rejectConnection());
    await heading(p, "Can't reach the agent service");
    await p.setViewportSize(phone);
    await p.evaluate(() => history.replaceState(null, "", "/"));
    await activate(p, "Reconnect");
    await p.getByText("No agents yet.").waitFor();
    assert.ok(await control(p, "New agent").isEnabled());
    await p.context().close();
  }
  {
    const p = await open(phone, "?account=Disconnected&fork=off");
    await status(p, "Model off");
    assert.equal(await textbox(p, "Message").count(), 0);
    await activate(p, "New agent");
    await activate(p, "Agent instructions");
    await activate(p, "Planner");
    assert.match(await field(p, "Instructions"), /^Turn my goal/);
    assert.equal(await field(p, "Name"), "Planner");
    assert.equal(await control(p, "Reviewer").count(), 0);
    await fill(p, "Instructions", "Separate must-reads from suggestions.");
    await fill(p, "Message", "Plan a reading list");
    await status(p, /No model account/);
    await activate(p, "Create agent");
    await heading(p, "Planner");
    assert.ok(await control(p, "Send").isDisabled());
    assert.equal(await control(p, "Fork").count(), 0);
    assert.equal(await field(p, "Message"), "Plan a reading list");
    assert.deepEqual((await calls(p, "create")).map(c => c.system), [{tag:"Some", value:"Separate must-reads from suggestions."}]);
    assert.deepEqual(await calls(p, "submit"), []);
    await shot(p, "phone-created");
    await activate(p, "All agents");
    await control(p, "Planner").waitFor();
    await p.context().close();
  }
  {
    const hash = "#context=" + encodeURIComponent(JSON.stringify(context));
    const p = await open(desktop, "?seed=1&project=Home" + hash);
    await p.getByText("Saved context · home-menu @ c0ffee00 · 1 selection").waitFor();
    assert.equal(await p.evaluate(() => location.hash), "");
    assert.deepEqual(await calls(p, "submit"), []);
    await activate(p, "Menu");
    await p.getByText("I added a search field").waitFor();
    assert.equal(await control(p, "Plan and changes").getAttribute("aria-expanded"), "false");
    await activate(p, "Plan and changes");
    await heading(p, "Plan · 1/3");
    await activate(p, "Plan and changes");
    assert.equal(await role(p, "heading", "Plan · 1/3").count(), 0);
    await shot(p, "desktop-session");
    await activate(p, "Propose changes", "radio");
    await fill(p, "Message", "Also add a clear button");
    await p.evaluate(() => window.doubles.manager.drop("submit"));
    await activate(p, "Send · Propose changes");
    await control(p, "Retry exactly").waitFor();
    await shot(p, "desktop-unconfirmed");
    await activate(p, "Retry exactly");
    await p.getByText(/Context · home-menu/).waitFor();
    const [first, second] = await calls(p, "submit");
    assert.deepEqual(first, second);
    assert.equal(first.scope.tag, "Propose");
    assert.deepEqual(first.offer, {generation:"3n", model:"acme/large-1"});
    assert.ok(first.text.startsWith('Keld Dev saved context {"change":"home-menu","tip":"' + REV + ':7"'));
    assert.equal(await control(p, "Remove context").count(), 0);
    await activate(p, "No project", "radio");
    await fill(p, "Message", "Then summarize it");
    await activate(p, "Send");
    await p.getByText("1 message waiting").waitFor();
    await p.evaluate(() => window.doubles.manager.answer("menu", "The clear button resets the query."));
    await p.getByText("The clear button resets the query.").waitFor();
    await p.getByText("Then summarize it").waitFor();
    assert.equal(await p.getByText("1 message waiting").count(), 0);
    await activate(p, "Old model");
    await fill(p, "Message", "Continue");
    await status(p, /uses acme\/retired-0.*Start a new agent/);
    assert.ok(await control(p, "Send").isDisabled());
    await activate(p, "Fork");
    await p.getByRole("dialog").waitFor();
    await activate(p, "Fork");
    await heading(p, "Old model 2");
    assert.equal((await calls(p, "fork"))[0].from, "old-model");
    await activate(p, "Remove");
    await p.getByRole("dialog").waitFor();
    await activate(p, "Remove");
    await heading(p, "New conversation");
    assert.deepEqual(await p.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [0,0,""]);
    await p.context().close();
  }
  {
    const p = await open(desktop, "?project=Home");
    await fill(p, "Name", "Reading list");
    await p.keyboard.press("Enter");
    await frame(p);
    assert.deepEqual(await calls(p, "create"), []);
    await activate(p, "Create agent");
    await heading(p, "Reading list");
    assert.equal((await calls(p, "create"))[0].name, "reading-list");
    await fill(p, "Message", "Draft for the reading list");
    await p.keyboard.press("Shift+ArrowLeft");
    await p.evaluate(() => { window.doubles.accounts.value.state = {tag:"Paused"}; window.dispatchEvent(new Event("focus")); });
    await status(p, "Paused");
    await p.keyboard.type("T");
    await frame(p);
    assert.equal(await field(p, "Message"), "Draft for the reading lisT");
    await p.keyboard.press("Backspace");
    await p.keyboard.type("t");
    await p.evaluate(() => { window.doubles.accounts.value.state = {tag:"Enabled"}; window.dispatchEvent(new Event("focus")); });
    await status(p, /calls left/);
    await activate(p, "Propose changes", "radio");
    await p.evaluate(h => { location.hash = h; }, "#context=" + encodeURIComponent(JSON.stringify(context)));
    await control(p, "Remove context").waitFor();
    await activate(p, "New agent");
    assert.equal(await field(p, "Message"), "");
    assert.equal(await control(p, "Remove context").count(), 0);
    assert.equal(await role(p, "radio", "No project").getAttribute("aria-checked"), "true");
    await activate(p, "Create agent");
    await heading(p, "Agent");
    await activate(p, "Reading list");
    assert.equal(await field(p, "Message"), "Draft for the reading list");
    assert.equal(await role(p, "radio", "Propose changes").getAttribute("aria-checked"), "true");
    await control(p, "Remove context").waitFor();
    await activate(p, "Fork");
    await textbox(p, "Name (optional)").waitFor();
    await p.keyboard.press("Enter");
    await heading(p, "Reading list 2");
    const [fork] = await calls(p, "fork");
    assert.equal(fork.from, "reading-list");
    assert.equal(fork.name, "reading-list-2");
    assert.equal(await field(p, "Message"), "");
    assert.equal(await control(p, "Remove context").count(), 0);
    assert.equal(await role(p, "radio", "No project").getAttribute("aria-checked"), "true");
    await shot(p, "desktop-names");
    await activate(p, "New agent");
    await fill(p, "Name", "Later");
    await fill(p, "Message", "Hold this one");
    await p.evaluate(() => { window.release = window.doubles.manager.pause("create"); });
    await activate(p, "Start");
    await status(p, "Creating…");
    const checks = await p.evaluate(() => window.doubles.accounts.calls.length);
    await p.evaluate(() => { window.doubles.accounts.value.offer.generation = 9n; window.dispatchEvent(new Event("focus")); });
    await p.waitForFunction(n => window.doubles.accounts.calls.length > n, checks);
    await p.evaluate(() => window.release());
    await heading(p, "Later");
    await status(p, /wasn't sent/);
    assert.equal(await field(p, "Message"), "Hold this one");
    assert.deepEqual(await calls(p, "submit"), []);
    await activate(p, "Send");
    await status(p, "Working");
    assert.deepEqual((await calls(p, "submit")).map(c => c.offer.generation), ["9n"]);
    await p.evaluate(() => { window.doubles.accounts.value.state = {tag:"Disconnected"}; window.dispatchEvent(new Event("focus")); });
    await status(p, "Model off");
    await activate(p, "New agent");
    await fill(p, "Name", "Offline");
    await fill(p, "Message", "Send when I say");
    await activate(p, "Create agent");
    await heading(p, "Offline");
    await p.evaluate(() => { window.doubles.accounts.value.state = {tag:"Enabled"}; window.dispatchEvent(new Event("focus")); });
    await status(p, /calls left/);
    assert.equal(await field(p, "Message"), "Send when I say");
    assert.ok(await control(p, "Send").isEnabled());
    assert.equal((await calls(p, "submit")).length, 1);
    assert.deepEqual(await p.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [0,0,""]);
    await p.context().close();
  }
  {
    const p = await open(phone, "?seed=1", true);
    await control(p, "Menu").waitFor();
    await p.reload();
    await control(p, "Menu").waitFor();
    assert.match(await control(p, "Menu").evaluate(node => node.hirselNode.value), /Make the app menu searchable/);
    await activate(p, "Old model");
    await heading(p, "Old model");
    await p.getByText("Summarize last week's notes").first().waitFor();
    await shot(p, "phone-named-session");
    await p.context().close();
  }
  for (const [label, viewport] of viewports) {
    const p = await open(viewport, "", label === "phone");
    await activate(p, "New agent");
    await fill(p, "Name", "Atlas");
    await activate(p, "Agent instructions");
    await fill(p, "Instructions", "é".repeat(32769));
    await status(p, /64 KiB/);
    assert.ok(await control(p, "Create agent").isDisabled());
    await fill(p, "Instructions", "Check the claims against the source.");
    await fill(p, "Message", "Keep this draft");
    await p.evaluate(() => window.doubles.manager.drop("create"));
    await activate(p, "Start");
    await control(p, "Retry exactly").waitFor();
    assert.ok(await textbox(p, "Name").isDisabled());
    assert.ok(await textbox(p, "Instructions").isDisabled());
    await fill(p, "Message", "Still a draft");
    await shot(p, label + "-retry-create");
    await activate(p, "Retry exactly");
    await heading(p, "Atlas");
    const [first, second] = await calls(p, "create");
    assert.deepEqual(first, second);
    assert.deepEqual(first.system, {tag:"Some", value:"Check the claims against the source."});
    assert.equal(await field(p, "Message"), "Still a draft");
    assert.deepEqual(await calls(p, "submit"), []);
    await p.evaluate(() => window.doubles.manager.drop("fork"));
    await activate(p, "Fork");
    await p.getByRole("dialog").waitFor();
    await activate(p, "Fork");
    await activate(p, "Retry fork");
    await heading(p, "Atlas 2");
    const forks = await calls(p, "fork");
    assert.equal(forks.length, 2);
    assert.deepEqual(forks[0], forks[1]);
    assert.equal(await field(p, "Message"), "");
    if (label === "phone") await activate(p, "All agents");
    await activate(p, "New agent");
    await activate(p, "Agent instructions");
    assert.equal(await field(p, "Instructions"), "");
    assert.equal(await field(p, "Name"), "");
    await fill(p, "Name", "Proof");
    await activate(p, "Reviewer");
    assert.equal(await field(p, "Name"), "Proof");
    assert.equal((await calls(p, "create")).length, 2);
    assert.deepEqual(await calls(p, "submit"), []);
    await p.context().close();
  }
  for (const [label, viewport] of viewports) {
    const p = await open(viewport, "?seed=doubt");
    const ticket = name => control(p, name).evaluate(node => node.hirselNode.value);
    assert.match(await ticket("In doubt"), /Outcome unknown/);
    assert.doesNotMatch(await ticket("In doubt"), /Failed/);
    assert.match(await ticket("Known fail"), /Failed/);
    assert.doesNotMatch(await ticket("Known fail"), /Outcome unknown/);
    await activate(p, "In doubt");
    await status(p, "Outcome unknown");
    await role(p, "alert", /provider may have processed.*may cost another request/).waitFor();
    assert.equal(await role(p, "alert", /last run stopped/).count(), 0);
    assert.deepEqual(await calls(p, "submit"), []);
    await shot(p, label + "-model-doubt");
    if (label === "phone") await activate(p, "All agents");
    await activate(p, "Known fail");
    await status(p, "Failed");
    await role(p, "alert", /last run stopped: model failed/).waitFor();
    assert.equal(await role(p, "alert", /provider may have processed/).count(), 0);
    assert.deepEqual(await calls(p, "submit"), []);
    await fill(p, "Message", "Try once more");
    await activate(p, "Send");
    await status(p, "Working");
    await p.evaluate(() => {
      const s = window.doubles.manager.agents.get("known-fail");
      s.last = [BigInt(s.active), {tag:"Finished", value:{tag:"Stopped", value:"model call in doubt"}}];
      s.active = null;
      s.version++;
    });
    await status(p, "Outcome unknown");
    assert.equal((await calls(p, "submit")).length, 1);
    await p.context().close();
  }
  for (const [label, viewport] of viewports) {
    const p = await open(viewport, "?seed=1&apps=1");
    await activate(p, "Menu");
    await activate(p, "No app access");
    await heading(p, "Notes");
    await p.getByText(/Separate from Paint large/).waitFor();
    assert.equal(await control(p, /^Revoke /).count(), 0);
    await activate(p, "Allow Mosaic Paint small");
    const confirm = role(p, "group", "Confirm Paint small");
    await confirm.waitFor();
    assert.deepEqual(await calls(p, "consent"), []);
    await p.evaluate(() => {
      window.doubles.manager.apps[0].description = "Change up to 6 tiles at once.";
      window.dispatchEvent(new Event("focus"));
    });
    await confirm.waitFor({state:"detached"});
    await p.getByText("Change up to 6 tiles at once.").waitFor();
    assert.deepEqual(await calls(p, "consent"), []);
    await activate(p, "Allow Mosaic Paint small");
    await activate(p, "Allow");
    await control(p, "Revoke Mosaic Paint small").waitFor();
    assert.equal(await control(p, "Revoke Mosaic Paint large").count(), 0);
    await activate(p, "Close");
    await control(p, "Apps: Mosaic").waitFor();
    await control(p, "Apps on: Mosaic").waitFor();
    const [grant] = await calls(p, "consent");
    assert.deepEqual(grant.choice, {app:"mosaic", birth:"mosaic-birth-1", key:"paint_small", expected:"0n", allow:true});
    await p.evaluate(() => { window.doubles.manager.apps[0].description = "Change up to 9 tiles."; window.dispatchEvent(new Event("focus")); });
    await activate(p, "No app access");
    await role(p, "alert", /Revoke the old permission/).waitFor();
    assert.equal(await control(p, "Allow Mosaic Paint small").count(), 0);
    await activate(p, "Revoke Mosaic Paint small");
    await control(p, "Allow Mosaic Paint small").waitFor();
    assert.equal(await control(p, "Use from an MCP client").getAttribute("aria-expanded"), "false");
    await activate(p, "Use from an MCP client");
    assert.deepEqual((await calls(p, "consent")).map(c => c.choice.allow), [true, false]);
    await p.getByText(/15 minutes/).waitFor();
    const command = 'AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp menu)" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call';
    await p.getByText(command, {exact:true}).waitFor();
    await activate(p, "Copy command");
    await status(p, /^Copied/);
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), command);
    await shot(p, label + "-access-mcp");
    await activate(p, "Close");
    const birth = "mosaic-birth-" + "a".repeat(50);
    await p.evaluate(birth => {
      const apps = window.doubles.manager.apps;
      apps.push({...apps[0], birth, tool:"app_other_paint"}, {...apps[0], birth, key:"paint-small", tool:"app_other_dashed"});
    }, birth);
    await activate(p, "No app access");
    await activate(p, "Allow Mosaic · mosaic / " + birth + " Paint small · paint-small");
    await role(p, "group", "Confirm Paint small · paint-small").getByText("Mosaic · mosaic / " + birth).waitFor();
    await activate(p, "Allow");
    await control(p, "Revoke Mosaic · mosaic / " + birth + " Paint small · paint-small").waitFor();
    assert.equal(await control(p, /^Revoke /).count(), 1);
    assert.equal((await calls(p, "consent")).at(-1).name, "menu");
    assert.deepEqual((await calls(p, "consent")).at(-1).choice, {app:"mosaic", birth, key:"paint-small", expected:"2n", allow:true});
    await p.evaluate(() => { window.doubles.manager.remove("menu"); window.dispatchEvent(new Event("focus")); });
    await p.getByRole("dialog").waitFor({state:"detached"});
    assert.deepEqual(await calls(p, "submit"), []);
    await p.context().close();
  }
  {
    const p = await open(desktop, "?seed=1&refresh=400#agent=old-model");
    await heading(p, "Old model");
    await activate(p, "Menu");
    assert.equal(await p.evaluate(() => location.hash), "#agent=menu");
    await fill(p, "Message", "Typing while it updates");
    await p.keyboard.press("Shift+ArrowLeft");
    await p.evaluate(() => {
      const s = window.doubles.manager.agents.get("menu");
      s.entries.push({tag:"Inform", value:"Reply written on the phone."});
      s.version++;
      window.doubles.manager.seed("new", {entries:[{tag:"User", value:"Started on the phone"}]});
    });
    await p.getByText("Reply written on the phone.").waitFor();
    assert.equal(await field(p, "Message"), "Typing while it updates");
    await p.keyboard.type("d");
    await frame(p);
    assert.equal(await field(p, "Message"), "Typing while it updated");
    await activate(p, "New");
    await p.evaluate(() => { window.doubles.manager.seed("helper"); location.hash = "#agent=helper"; });
    await heading(p, "Helper");
    await p.evaluate(() => { location.hash = "#agent=gone"; });
    await status(p, /no agent with that name/);
    assert.equal(await p.evaluate(() => location.hash), "#agent=helper");
    assert.deepEqual(await calls(p, "submit"), []);
    await p.context().close();
  }
}

try {
  if (!process.argv.includes("--handoff-only")) await conversations();
  for (const [label, viewport] of viewports) {
    const p = await open(viewport, "?seed=work&project=Home&wire=1");
    await activate(p, "Search");
    const head = role(p, "link", "Review menu-search in Surface");
    await head.waitFor();
    await activate(p, "Plan and changes");
    await role(p, "group", "menu-search").getByText("Proposed #12").waitFor();
    await role(p, "alert", "Last step: change not found").waitFor();
    assert.equal(await role(p, "group", "menu-docs").getByRole("link").count(), 0);
    const expected = "https://surface.example.test/#review=" + encodeURIComponent(JSON.stringify(
      {change:"menu-search", tip:{rev:tip,generation:"5"}, proposal:12}));
    assert.equal(await head.getAttribute("data-href"), expected);
    assert.equal(await role(p,"link","Review and land in Surface").getAttribute("data-href"), expected);
    await shot(p, label + "-project-work");
    await fill(p, "Message", "Now fix the docs change");
    const send = control(p, /^Send/);
    assert.ok(await send.isEnabled());
    const listed = (await calls(p, "sessions")).length;
    await p.evaluate(() => window.wireState("closed"));
    await role(p,"alert","The agent service is disconnected").waitFor();
    await control(p, "Reload").waitFor();
    await status(p, /disconnected. Copy your draft/);
    assert.ok(await send.isDisabled());
    await shot(p, label + "-offline");
    await p.evaluate(() => { window.wireState("reconnecting"); window.wireState("open"); });
    await control(p, "Reload").waitFor({state:"detached"});
    assert.ok(await send.isEnabled());
    assert.equal(await field(p,"Message"), "Now fix the docs change");
    await p.waitForFunction(n => window.doubles.manager.calls.filter(c => c[0] === "sessions").length > n, listed);
    assert.deepEqual(await calls(p, "submit"), []);

    // The optional Dev editor also accepts the same public review selection.
    await p.context().close();
    const dev = await page(viewport);
    await dev.goto("https://dev.example.test/" + new URL(expected).hash);
    await dev.waitForFunction(() => !location.hash && document.querySelector("#profile"));
    assert.equal(await dev.evaluate(() => window.opener), null);
    const claims = {iss:"keld", aud:"codebase", sub:"owner", exp:Math.floor(Date.now()/1000) + 60};
    const token = "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".fixture";
    const profile = {browser:"https://dev.example.test", project:"Home", version:1,
      codebase:{url:"wss://codebase.example.test/hirsel", token}};
    await dev.locator("#profile").setInputFiles({name:"dev.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(profile))});
    await dev.locator("#login button").click();
    const review = dev.locator(".view-review");
    await review.getByText("Proposal #12 pending", {exact:false}).waitFor();
    await review.getByText("export const searchable", {exact:false}).first().waitFor();
    await shot(dev, label + "-dev-review");
    await review.getByRole("button", {name:"LAND → MAIN"}).click();
    const dlg = dev.getByRole("dialog");
    await dlg.getByText(/No compiler attached/).waitFor();
    await dlg.getByRole("button", {name:"CANCEL"}).click();
    await dev.getByRole("button", {name:"REVIEWS 1"}).click();
    await dev.locator(".pending-review").waitFor();
    await shot(dev, label + "-dev-queue");
    assert.deepEqual(await dev.evaluate(() => window.writes), []);
    await dev.context().close();
  }
  // 10. Dev sends a separate in-memory edit against verified Codebase bytes.
  {
    const dev = await page({width: 1280, height: 800});
    await dev.goto("https://dev.example.test/?draft");
    const place = (aud, sub) => {
      const claims = {iss:"keld", aud, sub, exp:Math.floor(Date.now()/1000) + 60};
      return {url:"wss://" + aud + ".example.test/hirsel",
        token:"test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".fixture"};
    };
    const profile = {browser:"https://dev.example.test", project:"Home", version:1,
      codebase:place("codebase", "owner"), compiler:place("compiler", "dev")};
    await dev.locator("#profile").setInputFiles({name:"dev.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(profile))});
    await dev.locator("#login button").click();
    await dev.locator(".change-row").filter({hasText:"menu-search"}).click();
    await dev.locator('[role=treeitem][data-path="menu.hirsel"]').click();
    await checkDraftInEditor(dev, 1, () => shot(dev, "desktop-dev-draft"));
    const expected = ["fn damaged( {\n", "fn menu() {}\n\n// in-memory edit\n"];
    assert.deepEqual(await dev.evaluate(() => window.checks), expected.map(text => ({
      base:["menu manifest","fn menu() {}\n"], include_tests:true, query:"Diagnostics",
      edits:[["Put","ws","menu.hirsel",text]],
    })));
    assert.deepEqual(await dev.evaluate(() => window.writes), []);
    await dev.context().close();
  }
  assert.deepEqual(faults, []);
  console.log("conversation-ui browser: ok, screenshots in " + output);
} catch (error) {
  console.error("page faults:", faults);
  throw error;
} finally {
  await browser.close();
}
