import {test} from "node:test";
import assert from "node:assert/strict";
import {probe} from "../essentials-ui/probe.mjs";
import {mount} from "../inbox/web/app.js";
import {parseReview} from "../web/lib/review.js";
import {makeClient} from "../dev/web/test/fixture.js";

let ui;
const settle = () => new Promise(resolve => setImmediate(resolve));
const action = () => ui.find("Review better-menu in Surface");

async function open(t, prepare) {
  const {client, cb} = makeClient({principal: "reader:dev", operations: ["codebase.read"]});
  cb.openChange("better-menu");
  const change = cb.changes.get("better-menu");
  change.proposal = 0;
  change.state = "proposed";
  const p = {id: 0, change: change.name, target: change.target, base: change.base, tip: change.tip,
    proposer: "<button>agent</button>", state: "pending"};
  cb.proposals.set(p.id, p);
  prepare?.(cb);
  ui = probe("inbox");
  const app = mount(null, client, {ui, surfaceView: "https://surface.keld.test/"});
  t.after(() => app.unmount());
  await settle();
  return {cb, change, p, app};
}

test("a current proposal opens the exact Surface revision without a credential or a write", async t => {
  const {cb, change, p} = await open(t);
  const url = new URL(action().href);
  assert.equal(url.origin, "https://surface.keld.test");
  assert.equal(url.search, "");
  assert.equal(action().kind.tag, "Link");
  assert.deepEqual(parseReview(url.hash), {change: change.name, tip: change.tip, proposal: 0});
  assert.deepEqual(ui.role("Button"), []);
  const key = action().key;
  cb.advanceTarget("main", []);
  await settle();
  assert.match(ui.all(), /Target moved/);
  assert.equal(action().key, key);
  p.state = "superseded";
  cb.emit({type: "proposal"});
  await settle();
  assert.equal(action(), undefined);
  assert.match(ui.all(), /caught up/);
  assert.ok(cb.calls.every(([name]) => ["changes", "proposals", "targets", "session"].includes(name)));
});

test("inconsistent subscriptions and late reads never leave a stale launch action", async t => {
  const {cb, change, p, app} = await open(t);
  change.tip = {...p.tip, generation: p.tip.generation + 1};
  cb.emit({type: "change"});
  await settle();
  assert.equal(action(), undefined);
  assert.match(ui.all(), /Awaiting current/);
  let release;
  cb.faults.proposals = [() => new Promise(resolve => { release = resolve; })];
  p.tip = change.tip;
  cb.emit({type: "proposal"});
  await settle();
  cb.emit({type: "connection", state: "closed"});
  release();
  await settle();
  assert.equal(action(), undefined);
  assert.match(ui.all(), /Connection lost/);
  cb.emit({type: "connection", state: "open"});
  await settle();
  assert.ok(action());
  app.unmount();
  cb.emit({type: "proposal"});
  await settle();
  assert.equal(ui.all(), "");
});

test("a failed read cannot be mistaken for an empty queue", async t => {
  await open(t, cb => { cb.faults.targets = [{code: "unavailable"}]; });
  assert.match(ui.all(), /Could not read/);
  assert.equal(action(), undefined);
  ui.press("Try again");
  await settle();
  assert.ok(action());
});
