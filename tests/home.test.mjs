import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Window} from "happy-dom";
import {catalog, matching} from "../home/catalog.js";

const home = new URL("https://home.example.test/");
const dev = {name: "Keld Dev", view: "https://dev.example.test/", description: "Inspect saved changes", access: "Read only"};
const reach = {place: {text: "p1"}, base: "https://p1.apps.example.test:8443/hirsel"};
const app = {key: "436166c3a9", activation: "18446744073709551615", reach};
const local = {place: {text: "p2"}, base: "http://p2.localhost:31250/hirsel"};
const hub = {apps: [app], services: [{name:"agent", reach:{tag:"Some",value:local}}, {name:"compiler", reach:{tag:"None"}}]};

test("Home keeps every activation digit and never infers a site from a service address", () => {
  const rows = catalog({hub, links: [dev]}, home);
  assert.equal(rows[0].name, "Café");
  assert.equal(rows[0].view, null);
  const claimed = {...app, view: dev.view, reach: {...reach, view: dev.view}};
  assert.equal(catalog({hub: {...hub, apps: [claimed]}, links: []}, home)[0].view, null);
  assert.equal(rows[0].activation, app.activation);
  assert.equal(rows[0].birth, reach.place.text);
  assert.equal(rows[0].endpoint, reach.base);
  assert.equal(rows[1].endpoint, local.base);
  assert.equal(rows[1].view, null);
  assert.equal(rows[2].view, null);
  assert.equal(rows[2].birth, undefined);
  assert.equal(rows[3].view, dev.view);
  assert.deepEqual(matching(rows, "Installed", "p1 café"), [rows[0]]);
  assert.deepEqual(matching(rows, "Services", "31250"), [rows[1]]);
  assert.deepEqual(matching(rows, "Linked", "changes dev"), [rows[3]]);
  assert.deepEqual(matching(rows, "All", "  "), rows);
  assert.deepEqual(matching(rows, "Services", ""), rows.slice(1, 3));
  assert.deepEqual(matching(rows, "Linked", "p1"), []);
});

test("a signed-in display catalog cannot publish an owner handoff as a launch link", () => {
  const target = new URL("/hirsel/handoff", reach.base).href;
  const marker = "fixture-only-code";
  const data = {
    session: {label: "Signed in", name: "Owner", method: "Fixture"},
    hub: {...hub, apps: [{...app, view: target, handoff: {target, code: marker}}]},
    links: [dev],
  };
  const rows = catalog(data, home);
  assert.equal(rows[0].view, null);
  assert.ok(!JSON.stringify(rows).includes(marker));
  assert.deepEqual(rows.filter(item => item.view).map(item => item.view), [dev.view]);
  assert.throws(() => catalog({...data, links: [{...dev, view: target}]}, home));
});

test("Binary keys stay inspectable and local Home also requires an explicit site", () => {
  const apps = ["ff00", "610a", "e280ae", ""].map(key => ({key, activation:"0", reach:local}));
  const feed = {hub:{apps, services:[]}, links:[]};
  const rows = catalog(feed, home);
  assert.deepEqual(rows.map(row => row.name), ["0xff00", "0x610a", "0xe280ae", "0x"]);
  assert.ok(rows.every(row => row.view === null && row.remoteLocal));
  assert.equal(catalog(feed, new URL("http://localhost:9000/"))[0].view, null);
});

test("Home rejects ambiguous inventory, unexpected origins and unusable addresses", () => {
  for (const base of ["https://p11.example.test/hirsel", "https://p1.example.test/other",
    "https://p1.example.test/hirsel?data=1", "http://p1.example.test/hirsel", "https://p1.example.test/hirsel#data"]) {
    assert.throws(() => catalog({hub:{apps:[{...app,reach:{...reach,base}}], services:[]}, links:[]}, home));
  }
  for (const view of ["javascript:void(0)", home.href, "http://p2.localhost:31250/",
    "https://p2.localhost./", "https://user@dev.example.test/", "https://dev.example.test/?a=1"]) {
    assert.throws(() => catalog({hub:null, links:[{...dev,view}]}, home));
  }
  assert.throws(() => catalog({hub, links:[dev, dev]}, home));
  assert.throws(() => catalog({hub:{...hub,apps:[app,app]}, links:[]}, home));
  assert.throws(() => catalog({hub:{...hub,apps:[{...app,activation:123}]}, links:[]}, home));
  assert.throws(() => catalog({hub:{apps:[],services:""}, links:[]}, home));
});

test("Home lists each app once, opens explicit links, keeps details and focus across refreshes and clears launches on failure", async t => {
  const win = new Window({url:home.href, settings:{disableJavaScriptEvaluation:true, disableCSSFileLoading:true,
    disableJavaScriptFileLoading:true, disableIframePageLoading:true}});
  t.after(() => win.happyDOM.close());
  const doc = win.document;
  doc.body.innerHTML = (await readFile(new URL("../home/index.html", import.meta.url), "utf8"))
    .split("<body>")[1].split("</body>")[0];
  const byId = id => doc.getElementById(id);
  const tab = name => doc.querySelector('[data-category="' + name + '"]');
  const label = "<b>Inspect</b>";
  let pending = {hub:{...hub, apps:[{...app,key:Buffer.from(label).toString("hex")}]}, links:[dev]};
  Object.assign(globalThis, {document:doc, window:win, location:win.location, fetch:async (url, opts) => {
    assert.equal(url, "./catalog.json");
    assert.equal(opts.cache, "no-store");
    return pending === null ? {ok:false} : {ok:true, json:async () => pending};
  }});
  await import("../home/home.js");
  const settle = () => new Promise(resolve => setImmediate(resolve));
  async function refresh(next) {
    pending = next;
    byId("refresh").click();
    await settle();
    assert.equal(byId("refresh").disabled,false);
  }
  await settle();
  assert.equal(doc.querySelector(".monogram"), null);
  assert.equal(byId("state").dataset.live,"yes");
  assert.equal(doc.querySelector(".canvas-link").href, home.origin + "/canvas/");
  const entries = () => [...doc.querySelectorAll("#results .item")];
  const named = name => entries().find(li => li.querySelector(".go, .name").firstChild.textContent === name);
  assert.deepEqual(entries().map(li => li.querySelector(".go, .name").firstChild.textContent), [label, "agent", "compiler", dev.name]);
  assert.equal(doc.querySelector("#results b"), null);
  assert.equal(doc.querySelectorAll("#results img").length, 0);
  assert.equal(named(label).querySelector("a, .copy"), null);
  assert.equal(named(label).querySelector(".status").textContent, "Site access unavailable");
  const link = named(dev.name).querySelector("a.go");
  assert.equal(link.href, dev.view);
  assert.equal(link.rel,"noopener noreferrer");
  assert.equal(link.target,"_blank");
  assert.equal(doc.querySelectorAll("#results a").length, 1);
  const more = li => li.querySelector("button.more");
  more(named(label)).click();
  assert.equal(more(named(label)).getAttribute("aria-expanded"), "true");
  assert.match(named(label).querySelector(".details p").textContent, /requires owner approval/);
  assert.equal(named(label).querySelector("form, input, a, .copy"), null);
  const facts = [...named(label).querySelectorAll(".details dd")].map(dd => dd.textContent);
  assert.ok(facts.includes("p1") && facts.includes(app.activation) && facts.includes(reach.base));
  const copied = [];
  Object.defineProperty(globalThis, "navigator", {configurable:true, value:{clipboard:{writeText:async text => { copied.push(text); }}}});
  more(named(dev.name)).click();
  named(dev.name).querySelector(".copy").click();
  await settle();
  assert.deepEqual(copied, [link.href]);
  assert.equal(named(dev.name).querySelector(".copy").textContent, "Copied");
  assert.equal(named("agent").querySelector("a"), null);
  assert.equal(named("agent").querySelector(".status").textContent, "Local to the Hub machine");
  assert.equal(named("compiler").querySelector(".status").textContent, "Not provisioned");
  more(named("agent")).click();
  assert.ok([...named("agent").querySelectorAll(".details dd")].some(dd => dd.textContent === local.base));
  tab("Services").click();
  assert.deepEqual(entries().map(li => li.dataset.id), ["service/agent", "service/compiler"]);
  tab("All").click();
  assert.equal(named("agent").querySelector(".details").hidden, false);
  byId("search").value = "changes";
  byId("search").dispatchEvent(new win.Event("input"));
  byId("search").focus();
  byId("search").dispatchEvent(new win.KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true}));
  assert.equal(doc.activeElement, named(dev.name).querySelector("a.go"));
  await refresh({hub, links:[dev, {name:"Spare", view:"https://spare.example.test/"}]});
  assert.equal(doc.activeElement, named(dev.name).querySelector("a.go"));
  assert.deepEqual(entries().map(li => li.dataset.id), ["link/" + dev.view]);
  byId("search").value = "";
  byId("search").dispatchEvent(new win.Event("input"));
  await refresh({hub:null,links:[dev],session:{name:"Personal",label:"Signed in",method:"Your own device."}});
  byId("identity").click();
  assert.equal(byId("connection").hidden, false);
  assert.equal(byId("principal").textContent, "Personal");
  assert.equal(byId("state").dataset.live,"no");
  assert.equal(byId("filters").hidden, true);
  assert.equal(byId("error").hidden, false);
  assert.equal(entries().length, 1);
  assert.equal(named(dev.name).querySelector("a.go").href, dev.view);
  const accounts = {name:"Accounts", icon:"accounts", view:"https://accounts.example.test/", access:"View only"};
  const agents = {name:"Agents", icon:"agents", view:"https://agents.example.test/", access:"Personal"};
  pending = {hub:null, links:[agents,accounts]};
  win.dispatchEvent(new win.Event("focus"));
  await settle();
  assert.equal(entries().length, 2);
  assert.equal(byId("accounts").href, accounts.view);
  assert.equal(named("Agents").querySelector(".status").textContent, "Personal");
  assert.deepEqual(entries().map(li => li.querySelector(".mark").dataset.kind), ["conversation", "accounts"]);
  await refresh({hub:null,links:[{...agents,name:"Notes",icon:"../untrusted"}]});
  assert.equal(doc.querySelector("#results .mark").dataset.kind, "link");
  await refresh({hub:null,links:[]});
  assert.equal(byId("results").textContent,"");
  assert.equal(byId("error").textContent,"Hub inventory unavailable. Refresh to check again.");
  await refresh(null);
  assert.equal(doc.querySelector("#results a"),null);
  assert.equal(byId("session").hidden, true);
  assert.equal(byId("results").textContent,"");
  assert.equal(byId("error").textContent,"Catalog unavailable. Refresh to check again.");
  await refresh({hub:{apps:[],services:[]},links:[]});
  assert.equal(byId("filters").hidden, true);
  assert.equal(byId("state").dataset.live,"yes");
  assert.equal(byId("error").hidden,true);
  assert.equal(byId("results").textContent,"No apps installed on this Hub.");
});

test("The Keld monogram shows from the first HTML, leaves with the first answer and the mark appears only for a slow manual check", async t => {
  const win = new Window({url:home.href, settings:{disableJavaScriptEvaluation:true, disableCSSFileLoading:true,
    disableJavaScriptFileLoading:true, disableIframePageLoading:true}});
  t.after(() => win.happyDOM.close());
  const doc = win.document;
  doc.body.innerHTML = (await readFile(new URL("../home/index.html", import.meta.url), "utf8"))
    .split("<body>")[1].split("</body>")[0];
  const byId = id => doc.getElementById(id);
  assert.equal(doc.querySelector(".brand").textContent.trim(), "KELD");
  assert.equal(doc.querySelector(".brand").getAttribute("aria-label"), "Keld home");
  const monogram = doc.querySelector("#results .monogram");
  assert.equal(monogram.getAttribute("aria-hidden"), "true");
  const frames = Array.from(monogram.children, frame => frame.textContent);
  assert.ok(new Set(frames).size > 1);
  for (const frame of frames) {
    assert.match(frame, /^[\x20-\x7e\n]+$/);
    assert.equal(frame.split("\n").length, frames[0].split("\n").length);
  }
  assert.equal(doc.querySelector("#results .loading p").textContent, "Reading the Hub…");
  assert.equal(byId("refresh-mark").getAttribute("src"), "mark.svg");
  assert.equal(byId("refresh-mark").getAttribute("alt"), "");
  assert.equal(byId("refresh-mark").hidden, true);
  let reply;
  Object.assign(globalThis, {document:doc, window:win, location:win.location,
    fetch:() => new Promise((resolve, reject) => { reply = {resolve, reject}; })});
  const answer = feed => reply.resolve({ok:true, json:async () => feed});
  const settle = () => new Promise(resolve => setImmediate(resolve));
  t.mock.timers.enable({apis:["setTimeout"]});
  await import("../home/home.js?monogram");
  byId("search").value = "dev";
  byId("search").dispatchEvent(new win.Event("input"));
  assert.ok(byId("results").contains(monogram));
  byId("search").value = "";
  t.mock.timers.tick(1000);
  assert.equal(byId("refresh-mark").hidden, true);
  assert.ok(byId("results").contains(monogram));
  reply.reject(new TypeError("offline"));
  await settle();
  assert.equal(doc.querySelector(".monogram"), null);
  assert.match(byId("error").textContent, /Catalog unavailable/);

  byId("refresh").click();
  t.mock.timers.tick(349);
  assert.equal(byId("refresh-mark").hidden, true);
  t.mock.timers.tick(1);
  assert.equal(byId("refresh-mark").hidden, false);
  assert.match(byId("error").textContent, /Catalog unavailable/);
  answer({hub, links:[dev]});
  await settle();
  assert.equal(byId("refresh-mark").hidden, true);
  assert.equal(doc.querySelectorAll(".item").length, 4);

  byId("refresh").click();
  answer({hub, links:[dev]});
  await settle();
  t.mock.timers.tick(1000);
  assert.equal(byId("refresh-mark").hidden, true);

  win.dispatchEvent(new win.Event("focus"));
  t.mock.timers.tick(1000);
  assert.equal(byId("refresh-mark").hidden, true);
  assert.equal(doc.querySelectorAll(".item").length, 4);
  answer({hub, links:[]});
  await settle();
  assert.equal(doc.querySelectorAll(".item").length, 3);
});

test("Home bundles local WOFF2 fonts with official @font-face declarations and no remote or data URIs", async () => {
  const css = await readFile(new URL("../home/home.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /https?:\/\/|data:/i);
  assert.match(css, /font-family:\s*"Archivo Black"[^}]*font-weight:\s*400[^}]*url\("fonts\/archivo-black-latin\.woff2"\)\s*format\("woff2"\)/);
  assert.match(css, /font-family:\s*"Inter"[^}]*font-weight:\s*400 600[^}]*url\("fonts\/inter-latin\.woff2"\)\s*format\("woff2"\)/);
  assert.match(css, /--display:\s*"Archivo Black",\s*"Archivo Black Fallback"/);
  assert.match(css, /--sans:\s*Inter,\s*"Inter Fallback"/);
  assert.doesNotMatch(css, /JetBrains Mono/);
  for (const file of ["archivo-black-latin.woff2", "inter-latin.woff2"]) {
    const bytes = await readFile(new URL("../home/fonts/" + file, import.meta.url));
    assert.equal(bytes.subarray(0, 4).toString("ascii"), "wOF2", file + " must be valid WOFF2");
  }
});

const running = {birth: "board", generation: "5", activation: "9007199254740992", release: "v1"};
const owner = {...running, canActivate: true, review: "https://owner.example.test/review"};
const drawing = {key: "drawing-v1", content: "the drawing", view: "https://copy.example.test/drawing"};
const board = destination => ({
  name: "Ada’s board", view: "https://board.example.test/", icon: "mosaic",
  destination: {id: "grid", kind: "reference", state: "available", running,
    revision: "grid-1", editView: "https://edit.example.test/grid", ...destination},
});
const inventory = (...links) => ({hub: {apps: [], services: []}, links,
  session: {label: "Owner", name: "Ada", method: "Signed in"}});
const upgrade = {expected: running.birth, generation: running.generation, activation: running.activation,
  operation: "op-17", template: "v2"};

test("Only a current owner review is selectable and only a named export can copy data", () => {
  const choices = d => catalog(inventory(board(d)), home)[0].choices;
  for (const change of [{canActivate: false}, {canActivate: "true"}, {canActivate: undefined, canPropose: true},
    {birth: "replacement"}, {activation: "9007199254740993"}, {generation: "6"}, {review: null}]) {
    assert.deepEqual(choices({owner: {...owner, ...change}}).map(c => c.href), [board().destination.editView]);
  }
  assert.equal(choices({owner}).at(-1).href, owner.review);
  for (const offer of [undefined, {}, {...drawing, key: ""}, {...drawing, view: null}]) {
    const fresh = "https://copy.example.test/new";
    assert.deepEqual(choices({editView: null, fresh, export: offer}).map(c => c.href), [fresh]);
  }
  for (const url of ["https://board.example.test/hirsel/handoff", home.href, "javascript:void(0)"]) {
    for (const action of [{editView: url}, {owner: {...owner, review: url}}, {fresh: url}, {export: {...drawing, view: url}}])
      assert.throws(() => choices(action));
  }
  assert.throws(() => catalog(inventory(board(), board()), home));
});

test("Historical activation replies cannot stand in for the current serving observation", () => {
  for (const receipt of ["Moved", "Current", undefined]) {
    for (const [observation, expected] of [
      [null, /unconfirmed/], [running, /unconfirmed/],
      [{...running, activation: "9007199254740991", release: "v2"}, /unconfirmed/],
      [{...running, activation: "9007199254740993", release: "v2"}, /requested release is running/],
      [{...running, activation: "9007199254740994", release: "v3"}, /different release/],
      [{...running, birth: "other", activation: "9007199254740993", release: "v2"}, /instance changed/],
      [{...running, generation: "6", activation: "9007199254740993", release: "v2"}, /instance changed/],
    ]) {
      const [row] = catalog(inventory(board({running: observation, owner, upgrade: {...upgrade, receipt}})), home);
      assert.match(row.recovery, expected);
      assert.equal(row.release, observation?.release);
      assert.ok(!row.choices.some(c => c.href === owner.review));
    }
  }
});

test("Independent views, copy choices, access loss and replacement Home follow the display catalog", async t => {
  const grid = board({fresh: "https://copy.example.test/new", export: drawing});
  const dots = board({id: "dots", revision: "dots-2", editView: "https://edit.example.test/dots", owner});
  const copy = {...board({id: "mine", kind: "copy", running: {...running, birth: "mine"}, editView: null}),
    name: "Ben’s board", view: "https://mine.example.test/"};
  let feed = inventory(grid, dots, copy);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  async function openHome(key) {
    const win = new Window({url: home.href, settings: {disableJavaScriptEvaluation: true,
      disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableIframePageLoading: true}});
    t.after(() => win.happyDOM.close());
    const doc = win.document;
    doc.body.innerHTML = (await readFile(new URL("../home/index.html", import.meta.url), "utf8"))
      .split("<body>")[1].split("</body>")[0];
    Object.assign(globalThis, {document: doc, window: win, location: win.location, fetch: async (url, opts) => {
      assert.equal(url, "./catalog.json");
      assert.equal(opts.method ?? "GET", "GET");
      return {ok: true, json: async () => feed};
    }});
    await import("../home/home.js?" + key);
    await settle();
    return doc;
  }
  let doc = await openHome("destinations");
  const item = id => doc.querySelector('[data-id="' + id + '"]');
  const first = () => item("reference/grid");
  const second = () => item("reference/dots");
  const action = (row, label) => [...row.querySelectorAll("button")].find(b => b.textContent === label);
  async function refresh(next) {
    feed = next;
    doc.getElementById("refresh").click();
    await settle();
  }
  assert.equal(first().querySelector(".go").firstChild.textContent, "Ada’s board · My view");
  assert.match(first().textContent, /Saved reference/);
  assert.match(item("copy/mine").textContent, /My Home.*Independent copy/);
  for (const row of [first(), second()]) {
    row.querySelector(".more").click();
    action(row, "Change my view").click();
    assert.equal(row.querySelector(".preview strong").textContent, "Changing my view");
  }
  assert.equal(first().querySelector(".preview a").href, grid.destination.editView);
  assert.equal(second().querySelector(".preview a").href, dots.destination.editView);
  assert.equal(action(first(), "Change for everyone"), undefined);
  action(second(), "Change for everyone").click();
  assert.equal(second().querySelector(".preview strong").textContent, "Changing Ada’s board for everyone");
  assert.equal(second().querySelector(".preview a").href, owner.review);
  assert.equal(first().querySelector(".preview a").href, grid.destination.editView);
  assert.equal(action(second(), "Copy the drawing"), undefined);
  action(first(), "Start my own").click();
  assert.equal(first().querySelector(".preview a").href, grid.destination.fresh);
  action(first(), "Copy the drawing").click();
  assert.equal(first().querySelector(".preview a").href, drawing.view);
  assert.equal(first().querySelector(".preview a").rel, "noopener noreferrer");
  await refresh(inventory(board({...grid.destination, export: {...drawing, key: "drawing-v2"}}), dots, copy));
  assert.equal(first().querySelector(".preview a"), null);
  for (const state of ["revoked", "unavailable"]) {
    await refresh(inventory(board({...grid.destination, state}), dots, copy));
    assert.match(first().textContent, state === "revoked" ? /Access revoked/ : /Unavailable/);
    assert.equal(first().querySelector("a, .copy, .destinations"), null);
    assert.equal(second().querySelector(".go").href, dots.view);
    assert.equal(item("copy/mine").querySelector(".go").href, copy.view);
  }

  await refresh(inventory(board({upgrade, acceptedSource: "source-2", owner})));
  assert.match(first().textContent, /Activation unconfirmed/);
  await doc.defaultView.happyDOM.close();
  doc = await openHome("replacement");
  assert.match(first().textContent, /Activation unconfirmed/);
  first().querySelector(".more").click();
  const fact = label => [...first().querySelectorAll("dt")].find(dt => dt.textContent === label).nextElementSibling.textContent;
  assert.equal(fact("Accepted source"), "source-2");
  assert.equal(fact("Running release"), "v1");
  assert.equal(fact("Operation"), upgrade.operation);
  feed = inventory(board({upgrade, running: {...running, activation: "9007199254740993", release: "v2"}}));
  action(first(), "Check running release").click();
  await settle();
  assert.equal(fact("Running release"), "v2");
  assert.match(first().textContent, /requested release is running/);
  assert.doesNotMatch(first().textContent, /activated|succeeded/i);
});
