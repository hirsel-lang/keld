import {test} from "node:test";
import assert from "node:assert/strict";
import {Window} from "happy-dom";
import {Accounts, validModel, requests, settle} from "../accounts/web/accounts.js";

const TOKEN = "eyJhbGciOiJFZERTQSJ9.e30.secret-signature";
const status = (state, generation, model = "deepseek/deepseek-v4.1-flash-1214", limit = 0, used = 0) =>
  ({state: {tag: state}, offer: {generation: BigInt(generation), model}, limit: BigInt(limit), used: BigInt(used)});
const ok = value => ({tag: "Ok", value});
const tick = () => new Promise(resolve => setImmediate(resolve));

// Wire.call strips the reply envelope; the entries return Result[Status, Failure].
// A Place that answers status/configure like accounts/place/limits.hirsel step().
function place(initial) {
  const calls = [];
  const pending = [];
  let row = initial;
  return {
    calls, pending,
    set(next) { row = next; },
    hold: false,
    wire: {
      state: () => "open",
      listen: () => () => {},
      close: async () => { calls.push(["close"]); },
      async call(name, arg) {
        calls.push([name, arg]);
        if (this.owner.hold) return new Promise(resolve => pending.push(() => resolve(ok(row))));
        if (name === "configure") {
          if (arg.expected !== row.offer.generation) return {tag: "Error", value: {tag: "Conflict"}};
          const g = row.offer.generation + 1n;
          const a = arg.action;
          if (a.tag === "Allow") row = status("Enabled", g, a.values[0], a.values[1], 0);
          else if (a.tag === "Pause") row = {...row, state: {tag: "Paused"}, offer: {...row.offer, generation: g}};
          else if (a.tag === "Disconnect") row = status("Disconnected", g, row.offer.model);
        }
        return ok(row);
      },
    },
  };
}

async function setup(t, sub, providerReady, initial, personal = false) {
  const win = new Window({url: "https://accounts.example.test/"});
  t.after(() => win.happyDOM.close());
  const doc = win.document;
  if (personal) doc.documentElement.dataset.personal = "true";
  const root = doc.createElement("main");
  doc.body.append(root);
  const p = place(initial);
  p.wire.owner = p;
  let stored = 0;
  for (const s of [win.localStorage, win.sessionStorage]) s.setItem = () => { stored++; };
  const app = new Accounts(root, {accounts: {url: "wss://a.example.test", token: TOKEN, sub}, providerReady,
    home: "javascript:alert(1)", agentsView: "https://agents.example.test/"}, async () => p.wire, {poll: 0});
  await app.open();
  const $ = sel => root.querySelector(sel);
  const button = name => [...root.querySelectorAll("button")].find(b => b.textContent === name && !b.closest("[hidden]"));
  const has = name => button(name) !== undefined;
  return {app, root, p, $, button, has, doc, stored: () => stored};
}

test("model IDs follow the Place rule and request caps stay within 1 to 1000", () => {
  for (const m of ["deepseek/deepseek-v4.1-flash-1214", "a/b", "x_y/z.9-q"]) assert.ok(validModel(m), m);
  for (const m of ["ab", "/a", "a/", "a/b/c", "a b/c", "a/b?", "é/x", "a/" + "b".repeat(159)]) assert.ok(!validModel(m), m);
  assert.deepEqual(["1", " 1000 ", "0", "1001", "1.5", "-3", "1e3", ""].map(requests), [1, 1000, null, null, null, null, null, null]);
  assert.throws(() => settle(ok(status("Enabled", 1, "a/b", 5, 6))));
  assert.throws(() => settle({tag: "Error", value: {tag: "Conflict"}}), e => e.code === "stale");
});

test("an owner confirms the exact cap and model, guarded by the generation they reviewed", async t => {
  const {root, p, $, button, stored} = await setup(t, "owner", true, status("Disconnected", 4));
  assert.equal($(".badge").textContent, "Off");
  $("#acct-model").value = "openai/gpt-oss-120b";
  $("#acct-calls").value = "250";
  $("form.allow").dispatchEvent(new root.ownerDocument.defaultView.Event("submit", {cancelable: true}));
  assert.equal(p.calls.filter(c => c[0] === "configure").length, 0, "review must not configure");
  assert.match($(".review").textContent, /250 requests to openai\/gpt-oss-120b via OpenRouter/);
  button("Confirm and enable").click();
  await tick();
  const [, change] = p.calls.find(c => c[0] === "configure");
  assert.deepEqual(change, {expected: 4n, action: {tag: "Allow", values: ["openai/gpt-oss-120b", 250n]}});
  assert.equal($(".badge").textContent, "Active");
  assert.match($(".facts").textContent, /0 of 250/);
  assert.ok(!root.innerHTML.includes(TOKEN) && !root.innerHTML.includes("javascript:"));
  assert.equal(stored(), 0);
  assert.equal($('a[href="https://agents.example.test/"]').textContent.trim(), "Open Agents↗");
});

test("a status change during review cancels the confirmation instead of applying it", async t => {
  const {app, p, $, has, root} = await setup(t, "owner", true, status("Enabled", 7, "a/b", 10, 3));
  $("#acct-model").value = "a/c";
  $("#acct-calls").value = "9";
  $("form.allow").dispatchEvent(new root.ownerDocument.defaultView.Event("submit", {cancelable: true}));
  assert.ok(has("Confirm and enable"));
  p.set(status("Enabled", 8, "a/b", 10, 4));
  await app.read();
  assert.ok(!has("Confirm and enable"));
  assert.match($(".notice").textContent, /changed while you were reviewing/);
  assert.equal(p.calls.filter(c => c[0] === "configure").length, 0);
});

test("a concurrent edit is refused, nothing is applied and the current status is shown", async t => {
  const {app, p, $, button, has} = await setup(t, "owner", true, status("Enabled", 2, "a/b", 10, 1));
  p.set(status("Paused", 3, "a/b", 10, 1)); // someone else paused; this page still shows generation 2
  button("Pause").click();
  await tick(); await tick();
  assert.equal(p.calls.find(c => c[0] === "configure")[1].expected, 2n);
  assert.match($(".notice").textContent, /nothing was applied/);
  assert.equal($(".badge").textContent, "Paused");
  assert.ok(has("Resume"));
  app.close();
});

test("an older read never paints over a newer reply", async t => {
  const {app, p, $} = await setup(t, "viewer", true, status("Enabled", 5, "a/b", 10, 2));
  p.hold = true;
  const first = app.read();
  p.set(status("Enabled", 6, "a/b", 10, 7));
  const second = app.read();
  p.pending[1](); await second;
  p.set(status("Enabled", 5, "a/b", 10, 2));
  p.pending[0](); await first;
  assert.match($(".facts").textContent, /7 of 10/);
});

test("A working OS sign-in grants neither ChatGPT access nor a model allowance", async t => {
  for (const personal of [true, false]) {
    const {app, $, root, p} = await setup(t, "viewer", false, status("Disconnected", 0), personal);
    assert.equal($("#acct-access").textContent, "Signed in through " + (personal ? "your private network" : "a connection file"));
    assert.ok($(".allowance").hidden);
    assert.match(root.textContent, /Agent sending is off/);
    assert.equal($(".badge").textContent, "Off");
    const plan = $("section[aria-labelledby=acct-gpt]");
    assert.equal(plan.querySelector(".badge").textContent, "Local sign-in");
    assert.equal(plan.querySelector("a").href, "https://developers.openai.com/siwc/token-sharing-open-source/sign-in");
    assert.equal(plan.querySelector("button"), null);
    assert.doesNotMatch(root.textContent, /Continue with ChatGPT/);
    app.link = "closed";
    app.paint();
    assert.equal($("#acct-access").textContent, "Sign-in unavailable");
    assert.ok(p.calls.every(([op]) => op === "status"));
  }
});

test("the private view refreshes plan consent independently and clears stale status", async t => {
  const {app, $, doc, root} = await setup(t, "viewer", false, status("Disconnected", 0), true);
  const plan = $("section[aria-labelledby=acct-gpt]");
  const badge = () => plan.querySelector(".badge").textContent;
  doc.documentElement.dataset.openai = "true";
  const pending = [];
  doc.defaultView.fetch = (url, opts) => {
    assert.equal(url, "./openai.json");
    assert.equal(opts.headers["X-Hirsel-App"], "accounts");
    assert.equal(opts.mode, "same-origin");
    return new Promise(resolve => pending.push(connection => resolve({ok: true,
      json: async () => ({connection, email: "private@example.test"})})));
  };
  await app.read();
  await app.read(true);
  pending[1]("connected"); await tick();
  assert.equal(badge(), "Connected");
  assert.equal(plan.querySelector("a").href, "https://chatgpt.com/settings/usage");
  assert.doesNotMatch(root.textContent, /private@example/);
  pending[0]("disconnected"); await tick();
  assert.equal(badge(), "Connected");
  for (const [state, expected] of [["identity", "Signed in"], ["disconnected", "Signed out"], ["invalid", "Unknown"]]) {
    await app.read();
    pending.at(-1)(state); await tick();
    assert.equal(badge(), expected);
    assert.equal($(".badge").textContent, "Off");
  }
});

test("the owner sees the local ChatGPT command without a credential form or a provider call", async t => {
  const {p, $} = await setup(t, "owner", false, status("Disconnected", 0));
  const plan = $("section[aria-labelledby=acct-gpt]");
  assert.equal(plan.querySelector("code").textContent, "./run openai login");
  assert.match(plan.textContent, /openai login --remote/);
  assert.match(plan.textContent, /Agents cannot use your ChatGPT plan/);
  assert.equal(plan.querySelector("form, input, button"), null);
  assert.deepEqual(p.calls, [["status", undefined]]);
});

test("a viewer sees real usage with no controls, and an owner without a provider can only stop spending", async t => {
  const viewer = await setup(t, "viewer", true, status("Paused", 9, "a/b", 100, 40));
  assert.equal(viewer.root.querySelectorAll("input, button:not(.square)").length, 0);
  assert.match(viewer.$(".locked").textContent, /View only/);
  assert.match(viewer.$(".facts").textContent, /40 of 100.*60/s);
  const owner = await setup(t, "owner", false, status("Paused", 9, "a/b", 100, 40));
  assert.equal(owner.$(".allowance").hidden, false);
  assert.ok(owner.$("form.allow") === null);
  assert.ok(!owner.has("Resume"));
  owner.button("Disconnect…").click();
  owner.button("Disconnect").click();
  await tick();
  assert.deepEqual(owner.p.calls.find(c => c[0] === "configure")[1], {expected: 9n, action: {tag: "Disconnect"}});
  assert.equal(owner.$(".badge").textContent, "Off");
  assert.ok(owner.$(".allowance").hidden);
  assert.equal(owner.root.querySelectorAll('input[type="password"]').length, 0);
});
