import {test} from "node:test";
import assert from "node:assert/strict";
import {probe} from "../essentials-ui/probe.mjs";
import {mount} from "../surface/web/app.js";
import {makeClient} from "../dev/web/test/fixture.js";
import {parseContext} from "../conversation/web/model.js";
import {reviewLink} from "../web/lib/review.js";

let ui;
const settle = () => new Promise(resolve => setImmediate(resolve));
const button = name => ui.find(name);
const select = async (label, value) => {
  ui.press(label);
  ui.press(value || "Original version");
  await settle();
};
const open = async path => {
  const part = ui.role("Disclosure").find(p => p.name.endsWith(" " + path));
  ui.press(part.name);
  await settle();
  return ui.groups().find(g => g.kind.tag === "Diff" && g.label === path).parts.map(p => p.text);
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
  const review = new URL(reviewLink("https://surface.example.test", item)).hash;
  ui = probe("surface");
  const app = mount(null, client, {ui, review, conversationView: "https://talk.example.test/"});
  t.after(() => app.unmount());
  await settle();
  return {cb, app, client, item, lands: () => cb.calls.filter(([method]) => method === "land").map(([, request]) => request)};
}

test("Surface opens a saved proposal, shows only inert verified document text and links a saved context", async t => {
  const {cb, item, lands} = await boot(t);
  assert.match(ui.all(), /Proposal #0 by agent:a/);
  assert.match(ui.all(), /1 added · 1 modified · 1 removed/);
  assert.equal(cb.calls.some(([k]) => k === "file"), false);
  const doc = await open("brief.md");
  assert.deepEqual(doc.map(s => s.split("\n").slice(3).join("\n")), ["Original", '<img src="x" onerror="alert(1)">']);
  assert.equal(ui.role("Link").length, 1);
  assert.match((await open("logo")).join(" ").replaceAll("\n", " "), /Absent.*Binary content/);
  assert.match((await open("old")).join(" ").replaceAll("\n", " "), /gone.*Absent/);
  const link = ui.find("Discuss ↗");
  assert.deepEqual(parseContext(new URL(link.href).hash), {change: item.change, tip: item.tip, selections: []});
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
  assert.equal(file[0].split("\n").at(-1), "Short");
  await select("Compare with", "");
  assert.ok(button("Land proposal…"));
  await select("Compare with", "shorter");
  cb.foreignWrite("shorter", [{path: "brief.md", bytes: "Later"}]);
  await settle();
  assert.match(ui.all(), /revision changed/);
  assert.equal(ui.find("Modified brief.md"), undefined);
});

test("only owner confirmation lands exactly the reviewed pending proposal once", async t => {
  const {cb, lands, item} = await boot(t);
  const expected = cb.targets.get("main").head;
  button("Land proposal…").click();
  assert.equal(ui.focus(), "Cancel");
  assert.deepEqual(lands(), []);
  const confirm = button("Confirm landing");
  confirm.click();
  confirm.click();
  await settle();
  assert.equal(lands().length, 1);
  assert.deepEqual(lands()[0], {expected, target: "main", proposal: 0, requestId: lands()[0].requestId});
  assert.equal(cb.targets.get("main").head.rev, item.tip.rev);
  assert.match(ui.role("Status")[0].text, /Landed on main/);
  assert.equal(button("Land proposal…"), undefined);
});

test("forged reader operations cannot authorize a landing", async t => {
  const {lands} = await boot(t, null, {principal: "reader:dev", operations: ["codebase.read", "codebase.land"]});
  assert.ok(ui.find("Modified brief.md"));
  assert.equal(button("Land proposal…"), undefined);
  assert.deepEqual(lands(), []);
});

test("outdated proposal and mismatched base links do not select even a same-named replacement", async t => {
  for (const edit of [({item}) => item.tip.generation = "5", ({item}) => item.proposal = 1,
    ({cb}) => cb.proposals.get(0).base = {rev: cb.targets.get("main").head.rev, generation: 9}]) {
    const {app, cb} = await boot(t, edit);
    assert.match(ui.all(), /out of date/);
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
  assert.match(ui.all(), /Could not verify/);
  assert.equal(button("Land proposal…"), undefined);
  let release;
  cb.faults.revision = [() => new Promise(resolve => { release = resolve; })];
  button("Try again").click();
  await settle();
  app.unmount();
  release();
  await settle();
  assert.equal(ui.all(), "");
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
    assert.match(ui.all(), fault === "apply-then-lose" ? /Landed on main/ : /unconfirmed/);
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
  assert.match(ui.all(), /Landed on main/);
  assert.equal(button("Land proposal…"), undefined);
  assert.equal(count, 1);
});

test("a refused subscription drops the selected review and a retry is read-only", async t => {
  const {lands} = await boot(t, ({cb}) => { cb.faults.proposals = [{code: "forbidden"}]; });
  assert.match(ui.all(), /Could not read the project/);
  assert.equal(button("Land proposal…"), undefined);
  button("Try again").click();
  await settle();
  assert.deepEqual(ui.role("Alert"), []);
  assert.match(ui.all(), /Proposal #0/);
  assert.deepEqual(lands(), []);
});
