import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {portrait, press, viewport, visit} from "./devices.mjs";
import {paint, read} from "./mosaic.mjs";
import {scan} from "./qr.mjs";
import {session} from "./session.mjs";

const site = new URL("../../invitation-ui/dist/", import.meta.url);
const origin = "https://invitation.test";
const invite = origin + "/accept#test-only";
const board = "https://mosaic.test/";
const mosaic = new URL("../../mosaic/web/", import.meta.url);

// Replace only the client at the site entry point. The SDK, WASM and QR renderer
// come from the production build. These responses exercise presentation only.
const entry = `
import {mount} from "./app.js";
const issuer = location.pathname === "/display";
const snapshot = (mosaic, calendar, launch = "") => ({
  url: issuer ? ${JSON.stringify(invite)} : "", recipient: "Jo",
  entries: [
    {app: "Mosaic", issuer: "Ada", scope: "Draw up to 16 cells at a time.", outcome: mosaic, launch},
    {app: "Calendar", issuer: "Ben", scope: "Read events.", outcome: calendar, launch: ""},
  ],
});
await mount(document.querySelector("canvas"), {
  read: () => snapshot("Unclaimed", "Unclaimed"),
  async accept() {
    await window.recordAction("accept");
    return snapshot("Accepted", "Disconnected");
  },
  async recover() {
    await window.recordAction("recover");
    return snapshot("Accepted", "Claimed", ${JSON.stringify(board)});
  },
});`;

const guest = `
import {mountGuest} from "./app.js";
const cells = new Uint8Array(432);
let update;
window.strokes = [];
await mountGuest(document.getElementById("app"), {
  url: location.href,
  open: () => ({
    state: () => "open",
    listen: () => () => {},
    close() {},
    watchBoard(receive) {
      update = receive;
      receive({version: 0n, cells});
      return () => {};
    },
    sketch_small({pixels}) {
      window.strokes.push(pixels);
      for (const {at, to} of pixels) cells[at] = to;
      update({version: 1n, cells});
      return {tag: "Returned", value: {tag: "Ok", value: {tag: "Applied", value: {stroke: 0n, version: 1n}}}};
    },
  }),
});`;

async function fixture(route) {
  const {origin: host, pathname} = new URL(route.request().url());
  const drawing = host === new URL(board).origin;
  if (!drawing && host !== origin) return route.abort();
  if (pathname === "/entry.js") return route.fulfill({contentType: "text/javascript", body: drawing ? guest : entry});
  if (drawing && pathname === "/bindings/wire.js") {
    return route.fulfill({path: fileURLToPath(new URL("../../dev/bindings/wire.js", import.meta.url))});
  }
  const base = drawing ? mosaic : site;
  const file = ["/", "/accept", "/display"].includes(pathname) ? "index.html" : pathname.slice(1);
  const asset = new URL(file, base);
  if (!asset.href.startsWith(base.href)) return route.abort();
  return route.fulfill({path: fileURLToPath(asset)});
}

await session("invitation-ui", async ({ada, jo}, step) => {
  for (const client of [ada, jo]) await client.context.route("**/*", fixture);
  const actions = [];
  await jo.page.exposeFunction("recordAction", name => actions.push(name));
  const button = name => jo.page.getByRole("button", {name, exact: true});
  const status = name => jo.page.getByRole("status", {name, exact: true}).waitFor({state: "attached"});
  step("scan");
  const decoded = await scan(ada, origin + "/display");
  assert.equal(decoded, invite);
  step("touch-review");
  await visit(jo, decoded);
  await viewport(jo, portrait);
  await press(jo, button("Not now"));
  await press(jo, button("Review invitation"));
  await viewport(jo, {width: portrait.height, height: portrait.width});
  await button("Accept invitation").waitFor();
  await viewport(jo, portrait);
  assert.deepEqual(actions, []);
  step("touch-accept");
  await press(jo, button("Accept invitation"));
  await status("Mosaic accepted");
  await status("Calendar unavailable");
  assert.equal(await button("Open Mosaic").count(), 0);
  step("touch-recover");
  await press(jo, button("Recover invitation"));
  await status("Calendar refused · already claimed");
  assert.equal(await button("Open Calendar").count(), 0);
  assert.deepEqual(actions, ["accept", "recover"]);
  step("touch-launch");
  await press(jo, button("Open Mosaic"));
  await jo.page.waitForURL(board);
  step("touch-paint");
  const blank = Array(432).fill(0);
  assert.deepEqual(await read(jo), blank);
  await paint(jo, 226, 8);
  await status("Board version 1");
  assert.deepEqual(await jo.page.evaluate(() => window.strokes), [[{at: 226, from: 0, to: 8}]]);
  assert.deepEqual(await read(jo), blank.with(226, 8));
});
