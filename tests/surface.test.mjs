import {test, before, after} from "node:test";
import assert from "node:assert/strict";
import {Window} from "happy-dom";
import {mount} from "../surface/web/app.js";
import {makeClient} from "../dev/web/test/fixture.js";
import {parseContext} from "../conversation/web/model.js";
import {reviewLink} from "../web/lib/review.js";

let window;
before(() => {
  window = new Window({url: "https://surface.example.test/"});
  globalThis.document = window.document;
  globalThis.Node = window.Node;
});
after(() => window.happyDOM.close());

const settle = () => new Promise(resolve => setImmediate(resolve));
const button = name => [...document.querySelectorAll("button")].find(b => b.textContent === name);
const select = async (label, value) => {
  const input = document.querySelector('select[aria-label="' + label + '"]');
  input.value = value;
  input.dispatchEvent(new window.Event("change"));
  await settle();
};
const open = async path => {
  const file = [...document.querySelectorAll("details.file")].find(f => f.querySelector("bdi").textContent === path);
  file.open = true;
  file.dispatchEvent(new window.Event("toggle"));
  await settle();
  return file;
};

async function boot(t, setup, options = {}) {
  const {client, cb} = makeClient({files: {"brief.md": "Original", old: "gone"}, ...options});
  cb.openChange("simple");
  const tip = cb.foreignWrite("simple", [
    {path: "brief.md", bytes: '<img src="x" onerror="alert(1)">'},
    {path: "old", delete: true},
    {path: "logo", bytes: new Uint8Array([0, 1])},
  ]);
  const c = cb.changes.get("simple");
  Object.assign(c, {state: "proposed", proposal: 0});
  cb.proposals.set(0, {id: 0, change: c.name, target: "main", tip, base: c.base, proposer: "agent:a", state: "pending"});
  const item = {change: c.name, tip: {rev: tip.rev, generation: String(tip.generation)}, proposal: 0};
  setup?.({cb, item, client});
  const review = new URL(reviewLink(window.location.origin, item)).hash;
  const app = mount(document.body, client, {review, conversationView: "https://talk.example.test/"});
  t.after(() => app.unmount());
  await settle();
  return {cb, app, client, item, lands: () => cb.calls.filter(([method]) => method === "land").map(([, request]) => request)};
}

test("Surface opens a saved proposal, shows only inert verified document text and links a saved context", async t => {
  const {cb, item, lands} = await boot(t);
  assert.match(document.body.textContent, /Proposal #0 by agent:a/);
  assert.match(document.body.textContent, /1 added · 1 modified · 1 removed/);
  assert.equal(cb.calls.some(([k]) => k === "file"), false);
  const doc = await open("brief.md");
  assert.deepEqual([...doc.querySelectorAll("pre")].map(node => node.textContent), ["Original", '<img src="x" onerror="alert(1)">']);
  assert.equal(document.querySelector("img"), null);
  assert.match((await open("logo")).textContent, /Absent.*Binary content/);
  assert.match((await open("old")).textContent, /gone.*Absent/);
  const link = document.querySelector("a");
  assert.deepEqual(parseContext(new URL(link.href).hash), {change: item.change, tip: item.tip, selections: []});
  assert.equal(link.rel, "noopener noreferrer");
  assert.deepEqual(lands(), []);
});

test("alternative comparison pins both revisions and withholds landing until the original is selected", async t => {
  const {cb} = await boot(t, ({cb}) => {
    cb.openChange("shorter");
    cb.foreignWrite("shorter", [{path: "brief.md", bytes: "Short"}]);
  });
  await select("Compare with", "shorter");
  assert.equal(button("Land proposal…"), undefined);
  const file = await open("brief.md");
  assert.equal(file.querySelector("pre").textContent, "Short");
  await select("Compare with", "");
  assert.ok(button("Land proposal…"));
  await select("Compare with", "shorter");
  cb.foreignWrite("shorter", [{path: "brief.md", bytes: "Later"}]);
  await settle();
  assert.match(document.body.textContent, /revision changed/);
  assert.equal(document.querySelector("details"), null);
});

test("only owner confirmation lands exactly the reviewed pending proposal once", async t => {
  const {cb, lands, item} = await boot(t);
  const expected = cb.targets.get("main").head;
  button("Land proposal…").click();
  assert.equal(document.activeElement, button("Cancel"));
  assert.deepEqual(lands(), []);
  const confirm = button("Confirm landing");
  confirm.click();
  confirm.click();
  await settle();
  assert.equal(lands().length, 1);
  assert.deepEqual(lands()[0], {expected, target: "main", proposal: 0, requestId: lands()[0].requestId});
  assert.equal(cb.targets.get("main").head.rev, item.tip.rev);
  assert.match(document.querySelector("[role=status]").textContent, /Landed on main/);
  assert.equal(button("Land proposal…"), undefined);
});

test("forged reader operations cannot authorize a landing", async t => {
  const {lands} = await boot(t, null, {principal: "reader:dev", operations: ["codebase.read", "codebase.land"]});
  assert.ok(document.querySelector("details"));
  assert.equal(button("Land proposal…"), undefined);
  assert.deepEqual(lands(), []);
});

test("outdated proposal and mismatched base links do not select even a same-named replacement", async t => {
  for (const edit of [({item}) => item.tip.generation = "5", ({item}) => item.proposal = 1,
    ({cb}) => cb.proposals.get(0).base = {rev: cb.targets.get("main").head.rev, generation: 9}]) {
    const {app, cb} = await boot(t, edit);
    assert.match(document.body.textContent, /out of date/);
    assert.ok(!cb.calls.some(([method]) => ["revision", "land"].includes(method)));
    app.unmount();
  }
});

test("a moved target, changed proposer, replaced change or closed connection invalidates open confirmations", async t => {
  for (const event of [cb => cb.advanceTarget("main", [{path: "new", bytes: "Other"}]),
    cb => { cb.proposals.get(0).proposer = "other"; cb.emit({type: "proposal"}); },
    cb => cb.foreignWrite("simple", [{path: "new", bytes: "Other"}]),
    cb => cb.emit({type: "connection", state: "closed"})]) {
    const {cb, lands, app} = await boot(t);
    button("Land proposal…").click();
    const confirm = button("Confirm landing");
    event(cb);
    confirm.click();
    await settle();
    assert.equal(button("Confirm landing"), undefined);
    confirm.click();
    assert.deepEqual(lands(), []);
    app.unmount();
  }
});

test("read failures and late replies never open a landing", async t => {
  const {cb, app} = await boot(t, ({cb}) => { cb.faults.revision = [{code: "unavailable"}]; });
  assert.match(document.body.textContent, /Could not verify/);
  assert.equal(button("Land proposal…"), undefined);
  let release;
  cb.faults.revision = [() => new Promise(resolve => { release = resolve; })];
  button("Try again").click();
  await settle();
  app.unmount();
  release();
  await settle();
  assert.equal(document.body.textContent, "");
});

test("lost landing reply reconciles from Codebase with no automatic resubmission", async t => {
  for (const fault of ["apply-then-lose", {code: "unknown_outcome"}]) {
    const {cb, app, lands} = await boot(t);
    cb.faults.land = [fault];
    button("Land proposal…").click();
    button("Confirm landing").click();
    await settle();
    button("Refresh").click();
    await settle();
    assert.match(document.body.textContent, fault === "apply-then-lose" ? /Landed on main/ : /unconfirmed/);
    assert.equal(button("Land proposal…"), undefined);
    assert.equal(lands().length, 1);
    app.unmount();
  }
});

test("a confirmed reply with lagging subscriptions cannot offer the same landing twice", async t => {
  const {client, cb} = await boot(t);
  let count = 0;
  client.land = async ({proposal, expected}) => {
    count++;
    return {rev: cb.proposals.get(proposal).tip.rev, generation: expected.generation + 1};
  };
  button("Land proposal…").click();
  button("Confirm landing").click();
  await settle();
  assert.match(document.body.textContent, /Landed on main/);
  assert.equal(button("Land proposal…"), undefined);
  assert.equal(count, 1);
});

test("a refused subscription drops the selected review and a retry is read-only", async t => {
  const {lands} = await boot(t, ({cb}) => { cb.faults.proposals = [{code: "forbidden"}]; });
  assert.match(document.body.textContent, /Could not read the project/);
  assert.equal(button("Land proposal…"), undefined);
  button("Try again").click();
  await settle();
  assert.equal(document.querySelector("[role=alert]").textContent, "");
  assert.match(document.body.textContent, /Proposal #0/);
  assert.deepEqual(lands(), []);
});
