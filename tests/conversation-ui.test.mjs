// Conversation view logic against local doubles of the manager and Accounts wires.
import {after, test} from "node:test";
import assert from "node:assert/strict";
import {Agents} from "../conversation/web/client.js";
import {
  accessGroups, activeApps, allowance, baseOf, blocked, compose, decompose, explain, labels, mcpCommand, parseContext, phase, reviewLink, slug,
  suggest, validModel,
  validName,
} from "../conversation/web/model.js";
import {Accounts, Manager} from "./conversation-ui-double.mjs";

const REV = "ab".repeat(32);
const fragment = value => "#context=" + encodeURIComponent(JSON.stringify(value));
let seed = 0;
const random = n => Uint8Array.from({length: n}, () => ++seed % 256);

const opened = [];
after(() => { for (const agents of opened) agents.close(); });

async function setup({account = {}, sessions = {}} = {}) {
  const manager = new Manager();
  for (const [name, options] of Object.entries(sessions)) manager.seed(name, options);
  const accounts = new Accounts(account);
  const agents = new Agents({manager, accounts, random, projectScopes: true});
  opened.push(agents);
  await Promise.all([agents.list(), agents.refreshAccount()]);
  return {manager, accounts, agents};
}

const ops = (manager, op) => manager.calls.filter(([name]) => name === op).map(([, arg]) => arg);

test("Saved project context accepts only a saved revision with relative UTF-8 ranges", () => {
  const good = {change: "feature/menu", tip: {rev: REV, generation: 12}, selections: [{path: "src/é.hirsel", start: 3, end: 9}]};
  assert.deepEqual(parseContext(fragment(good)),
    {change: "feature/menu", tip: {rev: REV, generation: "12"}, selections: [{path: "src/é.hirsel", start: 3, end: 9}]});
  assert.equal(parseContext(""), null);
  assert.equal(parseContext("#agent=x"), null);
  const bad = [
    {...good, token: "eyJ.a.b"},                         // any extra field, e.g. a credential
    {...good, tip: {...good.tip, access: "x"}},
    {...good, selections: [{...good.selections[0], token: "x"}]},
    {...good, tip: {rev: REV.toUpperCase(), generation: 1}},
    {...good, tip: {rev: REV, generation: -1}},
    {...good, tip: {rev: REV, generation: "18446744073709551616"}},
    {...good, selections: [{path: "../secret", start: 0, end: 1}]},
    {...good, selections: [{path: "/etc/passwd", start: 0, end: 1}]},
    {...good, selections: [{path: "a//b", start: 0, end: 1}]},
    {...good, selections: [{path: "a", start: 5, end: 4}]},
    {...good, change: "two words"},
    {change: "x", tip: good.tip},
  ];
  for (const value of bad) assert.throws(() => parseContext(fragment(value)), {code: "invalid"}, JSON.stringify(value));
  assert.throws(() => parseContext("#context=%7Bnot-json"), {code: "invalid"});
  assert.equal(parseContext(fragment({...good, tip: {rev: REV, generation: "18446744073709551615"}})).tip.generation,
    "18446744073709551615");
});

test("A message with context reads back as the same text and context", () => {
  const context = {change: "c", tip: {rev: REV, generation: "4"}, selections: [{path: "a.txt", start: 0, end: 2}]};
  assert.deepEqual(decompose(compose("line one\nline two", context)), {text: "line one\nline two", context});
  assert.deepEqual(decompose("plain"), {text: "plain", context: null});
});

test("Model names follow the Accounts rule", () => {
  for (const ok of ["deepseek/deepseek-v4.1-flash-1214", "a/b", "A_1/x.y-z"]) assert.ok(validModel(ok), ok);
  for (const no of ["", "nomodel", "/a", "a/", "a/b/c", "a b/c", "a/b:free", "é/x", "a/" + "x".repeat(159)]) {
    assert.ok(!validModel(no), no);
  }
});

test("Sending needs an enabled, unspent allowance for the agent's own model", () => {
  const status = (state, used = 0n, model = "acme/large-1") => ({status: {state: {tag: state}, offer: {model, generation: 1n}, limit: 5n, used}});
  const idle = {model: "acme/large-1", status: {active: {tag: "None"}}, pendingSend: null};
  const send = account => blocked({account, row: idle, text: "hi", scope: "Chat", projectScopes: false});
  assert.equal(send(status("Enabled")), null);
  assert.match(send(status("Disconnected")), /No model account/);
  assert.match(send(status("Paused")), /paused/);
  assert.match(send(status("Enabled", 5n)), /used up/);
  assert.match(send(status("Enabled", 9n)), /used up/);
  assert.match(send(status("Enabled", 0n, "acme/other-2")), /Start a new agent/);
  assert.match(send({error: new Error("down")}), /Can't reach Accounts/);
  assert.equal(allowance(status("Enabled", 2n)).text, "3 of 5 calls left");
  assert.match(blocked({account: status("Enabled"), row: idle, text: "hi", scope: "Propose", projectScopes: false}), /No project/);
  assert.match(blocked({account: status("Enabled"), row: {...idle, status: {active: {tag: "Some", value: 0n}}}, text: "hi", scope: "Chat"}), /Wait/);
});

test("An unconfirmed send is retried with every original field, even after the allowance changes", async () => {
  const {manager, accounts, agents} = await setup({sessions: {notes: {}}});
  const row = agents.rows.get("notes");
  const context = {change: "c", tip: {rev: REV, generation: "4"}, selections: []};
  manager.drop("submit");
  await assert.rejects(agents.send(row, {text: "Summarize", scope: "ReadProject", context}), {code: "unknown_outcome"});
  assert.equal(row.pendingSend.state, "doubt");
  // A fresh send is refused while the first is unresolved.
  assert.match(agents.blocked(row, "other", "Chat"), /unconfirmed/);
  accounts.value.offer.generation = 4n;
  accounts.value.state = {tag: "Paused"};
  await agents.refreshAccount();
  await agents.deliver(row);
  const [first, second] = ops(manager, "submit");
  assert.deepEqual(second, first);
  assert.equal(first.offer.generation, 3n);
  assert.deepEqual(first.scope, {tag: "ReadProject"});
  assert.equal(row.pendingSend, null);
  assert.deepEqual(row.messages.map(m => [m.role, m.text, m.context?.change]), [["user", "Summarize", "c"]]);
});

test("A definite refusal clears the pending send instead of offering a retry", async () => {
  const {manager, agents} = await setup({sessions: {notes: {}}});
  const row = agents.rows.get("notes");
  manager.refuse("submit", "stale");
  await assert.rejects(agents.send(row, {text: "hi", scope: "Chat", context: null}), {code: "stale"});
  assert.equal(row.pendingSend, null);
});

test("An unconfirmed fork keeps its id, version and names, and a replacement parent can't satisfy it", async () => {
  const {manager, agents} = await setup({sessions: {parent: {entries: [{tag: "User", value: "plan the menu"}]}}});
  const row = agents.rows.get("parent");
  await agents.load(row);
  manager.drop("fork");
  await assert.rejects(agents.fork(row, {base: "parent-2"}), {code: "unknown_outcome"});
  assert.equal(agents.unconfirmed.length, 1);
  // The parent is replaced under the same name before the retry.
  manager.places.delete("parent");
  manager.seed("parent", {entries: [{tag: "User", value: "something else"}]});
  const branch = await agents.retry(agents.unconfirmed[0]);
  const [first, second] = ops(manager, "fork");
  assert.deepEqual(second, first);
  assert.equal(first.version, 1n);
  assert.equal(first.model, row.status.model);
  assert.equal(first.expected_source.text, "birth-1");
  assert.equal(agents.unconfirmed.length, 0);
  assert.deepEqual(branch.messages.map(m => m.text), ["plan the menu"]);
});

test("Removal names the birth, so a same-name replacement survives", async () => {
  const {manager, agents} = await setup({sessions: {draft: {}}});
  const row = agents.rows.get("draft");
  manager.places.delete("draft");
  const replacement = manager.seed("draft");
  await assert.rejects(agents.remove(row), {code: "stale", message: /Nothing was removed/});
  assert.equal(manager.places.get("draft"), replacement);
  assert.equal(agents.rows.get("draft").birth, replacement.birth);
  await agents.remove(agents.rows.get("draft"));
  assert.equal(manager.places.size, 0);
  assert.equal(agents.rows.size, 0);
});

test("A new agent is created without an account and nothing is sent", async () => {
  const {manager, agents} = await setup({account: {state: "Disconnected"}});
  const row = await agents.create({model: "acme/large-1"});
  assert.deepEqual(ops(manager, "create"), [{name: row.name, system: {tag: "None"}, model: "acme/large-1"}]);
  assert.match(row.name, /^agent-[0-9a-f]{20}$/);
  assert.equal(ops(manager, "submit").length, 0);
  assert.match(agents.blocked(row, "hello", "Chat"), /No model account/);
});

test("Only explicit agent instructions are saved and the limit applies to UTF-8 bytes", async () => {
  const {manager, agents} = await setup({account: {state: "Disconnected"}});
  const instructions = "é".repeat(32768);
  const model = "acme/large-1";
  await assert.rejects(agents.create({model, instructions: instructions + "x"}), {code: "invalid"});
  assert.deepEqual(ops(manager, "create"), []);
  await agents.create({model, instructions});
  await agents.create({model, instructions: "  \n "});
  assert.deepEqual(ops(manager, "create").map(c => c.system), [{tag: "Some", value: instructions}, {tag: "None"}]);
  assert.deepEqual(ops(manager, "submit"), []);
});

test("An unconfirmed create retries the same name and instructions", async () => {
  const {manager, agents} = await setup();
  manager.drop("create");
  await assert.rejects(agents.create({model: "acme/large-1", base: "alpha", instructions: "Keep it brief."}), {code: "unknown_outcome"});
  const row = await agents.create({model: "acme/other-2", base: "beta"});
  const [first, second] = ops(manager, "create");
  assert.deepEqual(second, first);
  assert.deepEqual(first.system, {tag: "Some", value: "Keep it brief."});
  assert.match(row.name, /^alpha-[0-9a-f]{20}$/);
  assert.equal(row.model, "acme/large-1");
  assert.equal(manager.places.size, 1);
});

test("A registered agent whose first connection failed retries without a second birth", async () => {
  const {manager, agents} = await setup();
  const original = manager.create.bind(manager);
  manager.create = arg => {
    original(arg);
    throw Object.assign(new Error("session unreachable"), {code: "unavailable"});
  };
  await assert.rejects(agents.create({model: "acme/large-1", base: "first"}), {code: "unavailable"});
  const [request] = agents.unconfirmed;
  assert.match(explain(request.error), /couldn't start/);
  const registered = manager.places.get(request.argument.name);
  manager.create = original;
  manager.refuse("create", "unavailable");
  await assert.rejects(agents.retry(request), {code: "unavailable"});
  assert.equal(agents.unconfirmed.length, 1);
  assert.equal((await agents.retry(request)).birth, registered.birth);
  assert.equal(manager.places.size, 1);
  assert.equal(agents.unconfirmed.length, 0);
  assert.deepEqual(ops(manager, "submit"), []);
});

test("An uncertain fork keeps its cut, but a full session list rejects a new agent definitively", async () => {
  const {manager, agents} = await setup({sessions: {menu: {}}});
  const parent = agents.rows.get("menu");
  const fork = manager.fork.bind(manager);
  manager.fork = arg => ({...fork(arg), cut: null});
  await assert.rejects(agents.fork(parent), {code: "unknown_outcome"});
  const [request] = agents.unconfirmed;
  const first = structuredClone(request.argument);
  manager.fork = fork;
  manager.places.get("menu").version++;
  await agents.retry(request);
  assert.deepEqual(ops(manager, "fork"), [first, first]);
  assert.equal(manager.places.size, 2);
  manager.create = () => { throw Object.assign(new Error("session limit reached"), {code: "unavailable"}); };
  await assert.rejects(agents.create({model: "acme/large-1"}), error => /agent limit/.test(explain(error)));
  assert.deepEqual(agents.unconfirmed, []);
});

test("A missing inspection prevents both sending and unguarded removal", async () => {
  const {manager, agents} = await setup();
  manager.seed("waiting");
  manager.refuse("inspect", "missing");
  await agents.list();
  const row = agents.rows.get("waiting");
  assert.match(agents.blocked(row, "draft", "Chat"), /Refresh/);
  await assert.rejects(agents.remove(row), {code: "stale"});
  assert.deepEqual(ops(manager, "remove"), []);
  assert.deepEqual(ops(manager, "submit"), []);
});

test("Friendly names make valid, distinct manager names that read back the same after reload", async () => {
  assert.equal(slug("  Plan the Menu! "), "plan-the-menu");
  assert.equal(slug("Café_notes"), "cafe-notes");
  assert.equal(slug("菜单 ✓"), "");
  const long = slug("word ".repeat(40));
  assert.ok(long.length <= 43 && !long.endsWith("-"), long);

  const {manager, agents} = await setup({sessions: {menu: {entries: [{tag: "User", value: "plan the menu"}]}}});
  const a = await agents.create({model: "acme/large-1", base: "reading-list"});
  const b = await agents.create({model: "acme/large-1", base: "reading-list"});
  const plain = await agents.create({model: "acme/large-1"});
  const longest = await agents.create({model: "acme/large-1", base: long});
  for (const row of [a, b, plain, longest]) assert.ok(validName(row.name), row.name);
  assert.match(a.name, /^reading-list-[0-9a-f]{20}$/);
  assert.notEqual(a.name, b.name);
  await assert.rejects(agents.create({model: "acme/large-1", base: ""}), {code: "invalid"});

  const parent = agents.rows.get("menu");
  assert.equal(suggest(baseOf(parent.name), agents.rows.keys()), "menu-2");
  const fork = await agents.fork(parent, {base: "menu-2"});
  assert.match(fork.name, /^menu-2-[0-9a-f]{20}$/);
  assert.equal(ops(manager, "fork")[0].model, parent.status.model);
  assert.equal(suggest("menu-2", agents.rows.keys()), "menu-3");
  assert.equal(suggest("agent", agents.rows.keys()), "agent-2");

  // A fresh view over the same manager names every agent apart.
  const again = new Agents({manager, accounts: new Accounts(), random});
  opened.push(again);
  await again.list();
  const shown = labels(again.rows.keys());
  assert.equal(shown.get("menu"), "Menu");
  assert.equal(shown.get(fork.name), "Menu 2");
  assert.equal(shown.get(plain.name), "Agent");
  assert.equal(shown.get(a.name), "Reading list · " + a.name.slice(-20, -14));
  assert.equal(new Set(shown.values()).size, again.rows.size);
  assert.equal(again.rows.get(fork.name).title, "plan the menu");
});

test("A long transcript is read page by page, and a reused name drops the old history", async () => {
  const entries = Array.from({length: 150}, (_, i) => i % 3 === 2
    ? {tag: "Note", value: ["n", new Uint8Array()]}
    : {tag: i % 3 ? "Inform" : "User", value: "m" + i});
  const {manager, agents} = await setup({sessions: {long: {entries}}});
  const row = agents.rows.get("long");
  assert.equal(row.title, "m0");
  await agents.load(row);
  assert.deepEqual(row.messages.map(m => m.pos), entries.flatMap((e, i) => e.tag === "Note" ? [] : [i]));
  assert.ok(ops(manager, "transcript").every(a => a.limit <= 64n));
  manager.places.delete("long");
  manager.seed("long", {entries: [{tag: "User", value: "fresh"}]});
  await assert.rejects(agents.load(row), {code: "stale"});
  const next = agents.rows.get("long");
  assert.notEqual(next, row);
  await agents.load(next);
  assert.deepEqual(next.messages.map(m => m.text), ["fresh"]);
});

// Lash 2 harness/settle.hirsel stops a run whose model call may have
// reached the provider with exactly "model call in doubt".
test("A model call in doubt reads as an unknown outcome, while a known failure stays a failure", () => {
  const stopped = why => ({active: {tag: "None"}, last: {tag: "Some", value: [3n, {tag: "Finished", value: {tag: "Stopped", value: why}}]}});
  const doubt = phase(stopped("model call in doubt"));
  assert.equal(doubt.kind, "unsure");
  assert.equal(doubt.label, "Outcome unknown");
  assert.equal(doubt.detail, undefined);
  assert.match(doubt.warning, /provider may have processed/);
  assert.match(doubt.warning, /may cost another request/);
  for (const why of ["model failed", "no progress", "model call in doubt!", "Model call in doubt"]) {
    const known = phase(stopped(why));
    assert.deepEqual([known.kind, known.label, known.detail, known.warning], ["failed", "Failed", why, undefined]);
  }
  // Doubt warns but never blocks a deliberate new send.
  const account = {status: {state: {tag: "Enabled"}, offer: {model: "acme/large-1", generation: 1n}, limit: 5n, used: 1n}};
  const row = {model: "acme/large-1", status: stopped("model call in doubt"), pendingSend: null};
  assert.equal(blocked({account, row, text: "again", scope: "Chat", projectScopes: false}), null);
});

test("Stop cancels exactly the active run", async () => {
  const {manager, agents} = await setup({sessions: {busy: {active: 2}}});
  const row = agents.rows.get("busy");
  await agents.stop(row);
  assert.deepEqual(ops(manager, "cancel"), [{session: {name: "busy", expected: {text: "birth-1"}}, run: 2n}]);
  assert.equal(row.status.active.tag, "None");
  agents.close();
});

// Design 5: an app-defined key is the unit of consent. Two keys may name the
// same callable, and HirselOS never merges or interprets them.
const MOSAIC = "mosaic-birth-1";
const perm = (key, action, tool, name) => ({app: "mosaic", birth: MOSAIC, key, action, name, description: name + " on the board",
  tool, input: '{"type":"object"}'});
const SMALL = perm("paint_small", "paint", "app_mosaic_paint_small", "Paint up to 4 tiles");
const LARGE = perm("paint_large", "paint", "app_mosaic_paint_large", "Paint any number of tiles");
const READ = perm("read", "read", "app_mosaic_read", "Read the board");
const keyOf = (groups, key) => groups.flatMap(g => g.keys).find(k => k.key === key);

test("Consent labels distinguish agents, installations and keys that look alike", () => {
  const names = ["helper-123456abcdef0000", "helper-123456abcdef1111"];
  assert.deepEqual([...labels(names).values()], names.map(name => "Helper · " + name));
  const other = {...SMALL, birth: "mosaic-birth-2", tool: "app_second"};
  const twin = {...SMALL, key: "paint-small", tool: "app_dashed"};
  const groups = accessGroups({available: [SMALL, other, twin], allowed: []});
  assert.deepEqual(groups.map(g => g.label), ["Mosaic · mosaic / mosaic-birth-1", "Mosaic · mosaic / mosaic-birth-2"]);
  const first = keyOf(groups, SMALL.key);
  const second = keyOf(groups, twin.key);
  assert.equal(first.label, "Paint small · paint_small");
  assert.equal(second.label, "Paint small · paint-small");
  assert.deepEqual(first.shares, [second.label]);
  assert.equal(groups[1].keys[0].label, "Paint small");
});

test("Keys over one callable are granted and revoked apart, and a changed key stays off until allowed again", async () => {
  const {manager, agents} = await setup({sessions: {helper: {}}});
  manager.apps = [SMALL, LARGE, READ];
  const row = agents.rows.get("helper");
  await agents.permissions(row);
  assert.deepEqual(accessGroups(row.access).flatMap(g => g.keys.map(k => [k.key, k.state])),
    [["paint_large", "off"], ["paint_small", "off"], ["read", "off"]]);
  assert.deepEqual(activeApps(row.access), []);
  await agents.consent(row, row.access, SMALL, true);
  let groups = accessGroups(row.access);
  assert.equal(keyOf(groups, "paint_small").state, "on");
  assert.equal(keyOf(groups, "paint_large").state, "off");
  assert.deepEqual(keyOf(groups, "paint_small").shares, ["Paint large"]);
  assert.deepEqual(activeApps(row.access), ["Mosaic"]);
  await agents.consent(row, row.access, LARGE, true);
  await agents.consent(row, row.access, SMALL, false);
  groups = accessGroups(row.access);
  assert.deepEqual([keyOf(groups, "paint_small").state, keyOf(groups, "paint_large").state], ["off", "on"]);
  assert.deepEqual(ops(manager, "consent").map(c => [c.choice.key, c.choice.allow, c.choice.expected]),
    [["paint_small", true, 0n], ["paint_large", true, 1n], ["paint_small", false, 2n]]);
  // The operator installs an update that widens paint_large, then drops it.
  manager.apps = [SMALL, {...LARGE, description: "Paint and erase tiles"}, READ];
  await agents.permissions(row);
  assert.equal(keyOf(accessGroups(row.access), "paint_large").state, "review");
  assert.deepEqual(activeApps(row.access), []);
  await assert.rejects(agents.consent(row, row.access, LARGE, true), {code: "access_changed"});
  const previous = row.access.allowed[0].grant;
  await agents.consent(row, row.access, LARGE, false);
  await agents.consent(row, row.access, LARGE, true);
  assert.notEqual(row.access.allowed[0].grant, previous);
  // A private route change leaves every visible field equal; the manager's flag decides.
  assert.equal(keyOf(accessGroups(row.access), "paint_large").state, "on");
  manager.moved.add(LARGE.tool);
  await agents.permissions(row);
  assert.equal(keyOf(accessGroups(row.access), "paint_large").state, "review");
  manager.apps = [SMALL, READ];
  await agents.permissions(row);
  assert.equal(keyOf(accessGroups(row.access), "paint_large").state, "gone");
  await agents.consent(row, row.access, LARGE, false);
  assert.equal(keyOf(accessGroups(row.access), "paint_large"), undefined);
  assert.deepEqual(ops(manager, "submit"), []);
});

test("A review applies only to the same agent and catalog, even across a pending refresh", async () => {
  const {manager, agents} = await setup({sessions: {helper: {}}});
  manager.apps = [SMALL];
  const row = agents.rows.get("helper");
  const reviewed = await agents.permissions(row);
  assert.equal(await agents.permissions(row), reviewed);
  const release = manager.pause("permissions");
  const reading = agents.permissions(row);
  const pending = agents.consent(row, reviewed, SMALL, true);
  manager.apps = [{...SMALL, description: "Change up to 9 tiles"}];
  release();
  await reading;
  await assert.rejects(pending, {code: "access_changed"});
  assert.equal(row.access.version, reviewed.version);
  assert.notEqual(row.access, reviewed);
  const updated = row.access;
  manager.refuse("permissions", "unavailable");
  await agents.permissions(row);
  assert.equal(row.access, null);
  await assert.rejects(agents.consent(row, updated, SMALL, true), {code: "access_changed"});
  await agents.permissions(row);
  manager.seed("helper");
  await agents.sync("helper");
  await assert.rejects(agents.consent(row, row.access, SMALL, true), {code: "access_changed"});
  assert.deepEqual(ops(manager, "consent"), []);
});

test("An edit and a concurrent refresh keep one grant for the entire reviewed key", async () => {
  const {manager, agents} = await setup({sessions: {helper: {}}});
  const extra = {...READ, key: SMALL.key};
  manager.apps = [SMALL, extra, LARGE];
  const row = agents.rows.get("helper");
  const reviewed = await agents.permissions(row);
  const release = manager.pause("consent");
  const pending = agents.consent(row, reviewed, SMALL, true);
  const reading = agents.permissions(row);
  assert.equal(ops(manager, "permissions").length, 1);
  release();
  await Promise.all([pending, reading]);
  assert.deepEqual(row.access.allowed.map(a => [a.grant, a.active]), [[1n, true], [1n, true]]);
  await assert.rejects(agents.consent(row, reviewed, SMALL, false), {code: "access_changed"});
  await agents.consent(row, row.access, LARGE, true);
  manager.apps = [SMALL, LARGE];
  await agents.permissions(row);
  assert.deepEqual(row.access.allowed.map(a => a.active), [false, false, true]);
  assert.equal(keyOf(accessGroups(row.access), SMALL.key).state, "review");
  assert.equal(keyOf(accessGroups(row.access), LARGE.key).state, "on");
});

test("A consent conflict or lost reply reads access back and is never sent again", async () => {
  const {manager, agents} = await setup({sessions: {helper: {}}});
  manager.apps = [SMALL, READ];
  const row = agents.rows.get("helper");
  await agents.permissions(row);
  // Another device revokes nothing but moves the version first.
  manager.consent({session: {name: "helper", expected: {text: row.birth}}, choice: {...READ, expected: 0n, allow: true}});
  await assert.rejects(agents.consent(row, row.access, SMALL, true), {code: "access_changed"});
  assert.equal(row.access.version, 1n);
  assert.equal(keyOf(accessGroups(row.access), "read").state, "on");
  assert.equal(keyOf(accessGroups(row.access), "paint_small").state, "off");
  manager.drop("consent");
  await assert.rejects(agents.consent(row, row.access, SMALL, true), error => /couldn't confirm/.test(explain(error)));
  assert.equal(keyOf(accessGroups(row.access), "paint_small").state, "on");
  assert.equal(ops(manager, "consent").length, 2);
});

test("A refresh shows another device's agents and messages without sending or reopening anything", async () => {
  const {manager, agents} = await setup({sessions: {notes: {entries: [{tag: "User", value: "first"}]}}});
  const row = agents.rows.get("notes");
  await agents.load(row);
  row.pendingSend = {state: "doubt", request: {}, shown: {text: "held"}};
  const s = manager.places.get("notes");
  s.entries.push({tag: "Inform", value: "answered elsewhere"});
  s.version++;
  manager.seed("elsewhere");
  await Promise.all([agents.refresh(), agents.refresh()]);
  assert.equal(agents.rows.get("notes"), row);
  assert.deepEqual(row.messages.map(m => m.text), ["first", "answered elsewhere"]);
  assert.ok(agents.rows.has("elsewhere"));
  assert.equal(row.pendingSend.state, "doubt");
  assert.deepEqual(ops(manager, "submit"), []);
  assert.equal(ops(manager, "sessions").length, 2);
});

test("The MCP command names one session exactly and refuses anything a shell or option parser would reinterpret", () => {
  assert.equal(mcpCommand("menu-0a1b", "Qm9.x_y-z"), 'AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp menu-0a1b Qm9.x_y-z)" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call');
  assert.equal(mcpCommand("menu", "~home"), `AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp menu '~home')" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call`);
  const bad = [
    ["menu", ""], ["menu", "a b"], ["menu", "a'b"], ["menu", "$(id)"], ["menu", "a;b"], ["menu", "a\nb"], ["menu", "é"],
    ["menu", "-x"], ["menu", "x".repeat(129)], ["menu", undefined], ["Menu", "b"], ["-menu", "b"], ["", "b"], ["a".repeat(65), "b"],
  ];
  for (const [name, birth] of bad) assert.equal(mcpCommand(name, birth), null, JSON.stringify([name, birth]));
});

// Transcript entries as the session's repo tools write them (agents/session/repo.hirsel).
const call = (id, name, args) => ({tag: "Assistant", value: {text: "", calls: [{id, name,
  args: {tag: "Inline", value: new TextEncoder().encode(JSON.stringify(args))}}]}});
const result = (id, text, outcome = "Returned") => ({tag: "ToolResult", values: [id,
  outcome === "Returned" ? {tag: "Returned", value: {tag: "Inline", value: new TextEncoder().encode(text)}} : {tag: outcome, value: text},
  {text, error: outcome !== "Returned"}]});
const TIP = rev => rev + ":";

test("Project work follows each change only through a call and its own result, across transcript pages", async () => {
  const A = "a1".repeat(32), B = "b2".repeat(32), C = "c3".repeat(32);
  const filler = Array.from({length: 62}, (_, i) => ({tag: "Inform", value: "step " + i}));
  const {manager, agents} = await setup({sessions: {worker: {entries: [
    {tag: "User", value: "Add search"},
    ...filler,
    call("o1", "open_change", {name: "menu-search", target: "main"}),   // position 63: its result is on page two
    result("o1", TIP(A) + "4"),
    call("w1", "write_files", {change: "menu-search", expected: A + ":4", files: [], delete: ["x"]}),
    result("w1", "saved; the change tip is " + B + ":5"),
    call("p1", "propose", {change: "menu-search", expected: B + ":5"}),
    result("p1", "proposal 0"),
    {tag: "Inform", value: "proposal 9"},                                // prose never counts
    result("ghost", "proposal 7"),                                       // a result with no call
    call("w2", "write_files", {change: "other", expected: A + ":1", files: [], delete: ["y"]}),
    result("w2", "not saved: another writer moved the change. conflict 3; the tip is " + C + ":2. Read it and write again against that tip."),
    call("w3", "write_files", {change: "doubtful", expected: A + ":1", files: [], delete: ["y"]}),
    result("w3", "connection lost", "InDoubt"),
  ]}}});
  const row = agents.rows.get("worker");
  await agents.load(row);
  assert.deepEqual(row.work.map(({change, state, tip, proposal, target}) => ({change, state, tip, proposal, target})), [
    {change: "doubtful", state: "doubt", tip: null, proposal: null, target: null},
    {change: "other", state: "conflict", tip: null, proposal: null, target: null},
    {change: "menu-search", state: "proposed", tip: {rev: B, generation: "5"}, proposal: 0, target: "main"},
  ]);
  // A later save moves the tip, so the earlier proposal no longer describes it.
  const s = manager.places.get("worker");
  s.entries.push(call("w4", "write_files", {change: "menu-search", expected: B + ":5", files: [], delete: ["z"]}),
    result("w4", "saved; the change tip is " + C + ":6"));
  await agents.load(row);
  const menu = row.work.find(c => c.change === "menu-search");
  assert.deepEqual([menu.state, menu.tip, menu.proposal], ["saved", {rev: C, generation: "6"}, null]);
});

test("The Surface review link carries exactly the agreed fields, or nothing", () => {
  const tip = {rev: "d4".repeat(32), generation: String(Number.MAX_SAFE_INTEGER)};
  const href = reviewLink("https://surface.example.test/", {change: "menu-search", tip, proposal: 0});
  const url = new URL(href);
  assert.equal(url.origin + url.pathname + url.search, "https://surface.example.test/");
  assert.ok(url.hash.startsWith("#review="));
  assert.deepEqual(JSON.parse(decodeURIComponent(url.hash.slice(8))), {change: "menu-search", tip, proposal: 0});
  assert.deepEqual(JSON.parse(decodeURIComponent(new URL(reviewLink("https://surface.example.test/", {change: "c", tip, proposal: null})).hash.slice(8))),
    {change: "c", tip, proposal: null});
  const no = [
    [null, {change: "c", tip, proposal: 1}],
    ["https://user:pw@surface.example.test/", {change: "c", tip, proposal: 1}],
    ["javascript:alert(1)", {change: "c", tip, proposal: 1}],
    ["https://surface.example.test/", {change: "c", tip: null, proposal: null}],
    ["https://surface.example.test/", {change: "c", tip, proposal: 2 ** 53}],
    ["https://surface.example.test/", {change: "c", tip, proposal: -1}],
    ["https://surface.example.test/", {change: "c", tip, proposal: "1"}],
    ["https://surface.example.test/", {change: "c", tip: {...tip, generation: "18446744073709551616"}, proposal: null}],
    ["https://surface.example.test/", {change: "c", tip: {...tip, generation: "9007199254740992"}, proposal: null}],
    ["https://surface.example.test/?project=another", {change: "c", tip, proposal: 1}],
    ["https://surface.example.test/", {change: "c", tip: {...tip, generation: 5}, proposal: null}],
    ["https://surface.example.test/", {change: "two words", tip, proposal: null}],
  ];
  for (const [view, item] of no) assert.equal(reviewLink(view, item), null, JSON.stringify([view, item]));
});
