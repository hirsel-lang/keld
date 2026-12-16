import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { makeClient, treeRev, sha } from "./fixture.js";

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

async function boot(opts, { change = "fix-parser", setup } = {}) {
  win.localStorage.clear(); // A previous test must not reopen its change before setup.
  const { client, cb } = makeClient(opts);
  if (change) cb.openChange(change);
  if (setup) setup(cb);
  const el = document.createElement("div");
  document.body.replaceChildren(el);
  const app = mount(el, client);
  await settle();
  return { el, app, client, cb };
}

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
  el.querySelector("#hd-tab-compiler").click();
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
  assert.doesNotMatch(el.querySelector(".keys-inline").textContent, /save|side pane/i);
  assert.doesNotMatch(el.querySelector(".switcher").textContent, /LASH|CHECK/);
  button(el, "KEYS").click();
  assert.doesNotMatch(el.querySelector(".keys").textContent, /save|Lash|side pane|indent/i);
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
  const { el } = await boot({ files: FILES, operations: ["codebase.read", "lash.read"] });
  assert.equal(el.querySelector("#hd-pane-side").hidden, false);
  await openChange(el, "fix-parser");
  await openFile(el, "src/lex.hirsel");
  for (const label of ["NO EDITS", "PROPOSE", "NEW FILE", "DELETE"]) assert.ok(!hasButton(el, label), label);
  assert.ok(!buttonStarting(el, "LAND"));
  assert.equal(el.querySelector(".ed-input").readOnly, true);
});

// ── propose and land ─────────────────────────────────────────────────────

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

test("compiler progress can be stopped and a late verdict cannot replace a fresh check", async () => {
  const { el, client } = await boot({files: FILES});
  await openChange(el, "fix-parser");
  let release, signal;
  client.check = (rev, options) => {
    signal = options.signal;
    options.progress({index: 2, total: 5, workspace: "dev/agent"});
    return new Promise(resolve => {
      release = () => resolve({rev, diagnostics: [], truncated: false, members: [{package: "ok", coverage: "complete"}]});
    });
  };
  button(el, "CHECK").click();
  await settle();
  assert.match(el.querySelector(".check-progress").textContent, /2 of 5 · dev\/agent/);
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
  [...none.el.querySelectorAll("[role=tab]")].find((x) => x.textContent.startsWith("COMPILER")).click();
  await settle();
  assert.match(none.el.querySelector(".view-compiler").textContent, /not connected/i);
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
  el.querySelector("#hd-tab-compiler").click();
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
  el.querySelector("#hd-tab-compiler").click();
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

// ── Lash ─────────────────────────────────────────────────────────────────

test("a Lash message with a lost reply stays in the outbox and retries with the same requestId", async () => {
  const { el, cb } = await boot({ files: FILES });
  await openChange(el, "fix-parser");
  const composer = el.querySelector("#hd-composer");
  composer.value = "Why does parse return 1?";
  composer.dispatchEvent(new Event("input", { bubbles: true }));
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settle();
  const start = cb.calls.find(([m]) => m === "startThread")[1];
  assert.equal(start.context.tip.rev, cb.changes.get("fix-parser").tip.rev, "context pins the saved tip");

  composer.value = "And lex?";
  composer.dispatchEvent(new Event("input", { bubbles: true }));
  cb.faults.send = ["apply-then-lose"];
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settle();
  cb.foreignWrite("fix-parser", [{path: "README", bytes: "different line"}]);
  await settle();
  button(el, "RETRY SAME MESSAGE").click();
  await settle();
  const sends = cb.calls.filter(([m]) => m === "send").map(([, a]) => a);
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[1], sends[0]);
  assert.equal(sends[0].birth, "birth-" + sends[0].thread);
  assert.deepEqual(sends[0].context.tip, start.context.tip);
  assert.notDeepEqual(sends[0].context.tip, cb.changes.get("fix-parser").tip);
  button(el, "STOP").click();
  await settle();
  assert.deepEqual(cb.calls.find(([m]) => m === "interrupt")[1], {thread: sends[0].thread, birth: sends[0].birth});
  assert.ok(!hasButton(el, "RETRY SAME MESSAGE"));
  assert.ok([...el.querySelectorAll(".msg-user .msg-body")].some((b) => b.textContent.includes("And lex?")));
});

test("Lash preserves the draft but will not send an old byte range on a new tip", async () => {
  const {el, cb} = await boot({files: FILES}, {setup(cb) { cb.openChange("other"); }});
  await openChange(el, "fix-parser");
  await openFile(el, "src/parse.hirsel");
  const input = el.querySelector(".ed-input");
  input.focus();
  input.setSelectionRange(17, 18);
  input.dispatchEvent(new Event("select"));
  await settle();
  button(el, "ASK LASH").click();
  await settle();
  const draft = el.querySelector("#hd-composer");
  draft.value = "Explain this number";
  draft.dispatchEvent(new Event("input", {bubbles: true}));
  cb.foreignWrite("fix-parser", [{path: "src/parse.hirsel", bytes: "fn main() {}"}]);
  await settle();
  assert.match(el.querySelector(".ctx").textContent, /bytes 18–19/);
  assert.match(el.querySelector("#hd-composer-hint").textContent, /previous tip/);
  assert.equal(button(el, "SEND").disabled, true);
  draft.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
  await settle();
  assert.equal(draft.value, "Explain this number");
  assert.equal(cb.calls.some(([m]) => m === "startThread"), false);
  el.querySelector(".ctx-x").click();
  await settle();
  await openChange(el, "other");
  const dialog = el.querySelector("dialog.dlg");
  assert.match(dialog.textContent, /unsent Lash draft/);
  button(dialog, "STAY").click();
  await settle();
  button(el, "SEND").click();
  await settle();
  const call = cb.calls.find(([m]) => m === "startThread")[1];
  assert.deepEqual(call.context.selections, []);
  assert.deepEqual(call.context.tip, cb.changes.get("fix-parser").tip);
  assert.equal(call.text, "Explain this number");
});

test("a delayed accepted turn and old session events cannot enter a different conversation", async () => {
  const {el, cb, client} = await boot({files: FILES}, {setup(cb) { cb.openChange("other"); }});
  const thread = change => ({id: change, change, title: change, birth: change + "-new", state: "idle"});
  client.threads = async change => [thread(change)];
  client.thread = async change => ({thread: thread(change), messages: []});
  let answer;
  client.send = () => new Promise(resolve => { answer = resolve; });
  await openChange(el, "fix-parser");
  const draft = el.querySelector("#hd-composer");
  draft.value = "For the parser";
  draft.dispatchEvent(new Event("input", {bubbles: true}));
  button(el, "SEND").click();
  await settle();
  await openChange(el, "other");
  button(el.querySelector("dialog.dlg"), "LEAVE AND DROP").click();
  await settle();
  const message = {id: "late", thread: "fix-parser", role: "user", state: "done", text: "For the parser", at: ""};
  answer(message);
  cb.emit({type: "message", birth: "other-old", message: {...message, thread: "other"}});
  await settle();
  assert.doesNotMatch(el.querySelector(".log").textContent, /For the parser/);
  cb.emit({type: "message", birth: "other-new", message: {...message, thread: "other", text: "Correct session"}});
  await settle();
  assert.match(el.querySelector(".log").textContent, /Correct session/);
});

test("Lash forks and removes only the reviewed session, including after a lost reply", async () => {
  const {el, client, cb} = await boot({files: FILES, operations: ["codebase.read", "lash.read", "lash.send", "lash.fork", "lash.remove"]});
  const parent = {id: "parent", birth: "birth-A", version: "18446744073709551614",
    state: "idle", change: "fix-parser", title: "Plan", updatedAt: ""};
  const branch = {...parent, id: "child", birth: "birth-B", version: "42"};
  const forks = [], removed = [];
  client.threads = async () => [parent];
  client.thread = async () => ({thread: parent, messages: []});
  client.forkThread = async request => {
    forks.push(structuredClone(request));
    if (forks.length === 1) throw new TypeError("receipt lost");
    return {thread: branch, messages: []};
  };
  client.removeThread = async request => { removed.push(request); };
  await openChange(el, "fix-parser");
  const dialog = el.querySelector("dialog.dlg");
  button(el, "FORK").click();
  assert.match(dialog.textContent, /18446744073709551614/);
  button(dialog, "FORK SESSION").click();
  await settle();
  assert.equal(forks.length, 1);
  assert.equal(forks[0].birth, parent.birth);
  assert.ok(forks[0].requestId);
  cb.emit({type: "thread", thread: {...parent, version: "18446744073709551615"}});
  await settle();
  button(el, "RETRY SAME FORK").click();
  await settle();
  assert.deepEqual(forks[0], forks[1]);
  assert.match(el.querySelector(".thread-version").textContent, /child.*42/);
  assert.equal(el.querySelectorAll(".thread-select option").length, 3);
  button(el, "REMOVE").click();
  assert.match(dialog.textContent, /birth-B/);
  button(dialog, "CANCEL").click();
  assert.deepEqual(removed, []);
  button(el, "REMOVE").click();
  button(dialog, "REMOVE SESSION").click();
  await settle();
  assert.deepEqual(removed, [{kind: "remove", thread: "child", birth: "birth-B"}]);
  const options = [...el.querySelectorAll(".thread-select option")].map(opt => opt.value);
  assert.deepEqual(options, ["parent", ""]);
  assert.ok(!hasButton(el, "REMOVE"));
  assert.equal(cb.calls.filter(([name]) => ["send", "startThread"].includes(name)).length, 0);
});

test("Lash hides ungranted operations and never asks to remove a replacement instance", async () => {
  const {el, client, cb} = await boot({files: FILES, operations: ["codebase.read", "lash.read", "lash.remove"]});
  const parent = {id: "test", birth: "initial", version: "1", state: "working",
    change: "fix-parser", title: "Draft", updatedAt: ""};
  const removed = [];
  client.threads = async () => [parent];
  client.thread = async () => ({thread: parent, messages: []});
  client.removeThread = async request => removed.push(request);
  await openChange(el, "fix-parser");
  assert.ok(!hasButton(el, "FORK"));
  assert.ok(button(el, "REMOVE").disabled);
  cb.emit({type: "thread", thread: {...parent, state: "idle"}});
  await settle();
  button(el, "REMOVE").click();
  cb.emit({type: "thread", thread: {...parent, state: "idle", birth: "replacement"}});
  await settle();
  button(el.querySelector("dialog.dlg"), "REMOVE SESSION").click();
  await settle();
  assert.deepEqual(removed, []);
  assert.match(el.textContent, /selected session changed/);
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
    package: name, workspace: "dev/agent", coverage: "unavailable", reason: "Compiler limit reached (wall).",
  }));
  cb.report = {
    members: [...missing, {package: "hub", workspace: "os", coverage: "complete"}],
    diagnostics: [], truncated: false,
  };
  await openChange(el, "fix-parser");
  button(el, "CHECK").click();
  await settle();
  const panel = el.querySelector(".view-compiler");
  assert.match(panel.textContent, /1 of 4 complete/);
  const groups = panel.querySelectorAll(".coverage tbody");
  assert.equal(groups.length, 2);
  assert.match(groups[0].textContent, /dev\/agent/);
  assert.equal(groups[0].querySelectorAll(".cov-unavailable").length, 3);
  assert.equal(groups[0].textContent.match(/Compiler limit reached/g).length, 1);
  assert.match(groups[1].textContent, /os/);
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
