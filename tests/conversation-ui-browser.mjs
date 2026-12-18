// Conversation in a sandboxed Chromium against local doubles of both wires.
// Usage: node tests/conversation-ui-browser.mjs OUTPUT_DIR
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
    manager.places.get("menu").last = [0n, {tag: "Finished", value: {tag: "Answered"}}];
    manager.seed("old-model", {model: "acme/retired-0", entries: [{tag: "User", value: "Summarize last week's notes"}]});
  } else if (q.get("seed") === "doubt") {
    manager.seed("in-doubt", {entries: [{tag: "User", value: "Check the billing draft"}]});
    manager.places.get("in-doubt").last = [0n, {tag: "Finished", value: {tag: "Stopped", value: "model call in doubt"}}];
    manager.seed("known-fail", {entries: [{tag: "User", value: "Check the release notes"}]});
    manager.places.get("known-fail").last = [0n, {tag: "Finished", value: {tag: "Stopped", value: "model failed"}}];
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
    manager.places.get("search").last = [0n, {tag: "Finished", value: {tag: "Answered"}}];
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
      edits:changes.map(c => [c.tag,c.values[0],c.values[1].path,text(c.values[1])])});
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
  // This DOM-only suite shares the consumer's 128-task budget with Chrome.
  args: ["--disable-gpu", "--disable-software-rasterizer", "--num-raster-threads=1", "--renderer-process-limit=2"],
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
const faults = [];

async function page(viewport, colorScheme = "light") {
  const ctx = await browser.newContext({viewport, colorScheme});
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
    if (["web/lib/review.js", "web/lib/digest.js"].includes(file)) {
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

async function conversations() {
  {
    const p = await page({width: 1280, height: 800});
    await p.goto("http://conversation.localhost/");
    assert.equal(await p.title(), "Conversation · HirselOS");
    await p.locator(".account .dot.enabled").waitFor();
    const message = p.getByRole("textbox", {name: "Message"});
    await message.fill("Help me plan the launch");
    assert.ok(await p.locator(".scopes").isHidden());
    assert.ok(await p.locator(".instructions").isHidden());
    assert.deepEqual(await calls(p, "create"), []);
    assert.deepEqual(await calls(p, "submit"), []);
    await shot(p, "desktop-first-draft");
    await p.getByRole("button", {name: "Start", exact: true}).click();
    await p.locator(".head").getByText("Working").waitFor();
    assert.deepEqual((await calls(p, "create")).map(c => c.system), [{tag: "None"}]);
    assert.deepEqual((await calls(p, "submit")).map(c => [c.text, c.scope.tag]), [["Help me plan the launch", "Chat"]]);
    await p.context().close();
  }
  {
    const p = await page({width: 1280, height: 800});
    await p.goto("http://conversation.localhost/?unavailable");
    await p.getByText("Connecting…", {exact: true}).waitFor();
    const create = p.getByRole("button", {name: "New agent", exact: true});
    assert.ok(await create.isDisabled());
    await p.evaluate(() => window.rejectConnection());
    await p.getByText("Can't reach the agent service").waitFor();
    assert.ok(await create.isDisabled());
    await p.setViewportSize({width: 390, height: 844});
    await p.getByRole("button", {name: "Reconnect"}).waitFor();
    await p.evaluate(() => history.replaceState(null, "", "/"));
    await p.getByRole("button", {name: "Reconnect"}).click();
    await p.getByText("No agents yet.").waitFor();
    assert.ok(await create.isEnabled());
    await p.context().close();
  }
  // 1. Phone, nothing yet, no connected account: creating is free and sends nothing.
  {
    const p = await page({width: 390, height: 844});
    await p.goto("http://conversation.localhost/?account=Disconnected&fork=off");
    await p.locator(".rail").getByText("No agents yet.").waitFor();
    assert.ok(await p.locator(".pane").isHidden());
    await p.locator(".account").getByText("Model off").waitFor();
    assert.doesNotMatch(await p.locator(".account").innerText(), /false|null|undefined|acme/);
    await shot(p, "phone-empty");
    await p.locator(".rail").getByRole("button", {name: "New agent"}).click();
    assert.equal(await p.locator(".offer").count(), 0);
    assert.ok(await p.getByRole("textbox", {name: "Instructions"}).isHidden());
    await p.getByText("Agent instructions", {exact: true}).click();
    await p.getByRole("button", {name: "Planner", exact: true}).click();
    const instructions = p.getByRole("textbox", {name: "Instructions"});
    assert.match(await instructions.inputValue(), /^Turn my goal/);
    assert.equal(await p.getByRole("textbox", {name: "Name"}).inputValue(), "Planner");
    await instructions.fill("Separate must-reads from suggestions.");
    assert.ok(await p.getByRole("button", {name: "Reviewer", exact: true}).isHidden());
    await p.getByRole("textbox", {name: "Message"}).fill("Plan a reading list");
    const create = p.getByRole("button", {name: "Create agent"});
    await create.waitFor();
    await p.locator(".reason").getByText(/No model account is connected/).waitFor();
    await shot(p, "phone-draft");
    await create.click();
    await p.locator(".facts").getByText("acme/large-1").waitFor();
    assert.equal((await calls(p, "create")).length, 1);
    assert.deepEqual((await calls(p, "create"))[0].system, {tag: "Some", value: "Separate must-reads from suggestions."});
    assert.equal(await p.getByRole("button", {name: "Fork", exact: true}).count(), 0);
    assert.equal((await calls(p, "submit")).length, 0);
    assert.equal(await p.getByRole("textbox", {name: "Message"}).inputValue(), "Plan a reading list");
    assert.ok(await p.getByRole("button", {name: "Send"}).isDisabled());
    await shot(p, "phone-created");
    await p.getByRole("button", {name: "All agents"}).click();
    await p.locator(".ticket").first().waitFor();
    await p.context().close();
  }

  // 2. Desktop with Dev context and a project: context is shown, never sent by itself.
  {
    const p = await page({width: 1280, height: 800});
    const hash = "#context=" + encodeURIComponent(JSON.stringify(context));
    await p.goto("http://conversation.localhost/?seed=1&project=Home" + hash);
    await p.getByText("Saved context · home-menu @ c0ffee00 · 1 selection").waitFor();
    assert.equal(await p.evaluate(() => location.hash), "");
    assert.equal((await calls(p, "submit")).length, 0);
    await p.locator(".ticket", {hasText: "Make the app menu searchable"}).click();
    await p.locator(".log").getByText("I added a search field").waitFor();
    const projectWork = p.getByRole("button", {name: "Plan and changes"});
    assert.equal(await projectWork.getAttribute("aria-expanded"), "false");
    assert.ok(await p.locator(".plan").isHidden());
    await projectWork.click();
    await p.locator(".plan").getByText("Plan · 1/3").waitFor();
    await projectWork.click();
    assert.ok(await p.locator(".plan").isHidden());
    await shot(p, "desktop-session");

    await p.locator(".scope", {hasText: "Propose changes"}).click();
    await p.getByRole("textbox", {name: "Message"}).fill("Also add a clear button");
    await p.evaluate(() => window.doubles.manager.drop("submit"));
    await p.getByRole("button", {name: "Send · Propose changes"}).click();
    await p.getByRole("button", {name: "Retry exactly"}).waitFor();
    await p.locator(".toast").first().waitFor();
    await shot(p, "desktop-unconfirmed");
    await p.getByRole("button", {name: "Retry exactly"}).click();
    await p.locator(".msg.user", {hasText: "Also add a clear button"}).locator(".chip").getByText(/home-menu/).waitFor();
    const [first, second] = await calls(p, "submit");
    assert.deepEqual(second, first);
    assert.deepEqual(first.scope, {tag: "Propose"});
    assert.deepEqual(first.offer, {generation: "3n", model: "acme/large-1"});
    assert.ok(first.text.startsWith("Hirsel Dev saved context {\"change\":\"home-menu\",\"tip\":\"" + REV + ":7\""));
    assert.equal(await p.locator(".chips .chip").count(), 0);

    await p.locator(".head").getByText("Working").waitFor();
    await p.evaluate(() => window.doubles.manager.answer("menu", "Done. The clear button resets the query.",
      [{text: "Add the search field", status: {tag: "Done"}}]));
    await p.locator(".log").getByText("The clear button resets the query.").waitFor();

    await p.locator(".ticket", {hasText: "Summarize last week"}).click();
    await p.getByRole("textbox", {name: "Message"}).fill("Continue");
    await p.locator(".reason").getByText(/uses acme\/retired-0.*Start a new agent/).waitFor();
    assert.ok(await p.getByRole("button", {name: /^Send/}).isDisabled());
    await p.locator(".head").getByRole("button", {name: "Fork"}).click();
    await p.locator("dialog").getByRole("button", {name: "Fork"}).click();
    await p.locator(".facts").getByText("acme/retired-0").waitFor();
    assert.ok(await p.getByRole("button", {name: /^Send/}).isDisabled());
    const [fork] = await calls(p, "fork");
    assert.equal(fork.from, "old-model");
    assert.equal(fork.model, "acme/retired-0");

    await p.locator(".head").getByRole("button", {name: "Remove"}).click();
    await p.locator("dialog").getByRole("button", {name: "Remove"}).click();
    await p.locator(".ticket", {hasText: "Summarize last week"}).waitFor();
    assert.equal(await p.locator(".ticket").count(), 2);
    const storage = await p.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]);
    assert.deepEqual(storage, [0, 0, ""]);
    await p.context().close();
  }

  // 3. Phone, dark, a seeded session.
  {
    const p = await page({width: 390, height: 844}, "dark");
    await p.goto("http://conversation.localhost/?seed=1&project=Home");
    await p.locator(".ticket", {hasText: "Make the app menu"}).click();
    await p.locator(".log").getByText("I added a search field").waitFor();
    await shot(p, "phone-dark-session");
    await p.context().close();
  }

  // 4. Desktop: named agents and forks read apart; each keeps its own draft and
  // access; a create never sends because Accounts revived or changed meanwhile.
  {
    const p = await page({width: 1280, height: 800});
    await p.goto("http://conversation.localhost/?project=Home");
    await p.locator(".rail").getByText("No agents yet.").waitFor();
    const message = p.getByRole("textbox", {name: "Message"});
    const head = p.locator(".head h1");
    await head.getByText("New conversation", {exact: true}).waitFor();
    assert.ok(await message.isVisible());
    assert.ok(await p.getByRole("textbox", {name: "Instructions"}).isHidden());
    assert.deepEqual(await calls(p, "create"), []);
    assert.deepEqual(await calls(p, "submit"), []);
    const scope = value => p.locator(`.scope[data-scope=${value}] input`).isChecked();
    const newAgent = async name => {
      await p.locator(".rail").getByRole("button", {name: "New agent"}).click();
      assert.equal(await message.inputValue(), "");
      assert.ok(await scope("Chat"));
      assert.equal(await p.locator(".chips .chip").count(), 0);
      if (name) await p.getByRole("textbox", {name: "Name"}).fill(name);
    };

    await newAgent("Reading list");
    await p.getByRole("button", {name: "Create agent"}).click();
    await head.getByText("Reading list", {exact: true}).waitFor();
    const reading = await p.locator(".ticket[aria-current=true]").getAttribute("data-name");
    assert.match(reading, /^reading-list-[0-9a-f]{20}$/);
    await message.fill("Draft for the reading list");
    await message.evaluate(node => {
      node.setSelectionRange(6, 9);
      window.doubles.accounts.value.state = {tag: "Paused"};
      window.dispatchEvent(new Event("focus"));
    });
    await p.locator(".account").getByText("Paused", {exact: true}).waitFor();
    assert.deepEqual(await message.evaluate(node => [
      node === document.activeElement, node.selectionStart, node.selectionEnd,
    ]), [true, 6, 9]);
    await p.evaluate(() => {
      window.doubles.accounts.value.state = {tag: "Enabled"};
      window.dispatchEvent(new Event("focus"));
    });
    await p.locator(".account .dot.enabled").waitFor();
    await p.locator(".scope", {hasText: "Propose changes"}).click();
    await p.evaluate(h => { location.hash = h; }, "#context=" + encodeURIComponent(JSON.stringify(context)));
    await p.locator(".chips .chip").getByText(/home-menu/).waitFor();

    await newAgent(null);
    assert.equal(await p.getByRole("textbox", {name: "Name"}).getAttribute("placeholder"), "Agent");
    await p.getByRole("button", {name: "Create agent"}).click();
    await head.getByText("Agent", {exact: true}).waitFor();
    assert.equal(await message.inputValue(), "");
    assert.ok(await scope("Chat"));

    await p.locator(`.ticket[data-name="${reading}"]`).click();
    assert.equal(await message.inputValue(), "Draft for the reading list");
    assert.ok(await scope("Propose"));
    assert.equal(await p.locator(".chips .chip").count(), 1);
    await p.locator(".head").getByRole("button", {name: "Fork"}).click();
    assert.equal(await p.locator("dialog").getByRole("textbox", {name: "Name"}).getAttribute("placeholder"), "Reading list 2");
    await p.locator("dialog").getByRole("button", {name: "Fork"}).click();
    await head.getByText("Reading list 2", {exact: true}).waitFor();
    assert.equal(await p.locator(".chips .chip").count(), 0);
    assert.equal(await message.inputValue(), "");
    assert.ok(await scope("Chat"));
    const [fork] = await calls(p, "fork");
    assert.equal(fork.from, reading);
    assert.match(fork.name, /^reading-list-2-[0-9a-f]{20}$/);
    assert.equal(fork.model, "acme/large-1");
    const tickets = await p.locator(".ticket").evaluateAll(t => t.map(n => [n.dataset.name, n.querySelector(".title").textContent]));
    assert.deepEqual(tickets.map(([, title]) => title), ["Agent", "Reading list", "Reading list 2"]);
    assert.ok(tickets.every(([name]) => /^[a-z0-9_-]{1,64}$/.test(name)));
    await shot(p, "desktop-names");

    // Start with a ready allowance sends once.
    await newAgent("Quick question");
    await message.fill("What is a fork?");
    await p.getByRole("button", {name: "Start"}).click();
    await p.locator(".msg.user", {hasText: "What is a fork?"}).waitFor();
    assert.equal((await calls(p, "submit")).length, 1);

    // The allowance changes while the agent is created: nothing is sent.
    await newAgent("Later");
    await message.fill("Hold this one");
    await p.evaluate(() => { window.release = window.doubles.manager.pause("create"); });
    await p.getByRole("button", {name: "Start"}).click();
    await p.locator(".hint").getByText("Creating…").waitFor();
    const checks = await p.evaluate(() => window.doubles.accounts.calls.length);
    await p.evaluate(() => { window.doubles.accounts.value.offer.generation = 9n; window.dispatchEvent(new Event("focus")); });
    await p.waitForFunction(n => window.doubles.accounts.calls.length > n, checks);
    await p.evaluate(() => window.release());
    await head.getByText("Later", {exact: true}).waitFor();
    await p.locator(".toast").getByText(/wasn't sent/).waitFor();
    assert.equal((await calls(p, "submit")).length, 1);
    assert.equal(await message.inputValue(), "Hold this one");
    await p.getByRole("button", {name: "Send"}).click();
    await p.locator(".msg.user", {hasText: "Hold this one"}).waitFor();
    const sent = await calls(p, "submit");
    assert.equal(sent.length, 2);
    assert.equal(sent[1].offer.generation, "9n");

    // Created while disconnected: the message waits and Accounts reviving sends nothing.
    await p.evaluate(() => { window.doubles.accounts.value.state = {tag: "Disconnected"}; window.dispatchEvent(new Event("focus")); });
    await p.locator(".account").getByText("Model off").waitFor();
    await newAgent("Offline");
    await message.fill("Send when I say");
    await p.getByRole("button", {name: "Create agent"}).click();
    await head.getByText("Offline", {exact: true}).waitFor();
    assert.equal(await message.inputValue(), "Send when I say");
    await p.evaluate(() => { window.doubles.accounts.value.state = {tag: "Enabled"}; window.dispatchEvent(new Event("focus")); });
    await p.locator(".account").getByText(/calls left/).waitFor();
    assert.equal((await calls(p, "submit")).length, 2);
    assert.equal(await message.inputValue(), "Send when I say");
    assert.ok(await p.getByRole("button", {name: "Send"}).isEnabled());
    const storage = await p.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]);
    assert.deepEqual(storage, [0, 0, ""]);
    await p.context().close();
  }

  // 5. Reload: names come back from the manager alone, the first message stays visible.
  {
    const p = await page({width: 390, height: 844});
    await p.goto("http://conversation.localhost/?seed=1");
    await p.locator(".ticket[data-name=menu]").getByText("Make the app menu searchable").waitFor();
    assert.equal(await p.locator(".ticket[data-name=menu] .title").textContent(), "Menu");
    await p.locator(".ticket[data-name=old-model]").click();
    await p.locator(".head h1").getByText("Old model", {exact: true}).waitFor();
    await p.locator(".head .first").getByText("Summarize last week's notes").waitFor();
    await shot(p, "phone-named-session");
    await p.context().close();
  }
  for (const width of [390, 1280]) {
    const p = await page({width, height: 844});
    await p.goto("http://conversation.localhost/");
    await p.locator(".rail").getByRole("button", {name: "New agent"}).click();
    const message = p.getByRole("textbox", {name: "Message"});
    const name = p.getByRole("textbox", {name: "Name"});
    await name.fill("Atlas");
    await p.getByText("Agent instructions", {exact: true}).click();
    const instructions = p.getByRole("textbox", {name: "Instructions"});
    await instructions.fill("é".repeat(32769));
    assert.ok(await p.locator(".send").isDisabled());
    await p.locator(".reason").getByText(/64 KiB/).waitFor();
    await instructions.fill("Check the claims against the source.");
    await shot(p, "instructions-" + width);
    await message.fill("Keep this draft");
    await p.evaluate(() => window.doubles.manager.drop("create"));
    await p.getByRole("button", {name: "Start", exact: true}).click();
    const retry = p.locator(".composer").getByRole("button", {name: "Retry exactly"});
    await retry.waitFor();
    assert.ok(await name.isDisabled());
    assert.ok(await instructions.isDisabled());
    await message.fill("Still a draft");
    await shot(p, "retry-create-" + width);
    await retry.click();
    await p.locator(".head h1").getByText("Atlas", {exact: true}).waitFor();
    const [first, second] = await calls(p, "create");
    assert.deepEqual(first, second);
    assert.deepEqual(first.system, {tag: "Some", value: "Check the claims against the source."});
    assert.equal(await message.inputValue(), "Still a draft");
    assert.deepEqual(await calls(p, "submit"), []);
    await p.evaluate(() => window.doubles.manager.drop("fork"));
    await p.locator(".head").getByRole("button", {name: "Fork"}).click();
    await p.locator("dialog").getByRole("button", {name: "Fork"}).click();
    await p.locator(".head").getByRole("button", {name: "Retry fork"}).click();
    await p.locator(".head h1").getByText("Atlas 2", {exact: true}).waitFor();
    const forks = await calls(p, "fork");
    assert.equal(forks.length, 2);
    assert.deepEqual(forks[0], forks[1]);
    assert.equal(await message.inputValue(), "");
    if (width === 390) await p.getByRole("button", {name: "All agents"}).click();
    await p.locator(".rail").getByRole("button", {name: "New agent"}).click();
    await p.getByText("Agent instructions", {exact: true}).click();
    assert.equal(await instructions.inputValue(), "");
    assert.equal(await name.inputValue(), "");
    await name.fill("Proof");
    await p.getByRole("button", {name: "Reviewer", exact: true}).click();
    assert.equal(await name.inputValue(), "Proof");
    assert.equal((await calls(p, "create")).length, 2);
    assert.deepEqual(await calls(p, "submit"), []);
    await p.context().close();
  }

  // 6. Desktop and phone: Finished(Stopped("model call in doubt")) renders as
  // Outcome unknown with its warning, distinct from ordinary model failed,
  // with no horizontal overflow and no automatic resend.
  for (const [label, viewport] of [["desktop", {width: 1280, height: 800}], ["phone", {width: 390, height: 844}]]) {
    const p = await page(viewport);
    await p.goto("http://conversation.localhost/?seed=doubt");
    const doubtTicket = p.locator(".ticket[data-name=in-doubt]");
    const failTicket = p.locator(".ticket[data-name=known-fail]");
    await doubtTicket.getByText("Outcome unknown").waitFor();
    await failTicket.getByText("Failed").waitFor();
    assert.ok(await doubtTicket.evaluate(n => n.classList.contains("unsure") && !n.classList.contains("failed")));
    assert.doesNotMatch(await doubtTicket.locator(".meta").innerText(), /\bFailed\b/);
    assert.ok(await failTicket.evaluate(n => n.classList.contains("failed") && !n.classList.contains("unsure")));
    assert.doesNotMatch(await failTicket.locator(".meta").innerText(), /Outcome unknown/);

    await doubtTicket.click();
    await p.locator(".head .facts .state.unsure").getByText("Outcome unknown", {exact: true}).waitFor();
    assert.equal(await p.locator(".head .facts .state.failed").count(), 0);
    const doubtBanner = p.locator(".conversation .banner.warn[role=note]");
    await doubtBanner.waitFor();
    assert.equal(await p.locator(".conversation .banner.warn").count(), 1);
    const doubtText = await doubtBanner.innerText();
    assert.match(doubtText, /^Outcome unknown\./);
    assert.match(doubtText, /The provider may have processed this model call\. Check the conversation first, because a new message may cost another request\./);
    assert.doesNotMatch(doubtText, /The last run stopped:/);
    assert.deepEqual(await calls(p, "submit"), []);
    await shot(p, label + "-model-doubt");

    if (label === "phone") await p.getByRole("button", {name: "All agents"}).click();
    await failTicket.click();
    await p.locator(".head .facts .state.failed").getByText("Failed", {exact: true}).waitFor();
    assert.equal(await p.locator(".head .facts .state.unsure").count(), 0);
    assert.equal(await p.locator(".conversation .banner.warn[role=note]").count(), 0);
    assert.equal(await p.locator(".conversation .banner.warn").count(), 1);
    const failText = await p.locator(".conversation .banner.warn").innerText();
    assert.equal(failText, "The last run stopped: model failed");
    assert.doesNotMatch(failText, /Outcome unknown|may have processed|cost another request/);
    assert.deepEqual(await calls(p, "submit"), []);
    await shot(p, label + "-model-failed");

    // Live run settling into model call in doubt flips to Outcome unknown + warning without any automatic resend.
    await p.getByRole("textbox", {name: "Message"}).fill("Try once more");
    await p.getByRole("button", {name: "Send", exact: true}).click();
    await p.locator(".head .facts .state.working").getByText("Working", {exact: true}).waitFor();
    assert.equal((await calls(p, "submit")).length, 1);
    await p.evaluate(() => {
      const s = window.doubles.manager.places.get("known-fail");
      s.last = [BigInt(s.active), {tag: "Finished", value: {tag: "Stopped", value: "model call in doubt"}}];
      s.active = null;
      s.version++;
    });
    await p.locator(".head .facts .state.unsure").getByText("Outcome unknown", {exact: true}).waitFor();
    await p.locator(".conversation .banner.warn[role=note]").getByText(/The provider may have processed this model call/).waitFor();
    assert.equal(await p.locator(".conversation .banner.warn").count(), 1);
    const statusCalls = await p.evaluate(() => window.doubles.manager.calls.filter(c => c[0] === "status").length);
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await p.waitForFunction(n => window.doubles.manager.calls.filter(c => c[0] === "status").length > n, statusCalls);
    assert.equal((await calls(p, "submit")).length, 1);
    await shot(p, label + "-live-doubt");
    await p.context().close();
  }
  // 7. App access: nothing is allowed until confirmed, two keys over one
  // action are separate, revocation is immediate and the summary follows.
  for (const [label, viewport] of [["desktop", {width: 1280, height: 800}], ["phone", {width: 390, height: 844}]]) {
    const p = await page(viewport);
    await p.goto("http://conversation.localhost/?seed=1&apps=1");
    await p.locator(".ticket[data-name=menu]").click();
    await p.locator(".facts").getByRole("button", {name: "No app access"}).waitFor();
    await p.getByRole("textbox", {name: "Message"}).fill("Only for this agent");
    await p.locator(".facts .permissions").click();
    const dialog = p.locator("dialog.access");
    await dialog.getByRole("heading", {name: "Mosaic"}).waitFor();
    await dialog.getByRole("heading", {name: "Notes"}).waitFor();
    assert.equal(await dialog.locator(".badge.on").count(), 0);
    await dialog.locator(".perm[data-key=paint_small]").getByText(/Separate from Paint large/).waitFor();
    await shot(p, label + "-access-off");
    await dialog.getByRole("button", {name: "Allow Mosaic Paint small"}).click();
    assert.deepEqual(await calls(p, "consent"), []);
    const confirmSmall = dialog.getByRole("group", {name: "Confirm Paint small"});
    await confirmSmall.waitFor();
    await p.evaluate(() => {
      window.doubles.manager.apps[0].description = "Change up to 6 tiles at once.";
      window.dispatchEvent(new Event("focus"));
    });
    await dialog.getByText("Change up to 6 tiles at once.").waitFor();
    assert.equal(await confirmSmall.count(), 0);
    assert.deepEqual(await calls(p, "consent"), []);
    await dialog.getByRole("button", {name: "Allow Mosaic Paint small"}).click();
    await confirmSmall.getByRole("button", {name: "Allow", exact: true}).click();
    await dialog.locator(".perm[data-key=paint_small] .badge.on").waitFor();
    assert.equal(await dialog.locator(".perm[data-key=paint_large] .badge.on").count(), 0);
    const [grant] = await calls(p, "consent");
    assert.deepEqual(grant.choice, {app: "mosaic", birth: "mosaic-birth-1", key: "paint_small", expected: "0n", allow: true});
    await shot(p, label + "-access-on");
    await dialog.getByRole("button", {name: "Close"}).click();
    await p.locator(".facts").getByRole("button", {name: "Apps: Mosaic"}).waitFor();
    await p.locator(".composer").getByText("Apps on: Mosaic").waitFor();
    // The operator changes the key: it stays listed for revocation but is off.
    await p.evaluate(() => { window.doubles.manager.apps[0].description = "Change up to 9 tiles."; window.dispatchEvent(new Event("focus")); });
    await p.locator(".facts").getByRole("button", {name: "No app access"}).waitFor();
    await p.locator(".facts").getByRole("button", {name: "No app access"}).click();
    await dialog.locator(".perm[data-key=paint_small] .badge.review").waitFor();
    await dialog.getByText(/Revoke the old permission/).waitFor();
    assert.equal(await dialog.locator(".perm[data-key=paint_small] button").count(), 1);
    await dialog.getByRole("button", {name: "Revoke Mosaic Paint small"}).click();
    await dialog.locator(".perm[data-key=paint_small] .badge.off").waitFor();
    assert.deepEqual((await calls(p, "consent")).map(c => c.choice.allow), [true, false]);
    assert.deepEqual(await calls(p, "submit"), []);

    // The MCP command sits below the grants, names this agent's current birth,
    // and a same-name replacement never leaves the old command on screen.
    const mcp = dialog.locator("details.mcp");
    assert.equal(await mcp.getAttribute("open"), null);
    assert.ok(await dialog.locator(".app").last().evaluate((app, d) => app.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING,
      await mcp.elementHandle()));
    await mcp.getByText("Use from an MCP client").click();
    const birth = await p.evaluate(() => window.doubles.manager.places.get("menu").birth);
    const command = mcp.locator(".command");
    assert.equal(await command.textContent(), 'AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp menu ' + birth + ')" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call');
    await mcp.getByText(/15 minutes/).waitFor();
    await mcp.getByRole("button", {name: "Copy command"}).click();
    await mcp.getByRole("status").getByText(/^Copied/).waitFor();
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp menu ' + birth + ')" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call');
    await shot(p, label + "-access-mcp");
    await p.evaluate(() => {
      const m = window.doubles.manager;
      m.places.delete("menu");
      m.seed("menu", {entries: [{tag: "User", value: "A new menu agent"}]});
      window.dispatchEvent(new Event("focus"));
    });
    await dialog.waitFor({state: "hidden"});
    const reborn = await p.evaluate(() => window.doubles.manager.places.get("menu").birth);
    assert.notEqual(reborn, birth);
    await p.locator(".head .first").getByText("A new menu agent").waitFor();
    assert.equal(await p.getByRole("textbox", {name: "Message"}).inputValue(), "");
    await p.locator(".facts .permissions").click();
    await dialog.locator("details.mcp summary").click();
    assert.equal(await dialog.locator(".command").textContent(), 'AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp menu ' + reborn + ')" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call');
    assert.equal(await dialog.locator(".copy-note").textContent(), "");
    await dialog.getByRole("button", {name: "Close"}).click();

    // Two installations can share a long birth prefix and two keys can
    // have the same display text. Confirm the exact selection on both sizes.
    const twinBirth = "mosaic-birth-" + "a".repeat(50);
    await p.evaluate(birth => {
      const m = window.doubles.manager;
      const paint = m.apps[0];
      m.apps.push({...paint, birth, tool: "app_other_paint"},
        {...paint, birth, key: "paint-small", tool: "app_other_dashed"});
    }, twinBirth);
    await p.locator(".facts .permissions").click();
    const twinLabel = "Mosaic · mosaic / " + twinBirth;
    const twin = dialog.getByRole("region", {name: twinLabel, exact: true});
    await twin.getByRole("button", {name: "Allow " + twinLabel + " Paint small · paint-small", exact: true}).click();
    const review = twin.getByRole("group", {name: "Confirm Paint small · paint-small", exact: true});
    assert.ok((await review.innerText()).includes(twinLabel));
    assert.ok(await dialog.locator(".access-body").evaluate(n => n.scrollWidth <= n.clientWidth));
    await review.getByRole("button", {name: "Allow", exact: true}).click();
    await twin.locator(".perm[data-key=paint-small] .badge.on").waitFor();
    assert.equal(await dialog.locator(".badge.on").count(), 1);
    const chosen = (await calls(p, "consent")).at(-1);
    assert.deepEqual(chosen.choice, {app: "mosaic", birth: twinBirth, key: "paint-small", expected: "0n", allow: true});
    assert.equal(chosen.session.expected.text, reborn);
    await dialog.getByRole("button", {name: "Close"}).click();

    // A birth that isn't a canonical Place key gets no command at all.
    await p.evaluate(() => {
      const m = window.doubles.manager;
      m.places.delete("menu");
      m.seed("menu", {entries: [{tag: "User", value: "Odd birth"}]});
      m.places.get("menu").birth = "x; rm -rf ~";
      window.dispatchEvent(new Event("focus"));
    });
    await p.locator(".head .first").getByText("Odd birth").waitFor();
    await p.locator(".facts .permissions").click();
    await dialog.locator("details.mcp summary").click();
    await dialog.getByText(/no command is offered/).waitFor();
    assert.equal(await dialog.locator(".command").count(), 0);
    assert.deepEqual(await calls(p, "submit"), []);
    await p.context().close();
  }

  // 8. Freshness: another device's reply shows up on the visible page without
  // a reload, and the draft, focus and selection being typed are untouched.
  {
    const p = await page({width: 1280, height: 800});
    await p.goto("http://conversation.localhost/?seed=1&refresh=400");
    await p.locator(".ticket[data-name=menu]").click();
    await p.locator(".log").getByText("I added a search field").waitFor();
    const message = p.getByRole("textbox", {name: "Message"});
    await message.fill("Typing while it updates");
    await message.evaluate(node => node.setSelectionRange(3, 9));
    await p.evaluate(() => {
      const s = window.doubles.manager.places.get("menu");
      s.entries.push({tag: "Inform", value: "Reply written on the phone."});
      s.version++;
      window.doubles.manager.seed("new", {entries: [{tag: "User", value: "Started on the phone"}]});
    });
    await p.locator(".log").getByText("Reply written on the phone.").waitFor();
    const other = p.locator(".ticket[data-name=new]");
    await other.waitFor();
    assert.deepEqual(await message.evaluate(node => [node.value, node === document.activeElement, node.selectionStart, node.selectionEnd]),
      ["Typing while it updates", true, 3, 9]);
    await other.click();
    await p.locator(".log").getByText("Started on the phone").waitFor();
    assert.equal(await message.inputValue(), "");
    assert.deepEqual(await calls(p, "submit"), []);
    await p.context().close();
  }
}

try {
  if (!process.argv.includes("--handoff-only")) await conversations();
  // 9. From a session's project work to review in Surface, on both sizes, and a
  // closed agent service that turns sending off until it is back.
  for (const [label, viewport] of [["desktop", {width: 1280, height: 800}], ["phone", {width: 390, height: 844}]]) {
    const p = await page(viewport);
    await p.goto("http://conversation.localhost/?seed=work&project=Home&wire=1");
    await p.locator(".ticket[data-name=search]").click();
    await p.locator(".log").getByText("Proposed menu-search as #12").waitFor();
    assert.ok(await p.locator(".plan").isHidden());
    await p.getByRole("link", {name: "Review menu-search in Surface"}).waitFor();
    await p.getByRole("button", {name: "Plan and changes"}).click();
    const work = p.getByRole("region", {name: "Project work"});
    await work.locator(".change.proposed[data-change=menu-search]").getByText("Proposed #12").waitFor();
    await work.locator(".change.failed[data-change=menu-docs]").getByText("Last step: change not found").waitFor();
    assert.equal(await work.locator(".change[data-change=menu-docs] a").count(), 0);
    assert.equal(await p.locator(".ticket[data-name=search] .ready").textContent(), "Proposal #12 ready to review");
    const expected = "https://surface.example.test/#review=" + encodeURIComponent(JSON.stringify(
      {change: "menu-search", tip: {rev: tip, generation: "5"}, proposal: 12}));
    const head = p.locator(".head").getByRole("link", {name: "Review menu-search in Surface"});
    assert.equal(await head.getAttribute("href"), expected);
    assert.equal(await head.getAttribute("target"), "_blank");
    assert.equal(await head.getAttribute("rel"), "noopener noreferrer");
    assert.equal(await work.getByRole("link", {name: /Review and land in Surface/}).getAttribute("href"), expected);
    await shot(p, label + "-project-work");

    const message = p.getByRole("textbox", {name: "Message"});
    await message.fill("Now fix the docs change");
    const send = p.getByRole("button", {name: /^Send/});
    assert.ok(await send.isEnabled());
    const listed = (await calls(p, "sessions")).length;
    await p.evaluate(() => window.wireState("closed"));
    await p.locator(".conn").getByText("The agent service is disconnected").waitFor();
    await p.locator(".conn").getByRole("button", {name: "Reload"}).waitFor();
    await p.locator(".reason").getByText(/disconnected. Copy your draft/).waitFor();
    assert.ok(await send.isDisabled());
    await shot(p, label + "-offline");
    await p.evaluate(() => { window.wireState("reconnecting"); window.wireState("open"); });
    await p.locator(".conn").waitFor({state: "hidden"});
    assert.ok(await send.isEnabled());
    assert.equal(await message.inputValue(), "Now fix the docs change");
    await p.waitForFunction(n => window.doubles.manager.calls.filter(c => c[0] === "sessions").length > n, listed);
    assert.deepEqual(await calls(p, "submit"), []);

    // The optional Dev editor also accepts the same public review selection.
    await p.context().close();
    const dev = await page(viewport);
    await dev.goto("https://dev.example.test/" + new URL(expected).hash);
    await dev.waitForFunction(() => !location.hash && document.querySelector("#profile"));
    assert.equal(await dev.evaluate(() => window.opener), null);
    const claims = {iss:"hirsel-os", aud:"codebase", sub:"owner", exp:Math.floor(Date.now()/1000) + 60};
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
      const claims = {iss:"hirsel-os", aud, sub, exp:Math.floor(Date.now()/1000) + 60};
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
