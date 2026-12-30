import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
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
