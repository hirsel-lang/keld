import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {setImmediate as settle} from "node:timers/promises";
import {probe} from "./probe.mjs";
import {mount} from "../web/pages/home.js";
import {Keld} from "../web/pages/lib/keld.js";

const bytes = text => new TextEncoder().encode(text);

test("a limited key opens only the entries it lists, in the app it lists them for", () => {
  const rights = {tag: "Only", value: [
    {app: bytes("mosaic"), entries: ["mosaic/board", "mosaic/sketch"]}, {app: bytes("codebase"), entries: ["main/paint"]},
  ]};
  const keld = new Keld({}, {name: "jo", rights});
  assert.equal(keld.opens("mosaic", "mosaic/sketch"), true);
  assert.equal(keld.opens("mosaic", "mosaic/paint"), false);
  assert.equal(keld.opens("mosaic", "other/sketch"), false);
  assert.equal(keld.opens("mosaic", "sketch"), false);
  assert.equal(keld.opens("mosaic", "access/synchronize"), false);
  assert.equal(keld.opens("mosaic", "mosaic/etch"), false);
  assert.equal(keld.opens("guestbook", "mosaic/board"), false);
});

test("the Hub gets a new key's hash and never the key", async () => {
  const sent = [];
  const keld = new Keld({call: async (...args) => { sent.push(args); }}, {name: "ada", rights: {tag: "Everything"}});
  assert.equal(keld.opens("mosaic", "access/synchronize"), false);
  const key = await keld.give("jo", {tag: "Everything"});
  assert.deepEqual(sent, [["give", {name: "jo", hash: new Uint8Array(createHash("sha256").update(key).digest()), rights: {tag: "Everything"}}]]);
  assert.match(key, /^[a-zA-Z0-9_-]{32}$/);
});

test("the app gets its own credential on a direct Wire connection", async () => {
  const credential = bytes("one-place-only");
  const describe = bytes("book");
  const hub = {call: async (method, app) => {
    assert.equal(method, "open_app");
    assert.deepEqual(app, bytes("guestbook"));
    return {origin: "https://book.apps.test", describe, credential};
  }};
  const keld = new Keld(hub, {name: "jo", rights: {tag: "Everything"}}, (...args) => args);
  assert.deepEqual(await keld.open("guestbook"), ["wss://book.apps.test/hirsel", describe, credential]);
});

test("reviewing permissions never publishes or opens an app, including on failure", async () => {
  const calls = [];
  const hub = {async call(name, app) {
    if (name === "catalog") return {apps: [{key: bytes("mosaic")}]};
    if (name === "keys") return [];
    calls.push([name, app]);
    throw new Error("review not found");
  }};
  const keld = new Keld(hub, {name: "owner", rights: {tag: "Everything"}});
  const ui = probe("Home");
  const home = await mount(null, keld, {ui});
  ui.press("New key…");
  ui.press("Only some entries");
  ui.press("Mosaic");
  await settle();
  assert.deepEqual(calls, [["app_schema", bytes("mosaic")]]);
  assert.match(ui.all(), /Mosaic entries could not be read/);
  assert.ok(ui.find("Make key").disabled);
  home.unmount();
});

test("Home cannot replace the key in use and distinguishes entries with a shared name", async t => {
  globalThis.location = new URL("https://hub.example.com/");
  t.after(() => { delete globalThis.location; });
  const ui = probe("Home");
  const calls = [];
  const keld = {
    name: "owner", owner: true,
    apps: async () => [{name: "mosaic"}],
    entries: async () => ["mosaic/board", "admin/board"],
    hub: {call: async () => [
      {name: "owner", rights: {tag: "Everything"}},
      {name: "guest", rights: {tag: "Only", value: [{app: bytes("mosaic"), entries: ["admin/board"]}]}},
    ]},
    give: async (...args) => { calls.push(args); return "example"; },
  };
  const home = await mount(null, keld, {ui});
  assert.match(ui.all(), /Mosaic: admin\/board/);
  ui.press("New key…");
  ui.press("Everything");
  ui.find("Key name").edit(" owner ");
  assert.match(ui.all(), /Choose another name/);
  assert.ok(ui.find("Make key").disabled);
  ui.find("Make key").click();
  assert.deepEqual(calls, []);
  ui.find("Key name").edit("guest");
  assert.match(ui.all(), /guest already has a key/);
  ui.press("Only some entries");
  ui.press("Mosaic");
  await settle();
  ui.press("Add admin/board");
  assert.ok(ui.find("Add board"));
  ui.press("Make key");
  await settle();
  assert.deepEqual(calls, [["guest", {tag: "Only", value: [{app: bytes("mosaic"), entries: ["admin/board"]}]}]]);
  home.unmount();
});
