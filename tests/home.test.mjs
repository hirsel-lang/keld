import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {inventory as display} from "../home/inventory.js";
import {catalog, matching} from "../home/catalog.js";

const home = new URL("https://home.example.test/");
const surface = {name: "Surface", view: "https://surface.example.test/", description: "Inspect saved changes", access: "Read only"};
const reach = {place: {text: "p1"}, base: "https://p1.apps.example.test:8443/hirsel"};
const app = {key: "436166c3a9", activation: "18446744073709551615", reach};
const local = {place: {text: "p2"}, base: "http://p2.localhost:31250/hirsel"};
const hub = {apps: [app], services: [{name:"agent", reach:{tag:"Some",value:local}}, {name:"compiler", reach:{tag:"None"}}]};

test("Home recognizes app families and uses only known catalog icons", () => {
  const links = ["Agent Pool 3", "Loops2", "ACCOUNTS — sign-in", "🙂 mosaic", "loophole", "Notes"]
    .map((name, i) => ({name, view: `https://app${i}.example.test/`}));
  links[4].icon = "../../secret";
  links[5].icon = "surface";
  assert.deepEqual(display({hub, links}, home).rows.map(r => r.icon),
    ["app", "conversation", "service", "conversation", "loops", "accounts", "mosaic", "link", "surface"]);
});

test("Home keeps every activation digit and never infers a site from a service address", () => {
  const rows = catalog({hub, links: [surface]}, home);
  assert.equal(rows[0].name, "Café");
  assert.equal(rows[0].view, null);
  const claimed = {...app, view: surface.view, reach: {...reach, view: surface.view}};
  assert.equal(catalog({hub: {...hub, apps: [claimed]}, links: []}, home)[0].view, null);
  assert.equal(rows[0].activation, app.activation);
  assert.equal(rows[0].birth, reach.place.text);
  assert.equal(rows[0].endpoint, reach.base);
  assert.equal(rows[1].endpoint, local.base);
  assert.equal(rows[1].view, null);
  assert.equal(rows[2].view, null);
  assert.equal(rows[2].birth, undefined);
  assert.equal(rows[3].view, surface.view);
  assert.deepEqual(matching(rows, "Installed", "p1 café"), [rows[0]]);
  assert.deepEqual(matching(rows, "Services", "31250"), [rows[1]]);
  assert.deepEqual(matching(rows, "Linked", "changes surface"), [rows[3]]);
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
    links: [surface],
  };
  const rows = catalog(data, home);
  assert.equal(rows[0].view, null);
  assert.ok(!JSON.stringify(rows).includes(marker));
  assert.deepEqual(rows.filter(item => item.view).map(item => item.view), [surface.view]);
  assert.throws(() => catalog({...data, links: [{...surface, view: target}]}, home));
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
    "https://p2.localhost./", "https://user@surface.example.test/", "https://surface.example.test/?a=1"]) {
    assert.throws(() => catalog({hub:null, links:[{...surface,view}]}, home));
  }
  assert.throws(() => catalog({hub, links:[surface, surface]}, home));
  assert.throws(() => catalog({hub:{...hub,apps:[app,app]}, links:[]}, home));
  assert.throws(() => catalog({hub:{...hub,apps:[{...app,activation:123}]}, links:[]}, home));
  assert.throws(() => catalog({hub:{apps:[],services:""}, links:[]}, home));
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

test("Home passes only display fields into the UI, including on partial or failed reads", () => {
  const marker = "ignored-owner-fixture";
  const accounts = {name: "Accounts", icon: "accounts", view: "https://accounts.example.test/"};
  const source = inventory(surface, accounts, board({owner: {...owner, token: marker}, export: drawing}));
  source.session.credential = marker;
  source.hub = {...hub, apps: [{...app, handoff: {code: marker}}]};
  const shown = display(source, home);
  assert.ok(!JSON.stringify(shown).includes(marker));
  assert.equal(shown.accounts, accounts.view);
  assert.equal(shown.rows[0].activation, app.activation);
  assert.equal(shown.rows[0].url, "");
  assert.equal(shown.rows[1].local, true);
  assert.match(shown.rows[1].reason, /local to the Hub/);
  assert.match(shown.rows[2].reason, /not been provisioned/);
  assert.deepEqual(shown.rows.at(-1).choices.map(c => c.href), [board().destination.editView, owner.review, drawing.view]);
  assert.equal(shown.rows.at(-1).choices.at(-1).key, drawing.key);
  assert.deepEqual(display({hub: null, links: [surface]}, home).rows.map(r => r.url), [surface.view]);
  assert.deepEqual(display(null, home), {
    available: false, online: false, label: "", principal: "", method: "", accounts: "", rows: [],
  });
});

test("An inaccessible reference loses all actions and leaves the independent copy intact", () => {
  for (const state of ["unavailable", "revoked"]) {
    const mine = {...board({id: "mine", kind: "copy", editView: null}), view: "https://mine.example.test/"};
    const [closed, open] = display(inventory(board({state, owner, export: drawing}), mine), home).rows;
    assert.equal(closed.url, "");
    assert.deepEqual(closed.choices, []);
    assert.match(closed.reason, state === "revoked" ? /Access ended/ : /unavailable/);
    assert.equal(open.url, mine.view);
    assert.match(open.access, /Independent copy/);
  }
});

test("Both local faces have TrueType outlines for the Hirsel UI font registry", async () => {
  for (const file of ["archivo-black-latin.ttf", "Geist-Regular.ttf"]) {
    const bytes = await readFile(new URL("../home/fonts/" + file, import.meta.url));
    assert.equal(bytes.readUInt32BE(), 0x10000);
    assert.ok(bytes.includes("glyf"));
  }
});
