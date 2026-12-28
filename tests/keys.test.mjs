import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {Keld} from "../web/pages/lib/keld.js";

const bytes = text => new TextEncoder().encode(text);

test("a limited key opens only the entries it lists, in the app it lists them for", () => {
  const rights = {tag: "Only", value: [
    {app: bytes("mosaic"), entries: ["mosaic/board", "mosaic/sketch"]}, {app: bytes("codebase"), entries: ["main/paint"]},
  ]};
  const keld = new Keld("secret", {}, {name: "jo", rights});
  assert.equal(keld.opens("mosaic", "sketch"), true);
  assert.equal(keld.opens("mosaic", "paint"), false);
  assert.equal(keld.opens("mosaic", "etch"), false);
  assert.equal(keld.opens("guestbook", "board"), false);
});

test("the Hub gets a new key's hash and never the key", async () => {
  const sent = [];
  const keld = new Keld("mine", {call: async (...args) => { sent.push(args); }}, {name: "ada", rights: {tag: "Everything"}});
  const key = await keld.give("jo", {tag: "Everything"});
  assert.deepEqual(sent, [["give", {name: "jo", hash: new Uint8Array(createHash("sha256").update(key).digest()), rights: {tag: "Everything"}}]]);
  assert.ok(key.length >= 30);
});
