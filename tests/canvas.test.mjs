import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Window} from "happy-dom";
import {ART, TILE, ZOOM, arrange, centreOn, fit, kindOf, place, readLayout, writeLayout, zoomAt} from "../home/canvas/model.js";

const home = new URL("https://home.example.test/canvas/");
const link = (name, host, extra) => ({name, view: `https://${host}.example.test/`, ...extra});
const row = (name, type = "Linked", extra) => ({id: type + "/" + name, name, type, ...extra});
const apart = (a, b) => Math.abs(a.x - b.x) >= TILE.w || Math.abs(a.y - b.y) >= TILE.h;

test("Operator icons pick art only from the fixed set and inconsistent names still find their family", () => {
  const cases = [
    ["Keld Dev", "dev"], ["DEV", "dev"], ["dev-workbench", "dev"], ["Development", "dev"],
    ["Conversation", "conversation"], ["Agent Pool 3", "conversation"], ["Lash", "conversation"], ["ACCOUNTS — sign-in & keys", "accounts"],
    ["loop_7", "loops"], ["Loops2", "loops"], ["🙂 mosaic", "mosaic"], ["Mosaic", "mosaic"],
    ["Devonshire", "link"], ["loophole", "link"], ["agentless", "link"], ["<img src=x>", "link"],
  ];
  for (const [name, kind] of cases) assert.equal(kindOf(row(name)), kind, name);
  assert.equal(kindOf(row("Notes", "Linked", {icon: "dev"})), "dev");
  for (const icon of ["../../secret", "app", "service", "toString", "__proto__", "DEV"]) {
    assert.equal(kindOf(row("Notes", "Linked", {icon})), "link", icon);
  }
  assert.equal(kindOf(row("Café", "Installed")), "app");
  assert.equal(kindOf(row("compiler", "Services")), "service");
  assert.equal(kindOf(row("agent", "Services")), "conversation");
  for (const path of Object.values(ART)) assert.match(path, /^art\/[a-z]+\.svg$/);
});

test("Stored layout yields only bounded numbers and never pollutes objects", () => {
  const hostile = JSON.stringify({
    view: {x: 10.4, y: -3, z: 9},
    items: {"link/a": {x: 1.6, y: 2}, "link/b": {x: "1", y: 2}, "link/c": {x: 1e308, y: 0}, "link/d": {x: 1, y: null},
      "link/e": [1, 2], "constructor": {x: 7, y: 8}},
  }).replace("\"constructor\"", "\"__proto__\":{\"x\":5,\"y\":6},\"constructor\"");
  const {view, items} = readLayout(hostile);
  assert.equal(view, null, "A zoom past the limit must not be restored");
  assert.deepEqual([...items], [["link/a", {x: 2, y: 2}], ["__proto__", {x: 5, y: 6}], ["constructor", {x: 7, y: 8}]]);
  assert.equal({}.x, undefined);
  for (const text of [null, "", "nope", "[]", "1", '{"items":"x"}', '{"view":{"x":0,"y":0,"z":0}}']) {
    assert.deepEqual(readLayout(text), {view: null, items: new Map()});
  }
  const round = readLayout(writeLayout({x: 1.2, y: 3.7, z: 0.5}, items));
  assert.deepEqual(round.view, {x: 1, y: 4, z: 0.5});
  assert.deepEqual([...round.items], [...items]);
  assert.equal(Object.getPrototypeOf(JSON.parse(writeLayout({x: 0, y: 0, z: 1}, items)).items), Object.prototype);
});

test("New items never land on saved or on each other, and saved spots are kept exactly", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 200; round++) {
    const rows = Array.from({length: 1 + Math.floor(random() * 30)}, (_, i) => row("n" + i, ["Linked", "Installed", "Services"][i % 3]));
    const saved = new Map();
    for (const r of rows) if (random() < 0.4) {
      saved.set(r.id, {x: Math.round((random() - 0.3) * 2000), y: Math.round((random() - 0.3) * 1500)});
    }
    const spots = place(rows, saved, 0.5 + random() * 2);
    assert.equal(spots.size, rows.length);
    for (const [id, at] of saved) assert.deepEqual(spots.get(id), at);
    const fresh = rows.filter(r => !saved.has(r.id)).map(r => spots.get(r.id));
    for (const [i, a] of fresh.entries()) {
      for (const b of [...saved.values(), ...fresh.slice(i + 1)]) assert.ok(apart(a, b), JSON.stringify([a, b]));
    }
  }
  const tidy = arrange([row("z", "Services"), row("b", "Installed"), row("a"), row("B", "Linked")]);
  assert.deepEqual([...tidy.keys()], ["Linked/a", "Linked/B", "Installed/b", "Services/z"]);
  assert.ok([...tidy.values()].every((a, i, all) => all.slice(i + 1).every(b => apart(a, b))));
});

test("Fit keeps every tile in the visible area and never enlarges a lone tile", () => {
  const area = {x: 0, y: 74, w: 1100, h: 740};
  const inside = (view, at) => {
    const left = view.x + at.x * view.z, top = view.y + at.y * view.z;
    return left >= area.x - 0.5 && top >= area.y - 0.5 &&
      left + TILE.w * view.z <= area.x + area.w + 0.5 && top + TILE.h * view.z <= area.y + area.h + 0.5;
  };
  const one = [{x: 4000, y: -900}];
  const solo = fit(one, area);
  assert.equal(solo.z, 1);
  assert.ok(Math.abs(solo.x + (one[0].x + TILE.w / 2) - (area.w / 2)) < 1e-9);
  assert.ok(Math.abs(solo.y + (one[0].y + TILE.h / 2) - (area.y + area.h / 2)) < 1e-9);
  const rows = Array.from({length: 40}, (_, i) => row("r" + i));
  const spread = [...arrange(rows, 1100 / 740).values()];
  const wide = fit(spread, area);
  assert.ok(wide.z < 1 && spread.every(at => inside(wide, at)));
  const tiny = centreOn({x: 0, y: 0, z: 2.4}, {x: 100, y: 100}, {x: 0, y: 70, w: 390, h: 300});
  assert.ok(TILE.h * tiny.z <= 300 && TILE.w * tiny.z <= 390, "A revealed tile must fit above the sheet");
  // Zooming keeps the world point under the pointer fixed until the limit clamps it.
  const view = {x: -120, y: 40, z: 0.8};
  const after = zoomAt(view, 1.5, 300, 200);
  assert.ok(Math.abs((300 - view.x) / view.z - (300 - after.x) / after.z) < 1e-9);
  assert.equal(zoomAt(view, 100, 0, 0).z, ZOOM.max);
  assert.equal(zoomAt(view, 0.001, 0, 0).z, ZOOM.min);
});

async function canvasWindow(t, catalog) {
  const win = new Window({url: home.href, width: 1280, height: 800, settings: {disableJavaScriptEvaluation: true,
    disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableIframePageLoading: true}});
  t.after(() => win.happyDOM.close());
  const doc = win.document;
  doc.body.innerHTML = (await readFile(new URL("../home/canvas/index.html", import.meta.url), "utf8"))
    .split("<body>")[1].split("</body>")[0];
  Object.assign(globalThis, {
    document: doc, window: win, location: win.location, localStorage: win.localStorage,
    matchMedia: q => win.matchMedia(q), requestAnimationFrame: f => win.requestAnimationFrame(f),
    cancelAnimationFrame: id => win.cancelAnimationFrame(id), addEventListener: (...a) => win.addEventListener(...a),
    fetch: async (url, opts) => {
      assert.equal(url, "../catalog.json");
      assert.equal(opts.cache, "no-store");
      const pending = catalog();
      return pending === null ? {ok: false} : {ok: true, json: async () => pending};
    },
  });
  return win;
}

test("Keld Canvas keeps the saved view and moves only layout coordinates to current Essentials links", async t => {
  const links = ["conversation", "inbox", "surface"].map(name => ({name, view: `https://${name}.keld.test/`}));
  const win = await canvasWindow(t, () => ({hub: {apps: [], services: []}, links}));
  const view = {x: 17, y: -81, z: 1.25};
  const items = Object.fromEntries(links.map(({name}, i) => [`link/https://${name}.os.test/`, {x: i * 400, y: 29}]));
  const previous = JSON.stringify({view, items});
  win.localStorage.setItem("hirsel-os.canvas", previous);
  await import("../home/canvas/canvas.js?migration");
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(win.localStorage.getItem("hirsel-os.canvas"), previous);
  const saved = JSON.parse(win.localStorage.getItem("keld.canvas"));
  assert.deepEqual(saved.view, view);
  assert.deepEqual(saved.items, Object.fromEntries(links.map(({view}, i) => ["link/" + view, {x: i * 400, y: 29}])));
  assert.deepEqual([...win.document.querySelectorAll(".tile a")].map(a => a.href), links.map(row => row.view));
});

test("The page shows real catalog items only, isolates every launch and drops old targets on refresh", async t => {
  const label = "<b>Inspect</b>";
  const hex = text => Buffer.from(text).toString("hex");
  const reach = {place: {text: "p1"}, base: "https://p1.apps.example.test:8443/hirsel"};
  const hub = {apps: [{key: hex(label), activation: "18446744073709551615", reach}],
    services: [{name: "compiler", reach: {tag: "None"}}]};
  const links = [link("Keld Dev", "dev", {icon: "dev", access: "Owner"}), link("Mosaic", "mosaic", {icon: "javascript:x"})];
  let pending = {hub, links};
  const win = await canvasWindow(t, () => pending);
  const doc = win.document;
  win.localStorage.setItem("hirsel-os.canvas", JSON.stringify({view: {x: 99, y: 21, z: 2}}));
  win.localStorage.setItem("keld.canvas", JSON.stringify({view: {x: "1px;background:url(x)", y: 0, z: 1},
    items: {"link/https://gone.example.test/": {x: 10, y: 10}}}));
  await import("../home/canvas/canvas.js");
  const settle = () => new Promise(resolve => setTimeout(resolve, 200));
  const byId = id => doc.getElementById(id);
  const tiles = () => [...doc.querySelectorAll(".tile")];
  async function refresh(next) {
    pending = next;
    byId("refresh").click();
    await settle();
    assert.equal(byId("refresh").disabled, false);
  }
  await settle();
  assert.deepEqual(tiles().map(n => [n.dataset.kind, n.querySelector("h3").textContent]),
    [["dev", "Keld Dev"], ["mosaic", "Mosaic"], ["app", label], ["service", "compiler"]]);
  assert.equal(doc.querySelector("#world b"), null, "An app name became markup");
  assert.ok(!byId("world").style.transform.includes("url"), "A stored string reached the style");
  assert.ok([...doc.querySelectorAll("#world img")].every(img => Object.values(ART).includes(img.getAttribute("src"))));
  const anchors = [...doc.querySelectorAll("#world a")];
  assert.deepEqual(anchors.map(a => a.href), ["https://dev.example.test/", "https://mosaic.example.test/"]);
  assert.ok(anchors.every(a => a.target === "_blank" && a.rel === "noopener noreferrer"));
  assert.equal(doc.querySelectorAll("iframe, object, embed").length, 0);

  // A complete read forgets layout for items that are gone and stores numbers only.
  const stored = JSON.parse(win.localStorage.getItem("keld.canvas"));
  assert.notEqual(stored.view.z, 2, "A previous layout replaced the current one");
  assert.deepEqual(Object.keys(stored.items).sort(), tiles().map(n => n.dataset.id).sort());
  assert.ok(Object.values(stored.items).every(at => Number.isInteger(at.x) && Number.isInteger(at.y)));

  // Enter inspects; the compiler has no address so nothing can be launched from it.
  const compiler = tiles().find(n => n.dataset.kind === "service");
  compiler.dispatchEvent(new win.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
  assert.match(byId("inspector").textContent, /not been provisioned/);
  assert.equal(byId("inspector").querySelector("a"), null);
  tiles()[0].dispatchEvent(new win.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
  assert.equal(byId("inspector").querySelector("a.open").href, "https://dev.example.test/");

  // Hub outage: operator links survive, installed apps vanish, and so does an inspector showing one.
  tiles()[2].dispatchEvent(new win.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
  assert.equal(byId("inspector").querySelector("a, .copy, form, input"), null);
  assert.equal(byId("inspector").querySelector(".explain").textContent,
    "Opening this app requires owner approval. This catalog can only show its details.");
  assert.ok(byId("inspector").textContent.includes(reach.base));
  await refresh({hub: null, links: [links[0]]});
  assert.deepEqual(tiles().map(n => n.dataset.id), ["link/https://dev.example.test/"]);
  assert.equal(byId("inspector").hidden, true);
  assert.equal(byId("state").dataset.live, "no");
  // An outage must not erase the saved spots of apps that are only temporarily missing.
  assert.ok(Object.keys(JSON.parse(win.localStorage.getItem("keld.canvas")).items).some(id => id.startsWith("app/")));

  // A failed read removes every launch target, including the operator links.
  await refresh(null);
  assert.equal(tiles().length, 0);
  assert.equal(doc.querySelectorAll("a[href*='example.test']").length, 0);
  assert.match(byId("empty").textContent, /Cannot load/);
  // An invalid catalog is treated the same as an unreachable one.
  await refresh({hub, links: [...links, links[0]]});
  assert.equal(tiles().length, 0);
  await refresh({hub: {apps: [], services: []}, links: []});
  assert.equal(byId("empty").hidden, false);
  assert.match(byId("empty").textContent, /No apps installed/);
});
