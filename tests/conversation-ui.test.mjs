// Conversation view logic against local doubles of the manager and Accounts wires.
import {after, test} from "node:test";
import assert from "node:assert/strict";
import {mount} from "../web/pages/conversation/app.js";
import {probe} from "./probe.mjs";
import {Window} from "happy-dom";
import {Agents} from "../web/pages/conversation/client.js";
import {
  accessGroups, activeApps, allowance, blocked, compose, decompose, explain, labels, parseContext, phase, reviewLink, slug,
  suggest, validModel,
  validName,
} from "../web/pages/conversation/model.js";
import {Accounts, Manager} from "./conversation-ui-double.mjs";

const REV = "ab".repeat(32);
const fragment = value => "#context=" + encodeURIComponent(JSON.stringify(value));
let seed = 0;
const random = n => Uint8Array.from({length: n}, () => ++seed % 256);

const opened = [];
after(() => { for (const agents of opened) agents.close(); });

async function setup({account = {}, sessions = {}, projectScopes = true} = {}) {
  const manager = new Manager();
  for (const [name, options] of Object.entries(sessions)) manager.seed(name, options);
  const accounts = new Accounts(account);
  const agents = new Agents({manager, accounts, random, projectScopes});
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
  const unrelated = "Other " + compose("hello", context);
  assert.deepEqual(decompose(unrelated), {text: unrelated, context: null});
  assert.match(compose("hello", context), /^Keld Dev saved context /);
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

test("Without a linked project, the client only sends Chat", async () => {
  const {manager, agents} = await setup({sessions: {notes: {}}, projectScopes: false});
  const row = agents.rows.get("notes");
  assert.deepEqual(row.status.scope, {tag: "None"});
  for (const scope of ["ReadProject", "Propose", "Unknown"]) {
    await assert.rejects(agents.send(row, {text: "hi", scope}), {code: "invalid"});
  }
  await agents.send(row, {text: "hi"});
  assert.deepEqual(ops(manager, "submit").map(c => c.scope), [{tag: "Chat"}]);
  assert.deepEqual(row.status.scope, {tag: "Some", value: {tag: "Chat"}});
});

test("An unconfirmed fork repeats the same request, and a deleted source can't lose the copy it made", async () => {
  const {manager, agents} = await setup({sessions: {parent: {entries: [{tag: "User", value: "plan the menu"}]}}});
  const row = agents.rows.get("parent");
  await agents.load(row);
  manager.drop("fork");
  await assert.rejects(agents.fork(row, "parent-2"), {code: "unknown_outcome"});
  assert.equal(agents.unconfirmed.length, 1);
  await agents.remove(row);
  const branch = await agents.retry(agents.unconfirmed[0]);
  const [first, second] = ops(manager, "fork");
  assert.deepEqual(second, first);
  assert.equal(agents.unconfirmed.length, 0);
  assert.deepEqual(branch.messages.map(m => m.text), ["plan the menu"]);
});

test("Removal is confirmed after a lost reply, and the name can't be used again", async () => {
  const {manager, agents} = await setup({sessions: {draft: {}}});
  manager.drop("remove");
  await assert.rejects(agents.remove(agents.rows.get("draft")), {code: "unknown_outcome"});
  await agents.remove(agents.rows.get("draft"));
  assert.equal(agents.rows.size, 0);
  const model = "acme/large-1";
  await assert.rejects(agents.create({model, name: "draft"}), error => error.code === "exists" && /taken/.test(explain(error)));
  assert.deepEqual(agents.unconfirmed, []);
  // Another device deleted this one, so only the refusal tells.
  manager.deleted.add("agent");
  assert.equal(suggest("agent", agents.names()), "agent");
  await assert.rejects(agents.create({model, name: "agent"}), {code: "exists"});
  assert.equal(suggest("agent", agents.names()), "agent-2");
});

test("A message sent while the agent works waits its turn and is then followed to its reply", async () => {
  const {manager, agents} = await setup({sessions: {notes: {}}});
  const row = agents.rows.get("notes");
  await agents.send(row, {text: "first", scope: "Chat", context: null});
  const placed = await agents.send(row, {text: "second", scope: "Chat", context: null});
  assert.equal(placed.tag, "Queued");
  assert.equal(row.status.waiting, 1n);
  assert.deepEqual(row.messages.map(m => m.text), ["first"]);
  manager.answer("notes", "one");
  await agents.load(row);
  assert.deepEqual(row.messages.map(m => m.text), ["first", "one", "second"]);
  assert.equal(row.status.waiting, 0n);
});

test("A new agent is created without an account and nothing is sent", async () => {
  const {manager, agents} = await setup({account: {state: "Disconnected"}});
  const row = await agents.create({model: "acme/large-1", name: "helper"});
  const [{key, ...sent}] = ops(manager, "create");
  assert.ok(key);
  assert.deepEqual(sent, {name: "helper", system: {tag: "None"}, model: "acme/large-1"});
  assert.equal(row.name, "helper");
  assert.equal(ops(manager, "submit").length, 0);
  assert.match(agents.blocked(row, "hello", "Chat"), /No model account/);
});

test("Only explicit agent instructions are saved and the limit applies to UTF-8 bytes", async () => {
  const {manager, agents} = await setup({account: {state: "Disconnected"}});
  const instructions = "é".repeat(32768);
  const model = "acme/large-1";
  await assert.rejects(agents.create({model, name: "a", instructions: instructions + "x"}), {code: "invalid"});
  assert.deepEqual(ops(manager, "create"), []);
  await agents.create({model, name: "a", instructions});
  await agents.create({model, name: "b", instructions: "  \n "});
  assert.deepEqual(ops(manager, "create").map(c => c.system), [{tag: "Some", value: instructions}, {tag: "None"}]);
  assert.deepEqual(ops(manager, "submit"), []);
});

test("An unconfirmed create retries the same name and instructions", async () => {
  const {manager, agents} = await setup();
  manager.drop("create");
  await assert.rejects(agents.create({model: "acme/large-1", name: "alpha", instructions: "Keep it brief."}), {code: "unknown_outcome"});
  const row = await agents.create({model: "acme/other-2", name: "beta"});
  const [first, second] = ops(manager, "create");
  assert.deepEqual(second, first);
  assert.deepEqual(first.system, {tag: "Some", value: "Keep it brief."});
  assert.equal(row.name, "alpha");
  assert.equal(row.model, "acme/large-1");
  assert.equal(manager.agents.size, 1);
});

test("An agent whose first connection failed is retried as the same agent", async () => {
  const {manager, agents} = await setup();
  const original = manager.create.bind(manager);
  manager.create = arg => {
    original(arg);
    throw Object.assign(new Error("session unreachable"), {code: "unavailable"});
  };
  await assert.rejects(agents.create({model: "acme/large-1", name: "first"}), {code: "unavailable"});
  const [request] = agents.unconfirmed;
  assert.match(explain(request.error), /couldn't start/);
  manager.create = original;
  assert.equal((await agents.retry(request)).name, "first");
  assert.equal(manager.agents.size, 1);
  assert.equal(agents.unconfirmed.length, 0);
});

test("A full platform rejects a new agent definitively", async () => {
  const {manager, agents} = await setup();
  manager.create = () => { throw Object.assign(new Error("session limit reached"), {code: "unavailable"}); };
  await assert.rejects(agents.create({model: "acme/large-1", name: "a"}), error => /agent limit/.test(explain(error)));
  assert.deepEqual(agents.unconfirmed, []);
});

test("An agent whose status can't be read can't be sent to", async () => {
  const {manager, agents} = await setup();
  manager.seed("waiting");
  manager.refuse("status", "unavailable");
  await agents.list();
  assert.match(agents.blocked(agents.rows.get("waiting"), "draft", "Chat"), /Refresh/);
});

test("Every page of a long agent list is read once", async () => {
  const names = Array.from({length: 130}, (_, i) => "agent-" + i);
  const {agents} = await setup({sessions: Object.fromEntries(names.map(name => [name, {}]))});
  assert.deepEqual([...agents.rows.keys()].sort(), [...names].sort());
});

test("The manager accepts the full 64-byte name for create and fork", async () => {
  const {manager, agents} = await setup();
  const name = slug("a".repeat(80));
  assert.equal(name.length, 64);
  assert.ok(!validName(name + "a"));
  const row = await agents.create({name, model: "acme/large-1"});
  const copy = await agents.fork(row, suggest(name, agents.names()));
  assert.equal(copy.name.length, 64);
  assert.deepEqual(ops(manager, "fork").map(c => c.from), [name]);
  await agents.remove(copy);
  assert.deepEqual(ops(manager, "remove"), [copy.name]);
});

test("Friendly names make valid names that read back the same after reload", async () => {
  assert.equal(slug("  Plan the Menu! "), "plan-the-menu");
  assert.equal(slug("Café_notes"), "cafe-notes");
  assert.equal(slug("菜单 ✓"), "");
  const long = slug("word ".repeat(40));
  assert.ok(validName(long) && !long.endsWith("-"), long);
  assert.ok(validName(suggest(long, [long])));
  const {agents} = await setup({sessions: {menu: {entries: [{tag: "User", value: "plan the menu"}]}}});
  await assert.rejects(agents.create({model: "acme/large-1", name: ""}), {code: "invalid"});
  const fork = await agents.fork(agents.rows.get("menu"), suggest("menu", agents.names()));
  assert.equal(fork.name, "menu-2");
  assert.equal(fork.title, "plan the menu");
  assert.equal(suggest("menu-2", agents.names()), "menu-3");
  const shown = labels(["menu", "menu-2", "reading-list", "reading_list"]);
  assert.deepEqual([...shown.values()], ["Menu", "Menu 2", "Reading list · reading-list", "Reading list · reading_list"]);
});

test("A long transcript is read page by page", async () => {
  const entries = Array.from({length: 150}, (_, i) => i % 3 === 2
    ? {tag: "Note", value: ["n", new Uint8Array()]}
    : {tag: i % 3 ? "Inform" : "User", value: "m" + i});
  const {manager, agents} = await setup({sessions: {long: {entries}}});
  const row = agents.rows.get("long");
  assert.equal(row.title, "m0");
  await agents.load(row);
  assert.deepEqual(row.messages.map(m => m.pos), entries.flatMap((e, i) => e.tag === "Note" ? [] : [i]));
  assert.ok(ops(manager, "transcript").every(a => a.limit <= 64n));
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
  assert.deepEqual(ops(manager, "cancel"), [{name: "busy", run: {tag: "Some", value: 2n}}]);
  assert.equal(row.status.active.tag, "None");
  agents.close();
});

// An app-defined key is the unit of consent. Two keys may name the
// same callable, and Keld never merges or interprets them.
const MOSAIC = "mosaic-birth-1";
const perm = (key, action, tool, name) => ({app: "mosaic", birth: MOSAIC, key, action, name, description: name + " on the board",
  tool, input: '{"type":"object"}'});
const SMALL = perm("paint_small", "paint", "app_mosaic_paint_small", "Paint up to 4 tiles");
const LARGE = perm("paint_large", "paint", "app_mosaic_paint_large", "Paint any number of tiles");
const READ = perm("read", "read", "app_mosaic_read", "Read the board");
const keyOf = (groups, key) => groups.flatMap(g => g.keys).find(k => k.key === key);

test("Consent labels distinguish installations and keys that look alike", () => {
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
  const first = row.access.version;
  await agents.consent(row, row.access, SMALL, true);
  let groups = accessGroups(row.access);
  assert.equal(keyOf(groups, "paint_small").state, "on");
  assert.equal(keyOf(groups, "paint_large").state, "off");
  assert.deepEqual(keyOf(groups, "paint_small").shares, ["Paint large"]);
  assert.deepEqual(activeApps(row.access), ["Mosaic"]);
  const second = row.access.version;
  await agents.consent(row, row.access, LARGE, true);
  const third = row.access.version;
  await agents.consent(row, row.access, SMALL, false);
  groups = accessGroups(row.access);
  assert.deepEqual([keyOf(groups, "paint_small").state, keyOf(groups, "paint_large").state], ["off", "on"]);
  assert.deepEqual(ops(manager, "consent").map(c => [c.choice.key, c.choice.allow, c.choice.expected]),
    [["paint_small", true, first], ["paint_large", true, second], ["paint_small", false, third]]);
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

test("A review applies only to the same catalog, even across a pending refresh", async () => {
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
  assert.notEqual(row.access.version, reviewed.version);
  assert.notEqual(row.access, reviewed);
  const updated = row.access;
  manager.refuse("permissions", "unavailable");
  await agents.permissions(row);
  assert.equal(row.access, null);
  await assert.rejects(agents.consent(row, updated, SMALL, true), {code: "access_changed"});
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
  const other = manager.consent({name: "helper", choice: {...READ, expected: row.access.version, allow: true}});
  await assert.rejects(agents.consent(row, row.access, SMALL, true), {code: "access_changed"});
  assert.equal(row.access.version, other.version);
  assert.equal(keyOf(accessGroups(row.access), "read").state, "on");
  assert.equal(keyOf(accessGroups(row.access), "paint_small").state, "off");
  manager.drop("consent");
  await assert.rejects(agents.consent(row, row.access, SMALL, true), error => /couldn't confirm/.test(explain(error)));
  assert.equal(keyOf(accessGroups(row.access), "paint_small").state, "on");
  assert.equal(ops(manager, "consent").length, 2);
});

test("A private route change invalidates a review even when the displayed offers match", async () => {
  const {manager, agents} = await setup({sessions: {helper: {}}});
  manager.apps = [SMALL];
  const row = agents.rows.get("helper");
  const reviewed = await agents.permissions(row);
  const release = manager.pause("consent");
  const granting = agents.consent(row, reviewed, SMALL, true);
  manager.moved.add(SMALL.tool);
  release();
  await assert.rejects(granting, {code: "access_changed"});
  assert.notEqual(row.access.version, reviewed.version);
  assert.deepEqual(row.access.available, reviewed.available);
  assert.deepEqual(row.access.allowed, []);
  assert.equal(ops(manager, "consent").length, 1);
});

test("An unavailable or unauthorized review cannot grant new access", async () => {
  const {manager, agents} = await setup({sessions: {helper: {}}});
  manager.apps = [SMALL];
  const row = agents.rows.get("helper");
  const reviewed = await agents.permissions(row);
  await assert.rejects(agents.consent(row, reviewed, READ, true), {code: "access_changed"});
  await assert.rejects(agents.consent(row, reviewed, SMALL, "false"), {code: "access_changed"});
  assert.equal(ops(manager, "consent").length, 0);
  manager.refuse("consent", "forbidden");
  await assert.rejects(agents.consent(row, reviewed, SMALL, true), {code: "forbidden"});
  assert.equal(row.access, null);
  assert.equal(row.accessError.code, "forbidden");
  await assert.rejects(agents.consent(row, reviewed, SMALL, true), {code: "access_changed"});
  assert.equal(ops(manager, "consent").length, 1);
  assert.deepEqual(manager.permissions("helper").allowed, []);
});

test("A refresh shows another device's agents and messages without sending or reopening anything", async () => {
  const {manager, agents} = await setup({sessions: {notes: {entries: [{tag: "User", value: "first"}]}}});
  const row = agents.rows.get("notes");
  await agents.load(row);
  row.pendingSend = {state: "doubt", request: {}, shown: {text: "held"}};
  const s = manager.agents.get("notes");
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
    call("w1", "apply_patch", {patch: "*** Begin Patch\n*** Delete File: x\n*** End Patch"}),
    result("w1", "saved; the change tip is " + B + ":5\nchange: menu-search\npaths:\nx"),
    call("p1", "propose", {change: "menu-search", expected: B + ":5"}),
    result("p1", "proposal 0"),
    {tag: "Inform", value: "proposal 9"},                                // prose never counts
    result("ghost", "proposal 7"),                                       // a result with no call
    call("w2", "apply_patch", {patch: "*** Begin Patch\n*** Delete File: x\n*** End Patch"}),
    result("w2", "not saved: another writer moved the change. conflict 3; the tip is " + C + ":2. Read the change again.\nchange: other"),
    call("o3", "open_change", {name: "doubtful", target: "main"}), result("o3", A + ":1"),
    call("w3", "apply_patch", {patch: "*** Begin Patch\n*** Delete File: x\n*** End Patch"}),
    result("w3", "connection lost", "InDoubt"),
  ]}}});
  const row = agents.rows.get("worker");
  await agents.load(row);
  assert.deepEqual(row.work.map(({change, state, tip, proposal, target}) => ({change, state, tip, proposal, target})), [
    {change: "doubtful", state: "doubt", tip: {rev: A, generation: "1"}, proposal: null, target: "main"},
    {change: "other", state: "conflict", tip: null, proposal: null, target: null},
    {change: "menu-search", state: "proposed", tip: {rev: B, generation: "5"}, proposal: 0, target: "main"},
  ]);
  // A later save moves the tip, so the earlier proposal no longer describes it.
  const s = manager.agents.get("worker");
  s.entries.push(call("w4", "apply_patch", {patch: "*** Begin Patch\n*** Delete File: x\n*** End Patch"}),
    result("w4", "saved; the change tip is " + C + ":6\nchange: menu-search\npaths:\nz"));
  await agents.load(row);
  const menu = row.work.find(c => c.change === "menu-search");
  assert.deepEqual([menu.state, menu.tip, menu.proposal], ["saved", {rev: C, generation: "6"}, null]);
});

test("The Surface review link carries exactly the agreed fields, or nothing", () => {
  const tip = {rev: "d4".repeat(32), generation: String(Number.MAX_SAFE_INTEGER)};
  const url = new URL(reviewLink({change: "menu-search", tip, proposal: 0}), "https://hub.example.test");
  assert.ok(url.hash.startsWith("#review="));
  assert.deepEqual(JSON.parse(decodeURIComponent(url.hash.slice(8))), {change: "menu-search", tip, proposal: 0});
  assert.deepEqual(JSON.parse(decodeURIComponent(new URL(reviewLink({change: "c", tip, proposal: null}), "https://hub.example.test").hash.slice(8))),
    {change: "c", tip, proposal: null});
  const no = [
    {change: "c", tip: null, proposal: null},
    {change: "c", tip, proposal: 2 ** 53},
    {change: "c", tip, proposal: -1},
    {change: "c", tip, proposal: "1"},
    {change: "c", tip: {...tip, generation: "18446744073709551616"}, proposal: null},
    {change: "c", tip: {...tip, generation: "9007199254740992"}, proposal: null},
    {change: "c", tip: {...tip, generation: 5}, proposal: null},
    {change: "two words", tip, proposal: null},
  ];
  for (const item of no) assert.equal(reviewLink(item), null, JSON.stringify(item));
});

const settle = () => new Promise(resolve => setImmediate(resolve));

async function openView(t) {
  const win = new Window({url:"https://chat.keld.test/"});
  for (const key of ["window", "document", "history", "location"]) globalThis[key] = win[key];
  const ui = probe("Conversation");
  const manager = new Manager(), accounts = new Accounts();
  const app = await mount(null, {open:async name => ({agents:manager, accounts})[name], project:true}, {ui, random});
  t.after(async () => {
    await app.unmount();
    await win.happyDOM.close();
    for (const key of ["window", "document", "history", "location"]) delete globalThis[key];
  });
  return {ui, manager, accounts};
}

test("Conversation controls bind a reviewed allowance, a separate draft and a single exact retry", async t => {
  const {ui, manager, accounts} = await openView(t);
  ui.press("New agent");
  ui.press("Agent instructions");
  ui.press("Planner");
  ui.find("Instructions").edit("Use an accessible palette.");
  ui.find("Message").edit("Add the grid.");
  ui.press("Propose changes");
  const release = manager.pause("create");
  ui.press("Start");
  accounts.value.offer.generation++;
  ui.press("Check allowance");
  await settle();
  release();
  await settle();
  assert.equal(ops(manager, "create")[0].system.value, "Use an accessible palette.");
  assert.equal(ops(manager, "submit").length, 0);
  assert.match(ui.all(), /allowance changed/);
  assert.equal(ui.find("Message").value, "Add the grid.");
  manager.drop("submit");
  ui.press("Send · Propose changes");
  await settle();
  const retry = ui.find("Retry exactly");
  retry.click();
  retry.click();
  await settle();
  const sends = ops(manager, "submit");
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[0], sends[1]);
  assert.equal(sends[0].scope.tag, "Propose");
  ui.find("Message").edit("Later");
  ui.press("New agent");
  assert.equal(ui.find("Message").value, "");
  ui.press("Planner");
  assert.equal(ui.find("Message").value, "Later");
  assert.equal(ui.find("No project").active, true);
  assert.match(ui.all(), /Current run · Propose changes/);
  ui.press("Send");
  await settle();
  assert.equal(ops(manager, "submit").at(-1).scope.tag, "Chat");
});

test("Enter confirms only the reviewed fork and never creates from the agent name field", async t => {
  const {ui, manager} = await openView(t);
  ui.find("Name").edit("Reader");
  ui.press("Name");
  assert.deepEqual(ops(manager, "create"), []);
  ui.press("Create agent");
  await settle();
  ui.find("Message").edit("Keep this draft");
  ui.press("Fork");
  const old = ui.find("Name (optional)");
  assert.equal(ui.focus(), old.name);
  ui.press("Cancel");
  ui.press("Fork");
  old.click();
  assert.deepEqual(ops(manager, "fork"), []);
  ui.find("Name (optional)").edit("Other reader");
  ui.press("Name (optional)");
  await settle();
  assert.deepEqual(ops(manager, "fork").map(({from, name}) => [from,name]), [["reader","other-reader"]]);
  assert.equal(ui.find("Message").value, "");
  ui.press("Reader");
  assert.equal(ui.find("Message").value, "Keep this draft");
  assert.deepEqual(ops(manager, "submit"), []);
});

test("Changed permissions and late UI actions cannot approve a replacement grant", async t => {
  const {ui, manager} = await openView(t);
  manager.apps = [perm("paint_small", "paint", "app_mosaic_small", "Paint")];
  ui.find("Name").edit("Ben");
  ui.press("Create agent");
  await settle();
  ui.press("No app access");
  await settle();
  ui.press("Allow Mosaic Paint small");
  const allow = ui.find("Allow");
  manager.apps[0].description = "Different offer";
  window.dispatchEvent(new window.Event("focus"));
  await settle();
  allow.click();
  assert.equal(ui.find("Allow"), undefined);
  assert.deepEqual(ops(manager, "consent"), []);
  ui.press("Allow Mosaic Paint small");
  ui.press("Allow");
  await settle();
  assert.equal(ops(manager, "consent")[0].choice.allow, true);
  ui.press("Revoke Mosaic Paint small");
  await settle();
  assert.equal(ops(manager, "consent")[1].choice.allow, false);
  ui.press("Close");
  ui.press("Remove");
  ui.press("Cancel");
  assert.equal(ops(manager, "remove").length, 0);
});
