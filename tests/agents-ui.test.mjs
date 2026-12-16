// Agents view logic against local doubles of the manager and Accounts wires.
import {after, test} from "node:test";
import assert from "node:assert/strict";
import {Agents} from "../agents/web/client.js";
import {
  allowance, baseOf, blocked, compose, decompose, explain, labels, parseContext, phase, slug, suggest, validModel, validName,
} from "../agents/web/model.js";
import {Accounts, Manager} from "./agents-ui-double.mjs";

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

test("Dev context accepts only a saved revision with relative UTF-8 ranges", () => {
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

test("An uncertain fork keeps its cut, but a full inbox rejects a new agent definitively", async () => {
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
  await assert.rejects(agents.create({model: "acme/large-1"}), error => /inbox is full/.test(explain(error)));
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

// Lash aef32201 harness/settle.hirsel stops a run whose model call may have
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
