import {test} from "node:test";
import assert from "node:assert/strict";
import {Window} from "happy-dom";
import {Accounts, validModel, requests, decodeStatus} from "../accounts/web/accounts.js";
import {result, problem} from "../dev/bindings/wire.js";

const TOKEN = "eyJhbGciOiJFZERTQSJ9.e30.secret-signature";
const status = (state, generation, model = "deepseek/deepseek-v4.1-flash-1214", limit = 0, used = 0) =>
  ({state: {tag: state}, offer: {generation: BigInt(generation), model}, limit: BigInt(limit), used: BigInt(used)});
const reply = (tag, value) => result({tag: "Returned", value: {tag, value}});
const tick = () => new Promise(resolve => setImmediate(resolve));

// Wire.call returns the inner Ok value or throws a typed refusal.
// Review validates the generation without changing the saved row.
function place(initial) {
  const calls = [];
  const pending = [];
  let row = initial;
  return {
    calls, pending,
    set(next) { row = next; },
    hold: false,
    // "apply" or "drop": the configure reply is lost after the ledger did or did not change.
    lose: null,
    wire: {
      link: "open",
      state() { return this.link; },
      listen(fn) { this.owner.emit = state => { this.link = state; fn(state); }; return () => { this.owner.emit = null; }; },
      close: async () => { calls.push(["close"]); },
      async call(name, arg) {
        calls.push([name, arg]);
        if (this.owner.hold) return new Promise(resolve => pending.push(() => resolve(row)));
        if (name === "review" || name === "configure") {
          if (arg.expected !== row.offer.generation) return reply("Error", {tag: "Conflict"});
          if (name === "review") return reply("Ok", row);
          if (this.owner.lose === "drop") throw problem("unknown_outcome", "The Place did not confirm the operation.");
          const g = row.offer.generation + 1n;
          const a = arg.action;
          if (a.tag === "Allow") row = status("Enabled", g, a.value.model, a.value.calls, 0);
          else if (a.tag === "Pause") row = {...row, state: {tag: "Paused"}, offer: {...row.offer, generation: g}};
          else if (a.tag === "Resume") row = {...row, state: {tag: "Enabled"}, offer: {...row.offer, generation: g}};
          else if (a.tag === "Disconnect") row = status("Disconnected", g, row.offer.model);
          if (this.owner.lose === "apply") throw problem("unknown_outcome", "The Place did not confirm the operation.");
        }
        return reply("Ok", row);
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
  let connects = 0;
  const app = new Accounts(root, {accounts: {url: "wss://a.example.test", token: TOKEN, sub}, providerReady,
    home: "javascript:alert(1)", conversationView: "https://agents.example.test/"}, async () => { connects++; p.wire.link = "open"; return p.wire; }, {poll: 0});
  await app.open();
  const $ = sel => root.querySelector(sel);
  const button = name => [...root.querySelectorAll("button")].find(b => b.textContent === name && !b.closest("[hidden]"));
  const has = name => button(name) !== undefined;
  return {app, root, p, $, button, has, doc, stored: () => stored, connects: () => connects};
}

test("model IDs follow the Place rule and request caps stay within 1 to 1000", () => {
  for (const m of ["deepseek/deepseek-v4.1-flash-1214", "a/b", "x_y/z.9-q"]) assert.ok(validModel(m), m);
  for (const m of ["ab", "/a", "a/", "a/b/c", "a b/c", "a/b?", "é/x", "a/" + "b".repeat(159)]) assert.ok(!validModel(m), m);
  assert.deepEqual(["1", " 1000 ", "0", "1001", "1.5", "-3", "1e3", ""].map(requests), [1, 1000, null, null, null, null, null, null]);
  assert.throws(() => decodeStatus(status("Enabled", 1, "a/b", 5, 6)));
  assert.throws(() => reply("Error", {tag: "Conflict"}), e => e.code === "stale");
});

test("an owner confirms the exact cap and model, guarded by the generation they reviewed", async t => {
  const {root, p, $, button, stored} = await setup(t, "owner", true, status("Disconnected", 4));
  assert.equal($(".badge").textContent, "Off");
  $("#acct-model").value = "openai/gpt-oss-120b";
  $("#acct-calls").value = "250";
  $("form.allow").dispatchEvent(new root.ownerDocument.defaultView.Event("submit", {cancelable: true}));
  await tick();
  assert.equal(p.calls.filter(c => c[0] === "configure").length, 0, "review must not configure");
  assert.equal($(".badge").textContent, "Off");
  assert.match($(".review").textContent, /250 requests to openai\/gpt-oss-120b via OpenRouter/);
  button("Confirm and enable").click();
  await tick();
  const [, change] = p.calls.find(c => c[0] === "configure");
  assert.deepEqual(change, {expected: 4n, action: {tag: "Allow", value: {model: "openai/gpt-oss-120b", calls: 250n}}});
  assert.deepEqual(p.calls, [["status", undefined], ["review", change], ["configure", change]]);
  assert.equal($(".badge").textContent, "Active");
  assert.match($(".facts").textContent, /0 of 250/);
  assert.ok(!root.innerHTML.includes(TOKEN) && !root.innerHTML.includes("javascript:"));
  assert.equal(stored(), 0);
  assert.equal($('a[href="https://agents.example.test/"]').textContent.trim(), "Open Conversation↗");
});

test("a status change during review cancels the confirmation instead of applying it", async t => {
  const {app, p, $, has, root} = await setup(t, "owner", true, status("Enabled", 7, "a/b", 10, 3));
  $("#acct-model").value = "a/c";
  $("#acct-calls").value = "9";
  $("form.allow").dispatchEvent(new root.ownerDocument.defaultView.Event("submit", {cancelable: true}));
  await tick();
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
  assert.match($(".notice").textContent, /nothing was applied/i);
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

test("sign-in alone grants no model access and reads only Accounts status", async t => {
  for (const personal of [true, false]) {
    const {app, $, root, p} = await setup(t, "viewer", false, status("Disconnected", 0), personal);
    assert.equal($("#acct-access").textContent, "Signed in through " + (personal ? "your private network" : "a connection file"));
    assert.match(root.textContent, /Agent sending is off/);
    assert.equal($(".badge").textContent, "Unavailable");
    assert.equal(root.querySelector("form, input, button:not(.square)"), null);
    assert.doesNotMatch(root.textContent, /ChatGPT|OpenAI/);
    app.link = "closed";
    app.paint();
    assert.equal($("#acct-access").textContent, "Sign-in unavailable");
    assert.deepEqual(p.calls, [["status", undefined]]);
  }
});

test("saved usage stays visible to viewers and on read-only hosts", async t => {
  const viewer = await setup(t, "viewer", true, status("Paused", 9, "a/b", 100, 40));
  assert.equal(viewer.root.querySelectorAll("input, button:not(.square)").length, 0);
  assert.match(viewer.$(".locked").textContent, /View only/);
  assert.match(viewer.$(".facts").textContent, /40 of 100.*60/s);
  for (const state of ["Paused", "Enabled"]) {
    const owner = await setup(t, "owner", false, status(state, 9, "a/b", 100, 40));
    assert.equal(owner.$(".badge").textContent, "Unavailable");
    assert.match(owner.$(".locked").textContent, /Read only/);
    assert.match(owner.$(".facts").textContent, /40 of 100.*60/s);
    assert.doesNotMatch(owner.root.textContent, /Agents may make/);
    assert.equal(owner.$(".allowance input, .allowance button"), null);
    assert.deepEqual(owner.p.calls, [["status", undefined]]);
  }
});

test("a stale review cannot expose a confirmation or apply an allowance", async t => {
  const {app, p, $, has} = await setup(t, "owner", true, status("Enabled", 7, "a/b", 10, 3));
  $("#acct-calls").value = "12";
  p.set(status("Paused", 8, "a/b", 10, 4));
  await app.prepare();
  assert.equal(has("Confirm and enable"), false);
  assert.match($(".notice").textContent, /review again/);
  assert.equal($(".badge").textContent, "Paused");
  assert.deepEqual(p.calls.map(([op]) => op), ["status", "review", "status"]);
});

test("pause and resume retain usage until the owner confirms disconnect", async t => {
  const {p, $, button} = await setup(t, "owner", true, status("Enabled", 7, "a/b", 10, 3));
  button("Pause").click();
  await tick();
  assert.equal($(".badge").textContent, "Paused");
  button("Resume").click();
  await tick();
  assert.match($(".facts").textContent, /3 of 10/);
  button("Disconnect…").click();
  assert.equal(p.calls.length, 3);
  button("Disconnect").click();
  await tick();
  assert.deepEqual(p.calls.slice(1).map(([, edit]) => [edit.expected, edit.action.tag]),
    [[7n, "Pause"], [8n, "Resume"], [9n, "Disconnect"]]);
  assert.equal($(".badge").textContent, "Off");
});

async function reviewed(ctx, model, calls) {
  ctx.$("#acct-model").value = model;
  ctx.$("#acct-calls").value = String(calls);
  await ctx.app.prepare();
}

test("a lost configure reply is never retried and is settled only by the saved generation", async t => {
  // Reply lost, ledger unchanged: the page must not claim success or failure, and must not resend.
  const held = await setup(t, "owner", true, status("Enabled", 7, "a/b", 10, 3));
  await reviewed(held, "a/c", 9);
  held.p.lose = "drop";
  held.button("Confirm and enable").click();
  await tick(); await tick();
  assert.equal(held.p.calls.filter(c => c[0] === "configure").length, 1);
  assert.match(held.$(".notice").textContent, /not confirmed and is not applied as of .*may still apply/);
  assert.equal(held.$(".badge").textContent, "Active");
  // Another owner then paused: the lost edit can no longer apply and is not reported as applied.
  held.p.set({...status("Paused", 8, "a/b", 10, 3)});
  await held.app.read();
  assert.match(held.$(".notice").textContent, /can no longer apply/);
  assert.equal(held.p.calls.filter(c => c[0] === "configure").length, 1);

  // Reply lost after the ledger applied it: say it matches, without claiming this page did it.
  const landed = await setup(t, "owner", true, status("Enabled", 7, "a/b", 10, 3));
  await reviewed(landed, "a/c", 9);
  landed.p.lose = "apply";
  landed.button("Confirm and enable").click();
  await tick(); await tick();
  assert.match(landed.$(".notice").textContent, /now matches your allowance of 9 requests to a\/c.*did not confirm/);
  assert.match(landed.$(".facts").textContent, /0 of 9/);
  assert.equal(landed.p.calls.filter(c => c[0] === "configure").length, 1);
});

test("a successful reply for a different edit never confirms this one", async t => {
  for (const wrong of [status("Paused", 2, "a/b", 10, 1), status("Paused", 3, "a/c", 10, 1)]) {
    const ctx = await setup(t, "owner", true, status("Enabled", 2, "a/b", 10, 1));
    const call = ctx.p.wire.call.bind(ctx.p.wire);
    ctx.p.wire.call = (name, arg) => name === "configure" ? wrong : call(name, arg);
    ctx.button("Pause").click();
    await tick(); await tick();
    assert.match(ctx.$(".notice").textContent, /pause was not confirmed/);
    assert.equal(ctx.$(".badge").textContent, "Active");
  }
});

test("a definite refusal says nothing was applied and leaves no unsettled edit", async t => {
  const ctx = await setup(t, "owner", true, status("Enabled", 2, "a/b", 10, 1));
  ctx.p.wire.call = async function (name, arg) {
    this.owner.calls.push([name, arg]);
    if (name === "configure") return reply("Error", {tag: "Invalid", value: "Choose a provider/model and 1 to 1000 requests"});
    return reply("Ok", status("Enabled", 2, "a/b", 10, 1));
  };
  ctx.button("Pause").click();
  await tick(); await tick();
  assert.match(ctx.$(".notice").textContent, /refused the change\. Nothing was applied\. Invalid request/);
  assert.equal(ctx.app.unsure, null);
});

test("the review names the saved usage that confirming discards", async t => {
  const ctx = await setup(t, "owner", true, status("Paused", 4, "a/b", 100, 40));
  await reviewed(ctx, "c/d", 5);
  assert.match(ctx.$(".review").textContent, /replaces a\/b \(paused, 40 of 100 used\) and starts a new count at 0/);
  ctx.button("Disconnect…").click();
  assert.match(ctx.$(".controls").textContent, /clear 40 of 100 used/);
});

test("a stale offline view is labeled, blocks edits, and Refresh reconnects a closed link", async t => {
  const ctx = await setup(t, "owner", true, status("Enabled", 3, "a/b", 10, 2));
  await reviewed(ctx, "a/c", 4);
  ctx.p.emit("reconnecting");
  assert.match(ctx.$(".lede").textContent, /^Reconnecting\. Showing the allowance as last read at/);
  assert.ok(ctx.button("Confirm and enable").disabled && ctx.button("Pause").disabled);
  assert.match(ctx.$("#acct-form-hint").textContent, /until Accounts reconnects/);
  ctx.p.emit("closed");
  assert.match(ctx.$(".lede").textContent, /^Offline\./);
  assert.match(ctx.root.querySelector("footer").textContent, /Not live · last checked/);
  ctx.$(".square").click();
  await tick(); await tick();
  assert.equal(ctx.connects(), 2);
  assert.ok(ctx.p.calls.some(c => c[0] === "close"));
  assert.equal(ctx.$("#acct-form-hint").textContent, "");
  assert.doesNotMatch(ctx.$(".lede").textContent, /Offline|Reconnecting/);
  assert.equal(ctx.button("Pause").disabled, false);
});
