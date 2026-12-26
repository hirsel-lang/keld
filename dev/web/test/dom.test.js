import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { makeClient, treeRev, sha } from "./fixture.js";
import { project, projectWork, reviewLink } from "../../../conversation/web/model.js";
import { parseReview } from "../../../web/lib/review.js";

let win, mount;

before(async () => {
  win = new Window({ url: "http://localhost/", width: 1400, height: 900 });
  for (const k of ["document", "Node", "Event", "KeyboardEvent", "MouseEvent", "CSS", "getComputedStyle", "HTMLElement", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "localStorage"]) {
    Object.defineProperty(globalThis, k, { value: typeof win[k] === "function" && /^[a-z]/.test(k) ? win[k].bind(win) : win[k], configurable: true, writable: true });
  }
  ({ mount } = await import("../dev.js"));
});
after(async () => { if (win) await win.happyDOM.close(); });

async function settle(n = 25) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

async function boot(opts, { change = "fix-parser", setup, conversationView, review } = {}) {
  win.localStorage.clear(); // A previous test must not reopen its change before setup.
  const { client, cb } = makeClient(opts);
  if (change) cb.openChange(change);
  if (setup) setup(cb);
  const el = document.createElement("div");
  document.body.replaceChildren(el);
  const app = mount(el, client, { conversationView, review: review?.(cb) });
  await settle();
  return { el, app, client, cb };
}

test("Keld Dev restores saved preferences and respects later choices including a closed change", async () => {
  const values = {theme: "dark", "nav-w": "320", "side-w": "460", change: "fix-parser"};
  const {el, app} = await boot({}, {setup() {
    for (const [key, value] of Object.entries(values)) win.localStorage.setItem("hirsel-dev:" + key, value);
  }});
  const root = el.querySelector(".hd");
  assert.equal(root.dataset.theme, "dark");
  assert.equal(root.style.getPropertyValue("--nav-w"), "320px");
  assert.equal(root.style.getPropertyValue("--side-w"), "460px");
  assert.equal(el.querySelector(".deck-name").textContent, "fix-parser");
  for (const [key, value] of Object.entries(values)) {
    assert.equal(win.localStorage.getItem("keld-dev:" + key), value);
    assert.equal(win.localStorage.getItem("hirsel-dev:" + key), value);
  }
  app.unmount();
  const next = await boot({}, {setup() {
    win.localStorage.setItem("hirsel-dev:change", "fix-parser");
    win.localStorage.setItem("keld-dev:change", "");
    win.localStorage.setItem("hirsel-dev:theme", "dark");
    win.localStorage.setItem("keld-dev:theme", "light");
  }});
  assert.equal(next.el.querySelector(".hd").dataset.theme, "light");
  assert.equal(next.el.querySelector(".deck-name").textContent, "Keld");
  next.app.unmount();
});

const cmds = (el) => [...el.querySelectorAll("button.cmd")];
const button = (el, label) => {
  const b = cmds(el).find((x) => x.querySelector(".cmd-label").firstChild.textContent.trim() === label);
  assert.ok(b, `no [${label}] in ${cmds(el).map((x) => x.querySelector(".cmd-label").firstChild.textContent).join(" ")}`);
  return b;
};
const hasButton = (el, label) => cmds(el).some((x) => x.querySelector(".cmd-label").firstChild.textContent.trim() === label);
const buttonStarting = (el, prefix) => cmds(el).find((x) => x.querySelector(".cmd-label").firstChild.textContent.trim().startsWith(prefix));

async function openChange(el, name) {
  [...el.querySelectorAll(".change-row")].find((b) => b.querySelector(".change-name").textContent === name).click();
  await settle();
}
async function openFile(el, path) {
  const row = el.querySelector(`[role=treeitem][data-path="${path}"]`);
  assert.ok(row, `no tree row ${path}`);
  row.click();
  await settle();
}
function type(el, text) {
  const input = el.querySelector(".ed-input");
  input.focus();
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
async function save(el) {
  // As a browser does: the key event targets the focused element (the editor after typing).
  (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
  await settle();
}
const writesOf = (cb) => cb.calls.filter(([m]) => m === "write").map(([, a]) => a);
const statusText = (el) => el.querySelector(".status").textContent;

const FILES = {
  "src/parse.hirsel": "fn parse() {\r\n    1\r\n}\r\n",
  "src/lex.hirsel": "fn lex() {}\n",
  "README": "one\ntwo\nthree\nfour\nfive\nsix\nseven\n",
};

// ── boot ─────────────────────────────────────────────────────────────────

test("a failed boot says why and RETRY connects", async () => {
  const { el, cb } = await boot({ files: FILES }, {
    setup: (cb) => { cb.faults.session = [{ code: "unavailable", message: "Hub is restarting." }]; },
  });
  assert.match(el.querySelector(".boot-fail").textContent, /Hub is restarting\./);
  button(el, "RETRY").click();
  await settle();
  assert.ok(el.querySelector(".boot").hidden);
  assert.ok([...el.querySelectorAll(".change-name")].some((n) => n.textContent === "fix-parser"));
  assert.equal(cb.calls.filter(([m]) => m === "session").length, 2);
});

// ── edit and save ────────────────────────────────────────────────────────

test("saving writes only the edited file, keeps CRLF, and shows the save as verified", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");      // opened but untouched: must not be written
  await openFile(el, "src/parse.hirsel");
  assert.equal(el.querySelector(".ed-input").value, "fn parse() {\n    1\n}\n");
  type(el, "fn parse() {\n    2\n}\n");
  assert.ok(button(el, "SAVE 1"));
  await save(el);

  const ws = writesOf(cb);
  assert.equal(ws.length, 1);
  assert.deepEqual(ws[0].writes.map((w) => w.path), ["src/parse.hirsel"]);
  assert.equal(new TextDecoder().decode(ws[0].writes[0].bytes), "fn parse() {\r\n    2\r\n}\r\n");
  const tip = cb.changes.get("fix-parser").tip;
  assert.equal(cb.text(tip.rev, "src/parse.hirsel"), "fn parse() {\r\n    2\r\n}\r\n");
  assert.match(statusText(el), new RegExp(`SAVED .* ${tip.rev.slice(0, 8)}`));
  assert.match(statusText(el), /DIGEST VERIFIED/);
  assert.ok(hasButton(el, "NO EDITS"), "the buffer is clean after a verified save");
});

test("a saved reply whose tip does not match the edited tree is not reported as saved", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { 1 }\n");
  cb.tipOverride = sha(new TextEncoder().encode("some other tree"));
  await save(el);
  assert.match(statusText(el), /NOT SAVED/);
  assert.doesNotMatch(statusText(el), /SAVED \d/);
  assert.match(el.querySelector(".center-bar").textContent, /not verified|could not be verified|Nothing is marked saved/i);
  assert.ok(buttonStarting(el, "SAVE"), "the edit is still unsaved");
  assert.equal(el.querySelector(".ed-input").value, "fn lex() { 1 }\n");
});

test("a lost reply to a write that landed reconciles to saved without writing twice", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { 2 }\n");
  cb.faults.write = ["apply-then-lose"];
  await save(el);
  assert.match(statusText(el), /OUTCOME UNKNOWN/);
  assert.ok(!hasButton(el, "SAVE 1") || button(el, "SAVE 1").disabled, "no second save while the outcome is unknown");
  button(el, "RECONCILE").click();
  await settle();
  assert.equal(cb.writes, 1);
  assert.match(statusText(el), /DIGEST VERIFIED/);
  assert.equal(cb.text(cb.changes.get("fix-parser").tip.rev, "src/lex.hirsel"), "fn lex() { 2 }\n");
});

test("a lost write that did not land is resent with the same requestId", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { 3 }\n");
  cb.faults.write = [new TypeError("socket closed")];
  await save(el);
  button(el, "RECONCILE").click();
  await settle();
  const ws = writesOf(cb);
  assert.equal(ws.length, 2);
  assert.equal(ws[0].requestId, ws[1].requestId);
  assert.deepEqual(ws[0].expected, ws[1].expected);
  assert.match(statusText(el), /DIGEST VERIFIED/);
});

// ── competing writers ────────────────────────────────────────────────────

test("a competing write opens recovery; merging keeps both writers' lines", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "README");
  type(el, "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n");
  // Another writer saves line 7 without an event reaching us first.
  cb.foreignWrite("fix-parser", [{ path: "README", bytes: "one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n" }], { event: false });
  await save(el);

  assert.equal(cb.conflicts.length, 1, "the Codebase retained our tree");
  assert.equal(el.querySelector("[role=tab][aria-selected=true]").textContent.trim().startsWith("RECOVERY"), true);
  button(el, "APPLY AS UNSAVED EDITS").click();
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
  await save(el);
  const tip = cb.changes.get("fix-parser").tip;
  assert.equal(cb.text(tip.rev, "README"), "ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
  assert.match(statusText(el), /DIGEST VERIFIED/);
});

test("a tip moved by another writer is followed when clean and flagged when there are edits", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  cb.foreignWrite("fix-parser", [{ path: "src/lex.hirsel", bytes: "fn lex() { agent }\n" }]);
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "fn lex() { agent }\n", "clean view follows");

  type(el, "fn lex() { mine }\n");
  cb.foreignWrite("fix-parser", [{ path: "README", bytes: "x\n" }]);
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "fn lex() { mine }\n", "edits are never replaced");
  assert.ok(hasButton(el, "MERGE INTO MY EDITS"));
});

// ── leaving with work ────────────────────────────────────────────────────

test("a delayed tree cannot replace a newer tip or expose stale text as editable", async () => {
  const { el, cb } = await boot({ files: FILES, operations: ["codebase.read", "codebase.write", "compiler.check", "compiler.query"] });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  let release;
  cb.faults.revision = [() => new Promise(resolve => { release = resolve; })];
  const change = value => cb.foreignWrite("fix-parser", [{path: "src/lex.hirsel", bytes: "fn lex() { " + value + " }\n"}]);
  change("earlier");
  await settle();
  assert.ok(el.querySelector(".ed-input").readOnly);
  assert.ok(!hasButton(el, "DEFINITION HERE"));
  change("later");
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "fn lex() { later }\n");
  assert.ok(!el.querySelector(".ed-input").readOnly);
  assert.ok(hasButton(el, "DEFINITION HERE"));
  release();
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "fn lex() { later }\n");
  type(el, "fn lex() { latest }\n");
  await save(el);
  const tip = cb.changes.get("fix-parser").tip;
  assert.equal(cb.text(tip.rev, "src/lex.hirsel"), "fn lex() { latest }\n");
});

test("switching changes with unsaved edits asks first, and STAY keeps them", async () => {
  const { el } = await boot({ files: FILES }, { setup: (cb) => cb.openChange("other") });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { keep }\n");
  await openChange(el, "other");
  const dlg = el.querySelector("dialog.dlg");
  assert.match(dlg.textContent, /1 unsaved file/);
  button(dlg, "STAY").click();
  await settle();
  assert.equal(el.querySelector(".deck-name").textContent, "fix-parser");
  assert.equal(el.querySelector(".ed-input").value, "fn lex() { keep }\n");
});

// ── roles ────────────────────────────────────────────────────────────────

test("a Codebase-only reader has room for source and only relevant keyboard hints", async () => {
  const { el, app } = await boot({ files: FILES, operations: ["codebase.read"] });
  assert.equal(el.querySelector("#hd-pane-side").hidden, true);
  assert.equal(el.querySelector('[aria-controls="hd-pane-side"]').hidden, true);
  assert.doesNotMatch(el.querySelector(".deck-lede").textContent, /open a new/i);
  assert.doesNotMatch(el.querySelector(".keys-inline").textContent, /save|compiler/i);
  assert.doesNotMatch(el.querySelector(".switcher").textContent, /CHECK/);
  button(el, "KEYS").click();
  assert.doesNotMatch(el.querySelector(".keys").textContent, /save|compiler|indent/i);
  button(el, "CLOSE").click();
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  const editor = el.querySelector(".ed-input");
  assert.ok(editor.readOnly);
  editor.focus();
  editor.dispatchEvent(new KeyboardEvent("keydown", {key: "3", altKey: true, bubbles: true}));
  assert.equal(document.activeElement, editor);
  app.unmount();
});

test("a reader sees no write, propose or land controls and cannot edit", async () => {
  const { el } = await boot({ files: FILES, operations: ["codebase.read"] });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  for (const label of ["NO EDITS", "PROPOSE", "NEW FILE", "DELETE"]) assert.ok(!hasButton(el, label), label);
  assert.ok(!buttonStarting(el, "LAND"));
  assert.equal(el.querySelector(".ed-input").readOnly, true);
});

// ── propose and land ─────────────────────────────────────────────────────

function agentProposal(cb) {
  const c = cb.changes.get("fix-parser");
  cb.foreignWrite(c.name, [{path: "src/lex.hirsel", bytes: "fn improved() {}\n"}]);
  Object.assign(c, {state: "proposed", proposal: 0, author: "agent:" + "1".repeat(40)});
  cb.proposals.set(0, {id: 0, change: c.name, target: c.target, tip: c.tip, base: c.base, proposer: c.author, state: "pending"});
}

function transcriptLink(cb) {
  const c = cb.changes.get("fix-parser");
  const args = new TextEncoder().encode(JSON.stringify({change: c.name, expected: c.tip.rev + ":" + c.tip.generation}));
  const tools = new Map();
  project(7, {tag: "Assistant", value: {calls: [{id: "offer", name: "propose", args: {tag: "Inline", value: args}}]}}, tools);
  const result = project(8, {tag: "ToolResult", values: ["offer", {tag: "Returned"}, {text: "proposal 0"}]}, tools);
  const [work] = projectWork([result]);
  return new URL(reviewLink("https://dev.example.test/", work)).hash;
}

test("Conversation opens the precise Codebase proposal and the owner reviews checks before landing", async () => {
  const {el, cb} = await boot({files: FILES}, {setup: agentProposal, review: transcriptLink});
  const panel = el.querySelector(".view-review");
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /Proposal #0 pending, by agent:/);
  assert.match(panel.textContent, /fn improved/);
  assert.match(panel.textContent, /has not been checked/);
  assert.deepEqual(cb.calls.filter(([m]) => ["openChange", "write", "propose", "land", "check"].includes(m)), []);
  cb.report = {members: [{package: "lexer", coverage: "complete"}], diagnostics: [], truncated: true};
  button(panel, "CHECK THIS TIP").click();
  await settle();
  assert.match(panel.textContent, /Incomplete check.*diagnostics omitted/);
  cb.report.truncated = false;
  button(panel, "CHECK THIS TIP").click();
  await settle();
  assert.equal(cb.calls.find(([m]) => m === "check")[1], cb.proposals.get(0).tip.rev);
  button(panel, "LAND → MAIN").click();
  const dialog = el.querySelector("dialog.dlg");
  assert.equal(document.activeElement, button(dialog, "CANCEL"));
  assert.match(dialog.textContent, /Checked 1 entry · no diagnostics/);
  assert.match(dialog.textContent, /no verified test run/);
  assert.equal(cb.calls.filter(([m]) => m === "land").length, 0);
  button(dialog, "LAND → MAIN").click();
  await settle();
  assert.equal(cb.targets.get("main").head.rev, cb.proposals.get(0).tip.rev);
  assert.equal(cb.calls.filter(([m]) => m === "land").length, 1);
});

test("stale and malformed review links open no change and leave a queue of current proposals", async () => {
  for (const edit of [v => v.tip.generation = "0", v => v.proposal++, v => v.grant = "owner"]) {
    const {el, cb} = await boot({files: FILES}, {setup: agentProposal, review: cb => {
      const value = JSON.parse(decodeURIComponent(transcriptLink(cb).slice(8)));
      edit(value);
      return "#review=" + encodeURIComponent(JSON.stringify(value));
    }});
    assert.match(el.querySelector(".hero [role=alert]").textContent, /out of date/);
    assert.equal(cb.calls.some(([m]) => ["revision", "land", "write", "propose"].includes(m)), false);
    const row = el.querySelector(".pending-review");
    assert.match(row.textContent, /#0 · fix-parser/);
    row.click();
    await settle();
    assert.equal(el.querySelector(".view-review").hidden, false);
    cb.emit({type: "connection", state: "closed"});
    assert.ok(button(el, "LAND → MAIN").disabled);
    button(el, "REVIEWS 1").click();
    await settle();
    assert.ok(el.querySelector(".pending-review"));
  }
  for (const hash of ["#review=%", "#review=null", "#review={}", "#context={}", "#review=" + "a".repeat(2048)]) {
    assert.equal(parseReview(hash), null);
  }
});

test("a proposal with a mismatched base cannot be selected or landed", async () => {
  const {el} = await boot({files: FILES}, {setup(cb) {
    agentProposal(cb);
    const p = cb.proposals.get(0);
    p.base = {...p.base, generation: p.base.generation + 1};
  }, review: transcriptLink});
  assert.ok(el.querySelector(".hero [role=alert]"));
  assert.equal(el.querySelector(".pending-review"), null);
  await openChange(el, "fix-parser");
  assert.ok(button(el, "LAND → MAIN").disabled);
});

test("fresh compiler evidence invalidates an open confirmation", async () => {
  const {el, cb} = await boot({files: FILES}, {setup: agentProposal, review: transcriptLink});
  button(el, "LAND → MAIN").click();
  const dialog = el.querySelector("dialog.dlg");
  cb.report = {members: [], diagnostics: [], truncated: false};
  button(el, "CHECK THIS TIP").click();
  await settle();
  button(dialog, "LAND → MAIN").click();
  assert.equal(cb.calls.filter(([m]) => m === "land").length, 0);
  assert.match(el.textContent, /Review the current proposal/);
  assert.match(el.querySelector(".view-review").textContent, /Incomplete check/);
});

test("a complete clean report loses its green verdict when the saved tip moves", async () => {
  const {el, cb} = await boot({files: FILES});
  await openChange(el, "fix-parser");
  cb.report = {members: [{package: "lexer", coverage: "complete"}], diagnostics: [], truncated: false};
  button(el, "CHECK SAVED TIP").click();
  await settle();
  assert.ok(el.querySelector(".verdict-ok"));
  cb.foreignWrite("fix-parser", [{path: "NEWS", bytes: "new revision"}]);
  await settle();
  assert.ok(!el.querySelector(".verdict-ok"));
  assert.match(el.querySelector(".verdict-warn").textContent, /previous revision/i);
});

test("offline and uncertain proposals disable both submit buttons and retain the original retry", async () => {
  const {el, cb} = await boot({files: FILES});
  await openChange(el, "fix-parser");
  el.querySelector("#hd-tab-review").click();
  const disabled = () => {
    assert.ok(button(el, "PROPOSE").disabled);
    assert.ok(button(el, "PROPOSE THIS TIP").disabled);
  };
  cb.emit({type: "connection", state: "reconnecting"});
  disabled();
  cb.emit({type: "connection", state: "open"});
  await settle();
  cb.faults.propose = [new TypeError("lost reply")];
  button(el, "PROPOSE THIS TIP").click();
  await settle();
  disabled();
  button(el, "RETRY SAME REQUEST").click();
  await settle();
  const calls = cb.calls.filter(([name]) => name === "propose");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(cb.proposals.size, 1);
});

test("a lost landing keeps its identity offline and requires confirmation after new diagnostics", async () => {
  const {el, cb} = await boot({files: FILES}, {setup: agentProposal, review: transcriptLink});
  cb.faults.land = [new TypeError("lost reply")];
  button(el, "LAND → MAIN").click();
  const dialog = el.querySelector("dialog.dlg");
  button(dialog, "LAND → MAIN").click();
  await settle();
  cb.emit({type: "connection", state: "reconnecting"});
  assert.ok(button(el, "RETRY SAME REQUEST").disabled);
  cb.emit({type: "connection", state: "open"});
  await settle();
  cb.report = {members: [], diagnostics: [], truncated: true};
  button(el, "CHECK THIS TIP").click();
  assert.ok(button(el, "RETRY SAME REQUEST").disabled);
  await settle();
  button(el, "RETRY SAME REQUEST").click();
  assert.match(dialog.textContent, /Incomplete check/);
  assert.equal(document.activeElement, button(dialog, "CANCEL"));
  button(dialog, "CANCEL").click();
  assert.equal(cb.calls.filter(([name]) => name === "land").length, 1);
  button(el, "RETRY SAME REQUEST").click();
  button(dialog, "LAND → MAIN").click();
  await settle();
  const calls = cb.calls.filter(([name]) => name === "land");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(cb.changes.get("fix-parser").state, "landed");
});

test("propose then land moves the target to the saved tip", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { landed }\n");
  await save(el);
  button(el, "PROPOSE").click();
  await settle();
  const tip = cb.changes.get("fix-parser").tip;
  assert.equal(cb.proposals.get(1).tip.rev, tip.rev);
  buttonStarting(el, "LAND").click();
  await settle();
  button(el.querySelector("dialog.dlg"), "LAND → MAIN").click();
  await settle();
  assert.equal(cb.targets.get("main").head.rev, tip.rev);
  assert.equal(cb.changes.get("fix-parser").state, "landed");
  assert.ok(!buttonStarting(el, "SAVE"), "a landed change offers no save");
  assert.equal(el.querySelector(".ed-input").readOnly, true);
});

test("when the target head moves after proposing, land is replaced by rebase and the head is untouched", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { p }\n");
  await save(el);
  button(el, "PROPOSE").click();
  await settle();
  const head = cb.advanceTarget("main", [{ path: "NEWS", bytes: "x\n" }]);
  await settle();
  assert.ok(!buttonStarting(el, "LAND"), "no land offer against a moved head");
  assert.ok(hasButton(el, "REBASE ONTO MAIN"));
  assert.deepEqual(cb.targets.get("main").head, head);
});

test("landing cannot discard new local edits and freezes the editor until the result", async () => {
  const {el, cb} = await boot({files: FILES});
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  button(el, "PROPOSE").click();
  await settle();
  const prior = el.querySelector(".ed-input").value;
  type(el, "fn lex() { new_draft }\n");
  await settle();
  assert.ok(buttonStarting(el, "LAND").disabled);
  type(el, prior);
  await settle();
  let release;
  cb.faults.land = [() => new Promise(resolve => { release = resolve; })];
  buttonStarting(el, "LAND").click();
  button(el.querySelector("dialog.dlg"), "LAND → MAIN").click();
  await settle();
  assert.equal(el.querySelector(".ed-input").readOnly, true);
  assert.ok(!hasButton(el, "NEW FILE"));
  release();
  await settle();
  assert.equal(cb.changes.get("fix-parser").state, "landed");
});

test("an open landing dialog cannot silently approve a new proposal", async () => {
  const {el, cb, client} = await boot({files: FILES});
  await openChange(el, "fix-parser");
  button(el, "PROPOSE").click();
  await settle();
  buttonStarting(el, "LAND").click();
  const dialog = el.querySelector("dialog.dlg");
  assert.match(dialog.textContent, /Proposal #1/);
  const old = cb.targets.get("main").head;
  const tip = cb.foreignWrite("fix-parser", [{path: "NEWS", bytes: "different work"}]);
  await client.propose({change: "fix-parser", expected: tip, requestId: "another-writer"});
  await settle();
  assert.equal(cb.changes.get("fix-parser").proposal, 2);
  button(dialog, "LAND → MAIN").click();
  await settle();
  assert.deepEqual(cb.targets.get("main").head, old);
  assert.equal(cb.calls.filter(([name]) => name === "land").length, 0);
  assert.match(el.textContent, /Review the current proposal/);
  buttonStarting(el, "LAND").click();
  assert.match(dialog.textContent, /Proposal #2/);
  button(dialog, "LAND → MAIN").click();
  await settle();
  assert.equal(cb.targets.get("main").head.rev, tip.rev);
});

test("a landing retry cannot send a different head generation under the original request", async () => {
  const {el, cb} = await boot({files: FILES});
  await openChange(el, "fix-parser");
  button(el, "PROPOSE").click();
  await settle();
  cb.faults.land = [new TypeError("offline")];
  buttonStarting(el, "LAND").click();
  button(el.querySelector("dialog.dlg"), "LAND → MAIN").click();
  await settle();
  const before = cb.targets.get("main").head;
  const moved = cb.advanceTarget("main", []);
  assert.equal(moved.rev, before.rev);
  assert.notEqual(moved.generation, before.generation);
  await settle();
  button(el, "RETRY SAME REQUEST").click();
  await settle();
  const attempts = cb.calls.filter(([name]) => name === "land");
  assert.equal(attempts.length, 1);
  assert.deepEqual(cb.targets.get("main").head, moved);
});

test("committed land with lost reply and failed refresh settles on reconnect without another send", async () => {
  const {el, cb} = await boot({files: FILES}, {setup: agentProposal, review: transcriptLink});
  cb.faults.land = ["apply-then-lose"];
  cb.faults.changes = [new TypeError("connection closed")];
  button(el, "LAND → MAIN").click();
  button(el.querySelector("dialog.dlg"), "LAND → MAIN").click();
  await settle();
  assert.ok(button(el, "RETRY SAME REQUEST").disabled);
  cb.emit({type: "connection", state: "reconnecting"});
  cb.emit({type: "connection", state: "open"});
  await settle();
  assert.ok(!hasButton(el, "RETRY SAME REQUEST"));
  assert.equal(cb.calls.filter(([name]) => name === "land").length, 1);
  assert.match(el.querySelector(".view-review").textContent, /Landed on main/);
});

test("an unchanged landing retry keeps the original operation and request", async () => {
  const {el, cb} = await boot({files: FILES});
  await openChange(el, "fix-parser");
  button(el, "PROPOSE").click();
  await settle();
  cb.faults.land = [new TypeError("offline")];
  buttonStarting(el, "LAND").click();
  button(el.querySelector("dialog.dlg"), "LAND → MAIN").click();
  await settle();
  button(el, "RETRY SAME REQUEST").click();
  await settle();
  const attempts = cb.calls.filter(([name]) => name === "land");
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(cb.changes.get("fix-parser").state, "landed");
});

// ── compiler ─────────────────────────────────────────────────────────────

const draftOps = ["codebase.read", "codebase.write", "compiler.check", "compiler.draft"];
const covered = (rev, diagnostics = []) => ({
  rev, diagnostics, truncated: false, members: [{package: "parser", coverage: "complete"}],
});

test("Check Draft sends only unsaved source, navigates its byte ranges and leaves fixes unsaved", async () => {
  const {el, cb, client} = await boot({files: FILES, operations: draftOps});
  await openChange(el, "fix-parser");
  await openFile(el, "README");
  type(el, "unrelated draft");
  assert.ok(!hasButton(el, "CHECK DRAFT"));
  const path = "src/parse.hirsel";
  await openFile(el, path);
  type(el, "// π\nabc\n");
  const requests = [];
  client.checkDraft = async (rev, writes) => {
    requests.push({rev, writes});
    const at = {path, start: 8, end: 9};
    return covered(rev, [{...at, severity: "error", code: "E", message: "replace b",
      fixes: [{title: "replace b", edits: [{...at, replacement: "B"}]}]}]);
  };
  button(el, "CHECK DRAFT").click();
  await settle();
  assert.deepEqual(requests, [{rev: cb.changes.get("fix-parser").tip.rev,
    writes: [{path, kind: "file", bytes: new TextEncoder().encode("// π\r\nabc\r\n")}]}]);
  assert.match(el.querySelector(".draft-scope").textContent, /1 unsaved Hirsel file/);
  assert.equal(el.querySelector(".ed-marks mark")?.textContent, "b");
  el.querySelector(".diag-jump").click();
  await settle();
  const input = el.querySelector(".ed-input");
  assert.equal(input.value.slice(input.selectionStart, input.selectionEnd), "b");
  button(el, "FIX: replace b").click();
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "// π\naBc\n");
  assert.ok(!el.querySelector(".draft-scope, .ed-marks mark"));
  assert.ok(hasButton(el, "SAVE 2"));
  assert.deepEqual(writesOf(cb), []);
});

test("a later edit cancels the draft, a late answer is ignored and saving never promotes draft evidence", async () => {
  const {el, cb, client} = await boot({files: FILES, operations: draftOps});
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "first");
  let release, signal;
  client.checkDraft = (rev, _, options) => new Promise(resolve => {
    signal = options.signal;
    release = () => resolve(covered(rev, [{severity: "error", path: "src/lex.hirsel", message: "late", start: 0, end: 1}]));
  });
  button(el, "CHECK DRAFT").click();
  await settle();
  type(el, "second");
  assert.ok(signal.aborted);
  client.checkDraft = async rev => covered(rev);
  button(el, "CHECK DRAFT").click();
  await settle();
  release();
  await settle();
  assert.ok(el.querySelector(".verdict-ok"));
  el.querySelector("#hd-tab-review").click();
  await settle();
  assert.match(el.querySelector(".review-check").textContent, /saved tip has not been checked/i);
  assert.deepEqual(writesOf(cb), []);
  button(el, "SAVE 1").click();
  await settle();
  assert.equal(writesOf(cb).length, 1);
  assert.ok(!el.querySelector(".draft-scope, .verdict-ok"));
  assert.match(el.querySelector(".review-check").textContent, /saved tip has not been checked/i);
});

test("a competing save of the same bytes invalidates the draft without discarding the editor", async () => {
  const {el, cb, client} = await boot({files: FILES, operations: draftOps});
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "mine");
  client.checkDraft = async rev => covered(rev);
  button(el, "CHECK DRAFT").click();
  await settle();
  assert.ok(el.querySelector(".verdict-ok"));
  cb.foreignWrite("fix-parser", []);
  await settle();
  assert.ok(!el.querySelector(".draft-scope, .verdict-ok"));
  assert.ok(!hasButton(el, "CHECK DRAFT"));
  assert.equal(el.querySelector(".ed-input").value, "mine");
  assert.deepEqual(writesOf(cb), []);
});

for (const lock of ["hirsel.lock", "hirsel.test.lock"]) test(`a draft refusal retries the draft only, and changing ${lock} restores the saved report`, async () => {
  const {el, client} = await boot({files: {...FILES, [lock]: "pins"}, operations: draftOps});
  await openChange(el, "fix-parser");
  let saved = 0, drafts = 0;
  client.check = async rev => { saved++; return {...covered(rev), truncated: true}; };
  client.checkDraft = async rev => {
    if (++drafts === 1) throw {code: "invalid", message: "Draft refused"};
    return covered(rev);
  };
  button(el, "CHECK SAVED TIP").click();
  await settle();
  await openFile(el, "src/lex.hirsel");
  type(el, "second");
  button(el, "CHECK DRAFT").click();
  await settle();
  assert.match(el.querySelector(".view-compiler").textContent, /Draft refused/);
  button(el, "RETRY").click();
  await settle();
  assert.ok(el.querySelector(".verdict-ok"));
  await openFile(el, lock);
  type(el, "changed");
  assert.ok(!hasButton(el, "CHECK DRAFT"));
  assert.match(el.querySelector(".view-compiler").textContent, /Save manifest or lock/);
  assert.match(el.querySelector(".verdict").textContent, /incomplete/);
  assert.deepEqual([saved, drafts], [1, 2]);
});

test("compiler progress can be stopped and a late verdict cannot replace a fresh check", async () => {
  const { el, client } = await boot({files: FILES});
  await openChange(el, "fix-parser");
  let release, signal;
  client.check = (rev, options) => {
    signal = options.signal;
    options.progress({index: 2, total: 5, workspace: "agents"});
    return new Promise(resolve => {
      release = () => resolve({rev, diagnostics: [], truncated: false, members: [{package: "ok", coverage: "complete"}]});
    });
  };
  button(el, "CHECK").click();
  await settle();
  assert.match(el.querySelector(".check-progress").textContent, /2 of 5 · agents/);
  button(el, "STOP CHECK").click();
  await settle();
  assert.equal(signal.aborted, true);
  assert.match(el.querySelector(".view-compiler").textContent, /Check stopped/);
  assert.ok(!el.querySelector(".verdict"));
  client.check = async () => ({rev: "other", members: [], diagnostics: [], truncated: false});
  button(el, "CHECK SAVED TIP").click();
  await settle();
  release();
  await settle();
  assert.match(el.querySelector(".view-compiler [role=alert]").textContent, /another revision/);
  assert.ok(!el.querySelector(".verdict-ok"));
});

test("the compiler panel never claims clean without complete coverage", async () => {
  const none = await boot({ files: FILES, operations: ["codebase.read", "codebase.write"] });
  await openChange(none.el, "fix-parser");
  assert.equal(none.el.querySelector("#hd-pane-side").hidden, true);
  assert.ok(!hasButton(none.el, "CHECK"));
  none.app.unmount();

  const { el, cb } = await boot({ files: FILES });
  cb.report = { members: [{ package: "parser", coverage: "complete" }, { package: "lexer", coverage: "unavailable", reason: "lockfile missing" }], diagnostics: [], truncated: false };
  await openChange(el, "fix-parser");
  button(el, "CHECK").click();
  await settle();
  const text = el.querySelector(".view-compiler").textContent;
  assert.match(text, /lexer/);
  assert.match(text, /lockfile missing/);
  assert.match(text, /1 of 2 complete/);
  assert.match(el.querySelector(".verdict").textContent, /coverage is incomplete/i);
  assert.doesNotMatch(el.querySelector(".verdict").textContent, /^\s*clean/i);
  assert.ok(!el.querySelector(".verdict-ok"));
});

test("a diagnostic is drawn on a buffer identical to the checked revision, and not after an edit", async () => {
  const { el, cb } = await boot({ files: FILES });
  cb.report = {
    members: [{ package: "parser", coverage: "complete" }],
    // bytes 10..11 of "fn parse() {\r\n    1\r\n}\r\n" are "{" ... use the literal 1 at byte 18
    diagnostics: [{ severity: "error", code: "E1", message: "expected u8", path: "src/parse.hirsel", start: 18, end: 19 }],
    truncated: false,
  };
  await openChange(el, "fix-parser");
  await openFile(el, "src/parse.hirsel");
  button(el, "CHECK").click();
  await settle();
  const mark = el.querySelector(".ed-marks mark.m-error");
  assert.ok(mark, "range drawn");
  assert.equal(mark.textContent, "1"); // byte 18 → the "1" after CRLF translation
  type(el, "fn parse() {\n    x1\n}\n");
  await settle();
  assert.ok(!el.querySelector(".ed-marks mark"), "stale ranges are not drawn on edited text");
});

const symbolOps = ["codebase.read", "codebase.write", "compiler.check", "compiler.query"];

test("definition follows a saved CRLF selection and cannot jump into a changed buffer", async () => {
  const { el, client, cb } = await boot({ files: FILES, operations: symbolOps });
  await openChange(el, "fix-parser");
  await openFile(el, "src/parse.hirsel");
  const input = el.querySelector(".ed-input");
  input.focus();
  input.setSelectionRange(17, 18);
  input.dispatchEvent(new Event("select"));
  const calls = [];
  client.query = async (rev, q) => {
    calls.push({rev, q});
    return {
      rev, workspace: ".", definition: "parse", resolution: "Resolved", truncated: false,
      members: [{package: "parser", coverage: "complete"}],
      sites: [{path: "src/parse.hirsel", start: 3, end: 8, definition: "parse"},
              {path: "@external", start: 0, end: 3, definition: "lib", external: true}],
    };
  };
  button(el, "DEFINITION HERE").click();
  await settle();
  assert.deepEqual(calls, [{rev: cb.changes.get("fix-parser").tip.rev, q: {
    path: "src/parse.hirsel", kind: "Definition", symbol: "1", offset: 18, transitive: true,
  }}]);
  const sites = el.querySelectorAll(".symbol-site");
  assert.equal(sites.length, 2);
  assert.ok(sites[1].disabled);
  sites[0].click();
  await settle();
  assert.equal(input.value.slice(input.selectionStart, input.selectionEnd), "parse");
  type(el, input.value.replace("parse", "parse2"));
  await settle();
  assert.ok(!hasButton(el, "DEFINITION HERE"));
  assert.ok(el.querySelector(".symbol-site").disabled);
  await save(el);
  assert.ok(el.querySelector(".symbol-site").disabled);
  assert.match(el.querySelector(".symbol-result").textContent, /tip moved/);
});

test("incomplete coverage cannot prove absence and authority reports its witnesses", async () => {
  const { el, client } = await boot({ files: FILES, operations: symbolOps });
  await openChange(el, "fix-parser");
  await openFile(el, "src/parse.hirsel");
  await settle();
  const symbol = el.querySelector("[aria-label='Symbol name']");
  symbol.value = " parse ";
  symbol.dispatchEvent(new Event("input"));
  const questions = [];
  client.query = async (rev, q) => {
    questions.push([q.kind, q.symbol]);
    return {
      rev, workspace: "lib", definition: "parse", resolution: "Resolved", truncated: false, sites: [],
      members: [{package: "parser", coverage: "partial", reason: "dependency unavailable"}],
      authority: {kinds: ["Clock"], operations: ["now"], takes: [], returns: [], provided: [], contained: [],
                  witnesses: [{kind: "Clock", path: "parse → now"}]},
    };
  };
  button(el, "REFERENCES").click();
  await settle();
  const results = () => el.querySelector(".symbol-result").textContent;
  assert.match(results(), /Incomplete coverage/);
  assert.match(results(), /dependency unavailable/);
  assert.doesNotMatch(results(), /No matching/);
  button(el, "AUTHORITY").click();
  await settle();
  assert.match(results(), /Clock → parse → now/);
  assert.deepEqual(questions, [["References", "parse"], ["Authority", "parse"]]);
  client.query = async () => ({rev: "other"});
  button(el, "DEPENDENTS").click();
  await settle();
  assert.match(el.querySelector(".symbols [role=alert]").textContent, /another revision/);
});

// ── Conversation handoff ───────────────────────────────────────────────────────

const CONVERSATION = "https://conversation.example.test/view?project=keld";

test("asking an agent opens a separate tab with only the saved tip and exact UTF-8 ranges", async () => {
  const { el, cb } = await boot({ files: { ...FILES, "src/lex.hirsel": "// é✓\nfn lex() {}\n" } }, { conversationView: CONVERSATION });
  const opened = [];
  win.open = (...args) => { opened.push(args); return null; };
  const { parseContext } = await import("../../../conversation/web/model.js");
  const handed = () => {
    const [href, target, features] = opened.at(-1);
    assert.equal(target, "_blank");
    assert.equal(features, "noopener,noreferrer");
    const url = new URL(href);
    assert.equal(url.origin + url.pathname + url.search, CONVERSATION);
    return parseContext(url.hash);
  };
  const saved = () => ({ rev: cb.changes.get("fix-parser").tip.rev, generation: String(cb.changes.get("fix-parser").tip.generation) });
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  const input = el.querySelector(".ed-input");
  input.focus();
  input.setSelectionRange(9, 12); // "lex" after a two-byte é and a three-byte ✓
  input.dispatchEvent(new Event("select"));
  await settle();
  button(el, "ASK ABOUT SELECTION").click();
  assert.deepEqual(handed(), { change: "fix-parser", tip: saved(), selections: [{ path: "src/lex.hirsel", start: 12, end: 15 }] });
  button(el, "ASK AN AGENT").click();
  assert.deepEqual(handed(), { change: "fix-parser", tip: saved(), selections: [] });

  // Unsaved text never travels, and an edit elsewhere is only ever a warning about the saved tip.
  await openFile(el, "README");
  type(el, "one\nchanged\n");
  await openFile(el, "src/lex.hirsel");
  el.querySelector(".ed-input").setSelectionRange(9, 12);
  el.querySelector(".ed-input").dispatchEvent(new Event("select"));
  await settle();
  type(el, "// é✓\nfn lex() { draft }\n");
  await settle();
  assert.equal(button(el, "ASK ABOUT SELECTION").disabled, true);
  const count = opened.length;
  button(el, "ASK AN AGENT").click();
  const dialog = el.querySelector("dialog.dlg");
  assert.match(dialog.textContent, /2 unsaved files are not included/);
  button(dialog, "KEEP EDITING").click();
  assert.equal(opened.length, count);
  button(el, "ASK AN AGENT").click();
  button(dialog, "OPEN CONVERSATION").click();
  assert.deepEqual(handed(), { change: "fix-parser", tip: saved(), selections: [] });
  assert.doesNotMatch(opened.map(([href]) => decodeURIComponent(href)).join(" "), /draft|changed/);
  assert.deepEqual(cb.calls.filter(([m]) => ["openChange", "write", "propose", "land"].includes(m)), []);
});

test("an agent cannot be handed a tip whose save is still unconfirmed", async () => {
  const { el, cb } = await boot({ files: FILES }, { conversationView: CONVERSATION });
  const opened = [];
  win.open = (...args) => { opened.push(args); return null; };
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  type(el, "fn lex() { saved }\n");
  cb.faults.write = ["apply-then-lose"];
  await save(el);
  assert.equal(button(el, "ASK AN AGENT").disabled, true);
  button(el, "ASK AN AGENT").click();
  assert.deepEqual(opened, []);
});

// ── keyboard ─────────────────────────────────────────────────────────────

test("filtering matches every path term regardless of order, case or repeated spaces", async () => {
  const { el } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  const search = el.querySelector("#hd-file-filter");
  const results = async (value) => {
    search.value = value;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    return [...el.querySelectorAll("[role=treeitem]")].map((node) => node.dataset.path);
  };
  assert.deepEqual(await results("  Parse   SRC "), ["src/parse.hirsel"]);
  assert.deepEqual(await results("lex parse"), []);
  assert.deepEqual(await results("hirsel SRC"), ["src/lex.hirsel", "src/parse.hirsel"]);
});

test("the file tree is operable by keyboard alone", async () => {
  const { el } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  const first = el.querySelector(".tree [role=treeitem][tabindex='0']");
  first.focus();
  const key = (k) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  key("End");
  const last = [...el.querySelectorAll(".tree [role=treeitem]")].pop();
  assert.equal(document.activeElement.dataset.path, last.dataset.path);
  assert.equal(el.querySelectorAll(".tree [tabindex='0']").length, 1, "one tab stop");
  key("Enter");
  await settle();
  assert.equal(el.querySelector(".crumb-file").textContent, last.dataset.path.split("/").pop());
});

test("treeRev in the fixture agrees with the spec's empty tree", () => {
  // Guards the fixture itself: its digest must be the Codebase formula.
  assert.equal(treeRev([]), "f2d713378755574141937f258ca83888196d54889ed12358a1f29c126c46bf53");
});

test("review counts real lines and reports final newlines, byte order marks and file kinds", async () => {
  const {el, cb} = await boot({files: {script: "hello\n", endings: "a\r\nb\n", last: "x", empty: ""}});
  cb.foreignWrite("fix-parser", [
    {path: "script", bytes: "hello\n", kind: "executable"},
    {path: "endings", bytes: "a\nb\r\n"},
    {path: "last", bytes: "x\n"},
    {path: "empty", bytes: "\ufeff"},
    {path: "added", bytes: "first\n"},
  ]);
  await openChange(el, "fix-parser");
  el.querySelector("#hd-tab-review").click();
  await settle();
  const diff = path => [...el.querySelectorAll(".diff")].find(d => d.querySelector(".diff-path").textContent === path);
  assert.equal(diff("added").querySelector(".diff-counts").textContent, "+1 −0");
  assert.equal(diff("added").querySelectorAll(".dl-add").length, 1);
  assert.equal(diff("script").querySelector(".diff-counts").textContent, "+0 −0");
  assert.match(diff("script").textContent, /file → executable/);
  assert.equal(diff("last").querySelector(".diff-counts").textContent, "+1 −1");
  assert.match(diff("last").querySelector(".dl-del").textContent, /No final newline/);
  assert.equal(diff("empty").querySelector(".diff-counts").textContent, "+0 −0");
  assert.match(diff("empty").textContent, /BOM/);
  assert.equal(diff("endings").querySelector(".diff-counts").textContent, "+2 −2");
  assert.match(diff("endings").querySelector(".dl-del").textContent, /CRLF/);
});

test("rebase preserves a symbolic link as a read-only link and retains executable mode", async () => {
  const {el, cb} = await boot({files: FILES});
  cb.foreignWrite("fix-parser", [
    {path: "alias", kind: "symlink", bytes: "src/lex.hirsel"},
    {path: "script", kind: "executable", bytes: "run\n"},
  ]);
  await openChange(el, "fix-parser");
  el.querySelector("#hd-tab-review").click();
  const head = cb.advanceTarget("main", [{path: "README", bytes: "new\n"}]);
  await settle();
  button(el, "REBASE ONTO MAIN").click();
  await settle();
  button(el, "APPLY AS UNSAVED EDITS").click();
  await settle();
  assert.equal(el.querySelector(".ed-input").value, "src/lex.hirsel");
  assert.ok(el.querySelector(".ed-input").readOnly);
  await save(el);
  const [write] = writesOf(cb);
  assert.deepEqual(write.onto, head);
  assert.deepEqual(write.writes.map(w => [w.path, w.kind]), [["alias", "symlink"], ["script", "executable"]]);
  const rev = cb.changes.get("fix-parser").tip.rev;
  assert.equal(cb.text(rev, "alias"), "src/lex.hirsel");
  assert.equal(cb.entries(rev).find(e => e.path === "alias").kind, "symlink");
  assert.equal(cb.text(rev, "README"), "new\n");
});

test("recovery requires a decision for a file and a link added at the same path", async () => {
  const {el, cb} = await boot({files: FILES});
  cb.foreignWrite("fix-parser", [{path: "alias", kind: "symlink", bytes: "README"}]);
  await openChange(el, "fix-parser");
  el.querySelector("#hd-tab-review").click();
  cb.advanceTarget("main", [{path: "alias", kind: "file", bytes: "README"}]);
  await settle();
  button(el, "REBASE ONTO MAIN").click();
  await settle();
  assert.ok(button(el, "APPLY AS UNSAVED EDITS").disabled);
  const choices = [...el.querySelectorAll(".choice-desc")];
  assert.match(choices[0].textContent, /symlink/);
  assert.match(choices[1].textContent, /file/);
  el.querySelector(".choice input").click();
  assert.ok(!button(el, "APPLY AS UNSAVED EDITS").disabled);
  button(el, "APPLY AS UNSAVED EDITS").click();
  await settle();
  await save(el);
  assert.equal(writesOf(cb)[0].writes[0].kind, "symlink");
});

test("a large review is visibly summarized and a mixed-ending link stays read-only", async () => {
  const {el, cb} = await boot({files: FILES});
  cb.foreignWrite("fix-parser", [
    {path: "many", bytes: "\n".repeat(40001)},
    {path: "alias", kind: "symlink", bytes: "one\r\ntwo\n"},
  ]);
  await openChange(el, "fix-parser");
  await openFile(el, "alias");
  assert.ok(el.querySelector(".ed-input").readOnly);
  assert.ok(!hasButton(el, "NORMALIZE TO LF"));
  el.querySelector("#hd-tab-review").click();
  await settle();
  const diff = [...el.querySelectorAll(".diff")].find(d => d.querySelector(".diff-path").textContent === "many");
  assert.match(diff.textContent, /too large for inline review/);
  assert.doesNotMatch(diff.textContent, /No line changes/);
  assert.ok(!diff.querySelector(".diff-counts"));
});

test("the compiler groups refusals by workspace and shows the shared reason once", async () => {
  const { el, cb } = await boot({ files: FILES });
  const missing = ["manager", "session", "lash"].map(name => ({
    package: name, workspace: "agents", coverage: "unavailable", reason: "Compiler limit reached (wall).",
  }));
  cb.report = {
    members: [...missing, {package: "hub", workspace: "keld", coverage: "complete"}],
    diagnostics: [], truncated: false,
  };
  await openChange(el, "fix-parser");
  button(el, "CHECK").click();
  await settle();
  const panel = el.querySelector(".view-compiler");
  assert.match(panel.textContent, /1 of 4 complete/);
  const groups = panel.querySelectorAll(".coverage tbody");
  assert.equal(groups.length, 2);
  assert.match(groups[0].textContent, /agents/);
  assert.equal(groups[0].querySelectorAll(".cov-unavailable").length, 3);
  assert.equal(groups[0].textContent.match(/Compiler limit reached/g).length, 1);
  assert.match(groups[1].textContent, /keld/);
  assert.equal(groups[1].querySelectorAll(".cov-complete").length, 1);
  assert.doesNotMatch(statusText(el), /CLEAN/);
});

test("dropped diagnostics keep a fully covered result inconclusive", async () => {
  const { el, cb } = await boot({ files: FILES });
  cb.report = {members: [{package: "parser", coverage: "complete"}], diagnostics: [], truncated: true};
  await openChange(el, "fix-parser");
  button(el, "CHECK").click();
  await settle();
  const verdict = el.querySelector(".verdict-warn");
  assert.match(verdict.textContent, /truncated|omitted/i);
  assert.doesNotMatch(verdict.textContent, /unavailable/);
  assert.ok(!el.querySelector(".verdict-ok"));
});

test("an independent edit leaves review 42 pinned and an icon replacement needs new approval", async () => {
  const {el, cb, client} = await boot({files: {"icon.png": Uint8Array.of(0, 1)}}, {
    change: null, setup(cb) {
      for (const id of [42, 43]) {
        const name = "notes-" + id;
        cb.openChange(name);
        const change = cb.changes.get(name);
        const tip = cb.foreignWrite(name, [{path: "main.hirsel", bytes: "fn notes() {}\n"}]);
        Object.assign(change, {state: "proposed", proposal: id});
        cb.proposals.set(id, {id, change: name, target: "main", base: change.base, tip, proposer: "agent:a", state: "pending"});
      }
    },
  });
  el.querySelector('[data-focus-key="proposal-42"]').click();
  await settle();
  const panel = el.querySelector(".view-review");
  const original = cb.proposals.get(42);
  const oldHead = cb.targets.get("main").head;
  let release;
  cb.faults.check = [() => new Promise(resolve => { release = resolve; })];
  const row = {workspace: ".", package: "notes", coverage: "complete"};
  cb.report = {members: [row], diagnostics: [], truncated: false,
    workspaces: [{workspace: ".", target: "test-host", compiler: "dev", snapshot: "checked", lock: "notes-lock"}]};
  button(panel, "CHECK THIS TIP").click();
  await settle();
  cb.foreignWrite("notes-43", [{path: "main.hirsel", bytes: "fn other() {}\n"}]);
  release();
  await settle();
  assert.equal(cb.calls.find(([m]) => m === "check")[1], original.tip.rev);
  assert.match(panel.textContent, /Proposal #42 pending/);
  assert.ok(el.querySelector(".verdict-ok"));
  assert.equal(el.querySelector(".coverage tbody th").title, "test-host\nCompiler dev\nSnapshot checked\nLock notes-lock");
  button(panel, "LAND → MAIN").click();
  const dialog = el.querySelector("dialog.dlg");
  assert.match(dialog.textContent, /Proposal #42/);
  const replaced = cb.foreignWrite("notes-42", [{path: "icon.png", bytes: Uint8Array.of(0, 2)}]);
  assert.notEqual(replaced.rev, original.tip.rev);
  await client.propose({change: "notes-42", expected: replaced, requestId: "replacement"});
  await settle();
  button(dialog, "LAND → MAIN").click();
  await settle();
  assert.match(el.textContent, /Review the current proposal/);
  assert.equal(cb.calls.filter(([m]) => m === "land").length, 0);
  assert.deepEqual(cb.targets.get("main").head, oldHead);
  assert.match(el.querySelector(".view-compiler").textContent, /proposal #42/);
  assert.ok(button(panel, "LAND → MAIN").disabled);
  cb.report.members = [row, {package: "helper", coverage: "unavailable", reason: "Missing root"}];
  button(panel, "CHECK THIS TIP").click();
  await settle();
  assert.match(panel.textContent, /Incomplete check/);
  assert.ok(button(panel, "LAND → MAIN").disabled);
  cb.report.members[1] = {package: "helper", coverage: "complete"};
  button(panel, "CHECK THIS TIP").click();
  await settle();
  button(panel, "LAND → MAIN").click();
  button(dialog, "LAND → MAIN").click();
  await settle();
  assert.equal(cb.targets.get("main").head.rev, replaced.rev);
  assert.deepEqual(cb.calls.filter(([m]) => m === "land").map(([, r]) => r.proposal), [cb.changes.get("notes-42").proposal]);
});

test("a late report cannot follow an identical tree into a new proposal", async () => {
  const {el, cb, client} = await boot({files: FILES}, {setup: agentProposal, review: transcriptLink});
  let release;
  cb.faults.check = [() => new Promise(resolve => { release = resolve; })];
  cb.report = {members: [{package: "lexer", coverage: "complete"}], diagnostics: [], truncated: false};
  button(el, "CHECK THIS TIP").click();
  await settle();
  const tip = cb.foreignWrite("fix-parser", []);
  assert.equal(tip.rev, cb.proposals.get(0).tip.rev);
  await client.propose({change: "fix-parser", expected: tip, requestId: "same-bytes"});
  release();
  await settle();
  assert.ok(!el.querySelector(".verdict-ok"));
  assert.match(el.querySelector(".view-compiler").textContent, /proposal #0/);
  assert.match(el.querySelector(".review-check").textContent, /proposal changed/);
  assert.ok(button(el, "LAND → MAIN").disabled);
  assert.equal(cb.calls.filter(([m]) => m === "land").length, 0);
});
