import assert from "node:assert/strict";
import {once} from "node:events";
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {extname} from "node:path";
import {portrait, press, reconnect, viewport, visit} from "./devices.mjs";
import {session} from "./session.mjs";

const root = new URL("../../out/home/", import.meta.url);
const types = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ttf": "font/ttf",
  ".wasm": "application/wasm", ".wgsl": "text/plain"};
const server = createServer(async (req, res) => {
  const file = new URL("." + req.url, root);
  if (file.pathname.endsWith("/")) file.pathname += "index.html";
  const type = types[extname(file.pathname)];
  const body = type && file.href.startsWith(root.href) && await readFile(file).catch(() => null);
  if (body) res.writeHead(200, {"Content-Type": type}).end(body);
  else res.writeHead(404).end();
});

const button = (client, name) => client.page.getByRole("button", {name, exact: true});
async function checkZoom(client, value) {
  const zoom = button(client, "Reset zoom to 100%");
  await zoom.filter({hasText: value + "%"}).waitFor();
  assert.equal(await zoom.innerText(), value + "%");
  client.record("canvas-zoom", {value});
}

server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const url = "http://127.0.0.1:" + server.address().port + "/";
  await session("home-without-hub", async (clients, step) => {
    const {ada, ben, jo} = clients;
    step("open-canvas");
    for (const client of Object.values(clients)) {
      await visit(client, url);
      await client.page.getByRole("application", {name: "Keld Home"}).waitFor();
      await client.page.getByRole("alert", {name: /Catalog unavailable/}).waitFor();
      await press(client, client.page.getByRole("link", {name: "Canvas"}));
      await client.page.getByRole("status").filter({hasText: "Hub unavailable"}).waitFor();
      await checkZoom(client, 100);
    }
    step("isolated-input");
    await viewport(jo, portrait);
    await press(jo, button(jo, "Zoom in"));
    await checkZoom(jo, 125);
    await press(ben, button(ben, "Zoom out"));
    await checkZoom(ben, 80);
    await checkZoom(ada, 100);
    step("rotate");
    await viewport(jo, {width: 844, height: 390});
    await checkZoom(jo, 125);
    await press(jo, button(jo, "Keyboard shortcuts"));
    await jo.page.getByRole("heading", {name: "Keys"}).waitFor();
    await viewport(jo, portrait);
    for (const [client, zoom] of [[jo, 1.25], [ben, 0.8]]) {
      await client.page.waitForFunction(z => JSON.parse(localStorage.getItem("keld.canvas"))?.view?.z === z, zoom);
    }
    step("reconnect");
    await reconnect(jo, async () => {
      await ben.page.reload();
      await checkZoom(ben, 80);
    });
    await checkZoom(jo, 125);
    await checkZoom(ada, 100);
  });
} finally {
  server.close();
}
