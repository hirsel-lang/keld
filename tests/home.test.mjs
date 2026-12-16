import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Window} from "happy-dom";
import {catalog, matching} from "../home/catalog.js";

const home = new URL("https://home.example.test/");
const dev = {name: "Hirsel Dev", view: "https://dev.example.test/", description: "Inspect saved changes", access: "Read only"};
const reach = {place: {text: "p1"}, base: "https://p1.apps.example.test:8443/hirsel"};
const app = {key: "436166c3a9", activation: "18446744073709551615", reach};
const local = {place: {text: "p2"}, base: "http://p2.localhost:31250/hirsel"};
const hub = {apps: [app], services: [{name:"agent", reach:local}, {name:"compiler", reach:null}]};

test("Home keeps every activation digit and opens only the issued origin", () => {
  const rows = catalog({hub, links: [dev]}, home);
  assert.equal(rows[0].name, "Café");
  assert.equal(rows[0].view, "https://p1.apps.example.test:8443/");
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

test("Binary keys stay inspectable and a local app can only open from a local Home", () => {
  const apps = ["ff00", "610a", "e280ae", ""].map(key => ({key, activation:"0", reach:local}));
  const feed = {hub:{apps, services:[]}, links:[]};
  const rows = catalog(feed, home);
  assert.deepEqual(rows.map(row => row.name), ["0xff00", "0x610a", "0xe280ae", "0x"]);
  assert.ok(rows.every(row => row.view === null && row.remoteLocal));
  assert.equal(catalog(feed, new URL("http://localhost:9000/"))[0].view, "http://p2.localhost:31250/");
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

test("A failed read clears old launches, independent links survive a Hub outage and recovery is explicit", async t => {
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
  assert.equal(doc.querySelector(".ram"), null);
  assert.equal(byId("state").dataset.live,"yes");
  assert.equal(doc.querySelector(".canvas-link").href, home.origin + "/canvas/");
  assert.equal(doc.querySelector("#inspector h2").textContent,label);
  assert.equal(doc.querySelector("#inspector b"),null);
  const link = doc.querySelector(".open");
  assert.equal(link.href,"https://p1.apps.example.test:8443/");
  assert.equal(link.rel,"noopener noreferrer");
  assert.equal(link.target,"_blank");
  tab("Services").click();
  assert.equal(doc.querySelector(".open"),null);
  assert.match(byId("inspector").textContent, /local to the Hub/);
  doc.querySelectorAll(".row")[1].click();
  assert.match(byId("inspector").textContent, /not been provisioned/);
  tab("All").click();
  await refresh({hub:null,links:[dev],session:{name:"Personal",label:"Signed in",method:"Your own device."}});
  byId("identity").click();
  assert.equal(byId("connection").hidden, false);
  assert.equal(byId("principal").textContent, "Personal");
  assert.equal(doc.querySelector(".shortcut").href, dev.view);
  assert.equal(doc.querySelector(".shortcut").target, "");
  assert.equal(doc.querySelector(".shortcut").rel, "noopener noreferrer");
  assert.equal(byId("state").dataset.live,"no");
  assert.equal(tab("Installed").lastChild.textContent,"–");
  assert.equal(doc.querySelector(".open").href,dev.view);
  tab("Installed").click();
  assert.match(byId("results").textContent,/could not be reached/);
  assert.equal(byId("inspector").hidden,true);
  tab("Linked").click();
  const accounts = {name:"Accounts", icon:"accounts", view:"https://accounts.example.test/", access:"View only"};
  const agents = {name:"Agents", icon:"agents", view:"https://agents.example.test/", access:"Personal"};
  pending = {hub:null, links:[agents,accounts]};
  win.dispatchEvent(new win.Event("focus"));
  await settle();
  assert.equal(doc.querySelectorAll(".shortcut").length, 2);
  assert.equal(byId("accounts").href, accounts.view);
  assert.equal(doc.querySelector(".row small").textContent, "Personal");
  assert.equal(doc.querySelector(".visual img").src, home.origin + "/canvas/art/agents.svg");
  doc.querySelectorAll(".row")[1].click();
  assert.equal(doc.querySelector(".visual img").src, home.origin + "/canvas/art/accounts.svg");
  await refresh({hub:null,links:[{...agents,icon:"../untrusted"}]});
  assert.equal(doc.querySelector(".visual img"), null);
  await refresh({hub:null,links:[]});
  assert.equal(byId("results").textContent,"No linked apps.");
  await refresh(null);
  assert.equal(doc.querySelector(".open"),null);
  assert.equal(tab("Linked").lastChild.textContent,"–");
  assert.equal(byId("session").hidden, true);
  assert.equal(byId("launch").childElementCount, 0);
  assert.match(byId("results").textContent,/Cannot load/);
  await refresh({hub:{apps:[],services:[]},links:[]});
  tab("Installed").click();
  assert.equal(tab("Installed").lastChild.textContent,"0");
  assert.equal(byId("state").dataset.live,"yes");
  assert.equal(byId("error").hidden,true);
  assert.equal(byId("results").textContent,"No apps installed on this Hub.");
});

test("The ram shows from the first HTML, leaves with the first answer and the mark grazes only for a slow manual check", async t => {
  const win = new Window({url:home.href, settings:{disableJavaScriptEvaluation:true, disableCSSFileLoading:true,
    disableJavaScriptFileLoading:true, disableIframePageLoading:true}});
  t.after(() => win.happyDOM.close());
  const doc = win.document;
  doc.body.innerHTML = (await readFile(new URL("../home/index.html", import.meta.url), "utf8"))
    .split("<body>")[1].split("</body>")[0];
  const byId = id => doc.getElementById(id);
  const ram = doc.querySelector("#results .ram");
  assert.equal(ram.getAttribute("aria-hidden"), "true");
  const frames = Array.from(ram.children, frame => frame.textContent);
  assert.ok(new Set(frames).size > 1);
  for (const frame of frames) {
    assert.match(frame, /^[\x20-\x7e\n]+$/);
    assert.equal(frame.split("\n").length, frames[0].split("\n").length);
  }
  assert.equal(doc.querySelector("#results .loading p").textContent, "Reading the Hub…");
  assert.equal(byId("trot").getAttribute("src"), "mark.svg");
  assert.equal(byId("trot").getAttribute("alt"), "");
  assert.equal(byId("trot").hidden, true);
  let reply;
  Object.assign(globalThis, {document:doc, window:win, location:win.location,
    fetch:() => new Promise((resolve, reject) => { reply = {resolve, reject}; })});
  const answer = feed => reply.resolve({ok:true, json:async () => feed});
  const settle = () => new Promise(resolve => setImmediate(resolve));
  t.mock.timers.enable({apis:["setTimeout"]});
  await import("../home/home.js?ram");
  byId("search").value = "dev";
  byId("search").dispatchEvent(new win.Event("input"));
  assert.ok(byId("results").contains(ram));
  byId("search").value = "";
  t.mock.timers.tick(1000);
  assert.equal(byId("trot").hidden, true);
  assert.ok(byId("results").contains(ram));
  reply.reject(new TypeError("offline"));
  await settle();
  assert.equal(doc.querySelector(".ram"), null);
  assert.match(byId("results").textContent, /Cannot load/);

  byId("refresh").click();
  t.mock.timers.tick(349);
  assert.equal(byId("trot").hidden, true);
  t.mock.timers.tick(1);
  assert.equal(byId("trot").hidden, false);
  assert.match(byId("results").textContent, /Cannot load/);
  answer({hub, links:[dev]});
  await settle();
  assert.equal(byId("trot").hidden, true);
  assert.equal(doc.querySelectorAll(".row").length, 4);

  byId("refresh").click();
  answer({hub, links:[dev]});
  await settle();
  t.mock.timers.tick(1000);
  assert.equal(byId("trot").hidden, true);

  win.dispatchEvent(new win.Event("focus"));
  t.mock.timers.tick(1000);
  assert.equal(byId("trot").hidden, true);
  assert.equal(doc.querySelectorAll(".row").length, 4);
  answer({hub, links:[]});
  await settle();
  assert.equal(doc.querySelectorAll(".row").length, 3);
});
