import * as sdk from "./sdk/index.js";
import {mountHirselApp} from "./ui_host_web/web/host.js";
import {unwrapOutcome} from "./ui_host_web/web/outcome.js";

const asset = path => new URL(path, import.meta.url).href;

function address(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid address");
  return raw;
}

export async function mount(canvas, client) {
  const startup = document.getElementById("startup");
  const a11yRoot = document.getElementById("semantics");
  let limits, app, snapshot, stop;
  let revision = 0;
  let closed = false;
  const call = (name, ...args) => unwrapOutcome(name, app.web[name](...args, limits));

  function update(value) {
    if (closed) return;
    revision++;
    try {
      if (value.url) address(value.url);
      for (const row of value.entries) if (row.launch) address(row.launch);
      call("receive", value);
      snapshot = value;
    } catch {
      call("unavailable", Boolean(client));
    }
    app.schedule();
  }

  async function request(method) {
    const current = ++revision;
    try {
      const result = await client[method](snapshot);
      if (current === revision) update(result);
    } catch {
      if (current === revision) update(null);
    }
  }

  function afterStep(web) {
    const [action, height] = unwrapOutcome("next_action", web.next_action(limits));
    canvas.style.minHeight = Math.ceil(height) + "px";
    if (action.tag === "Accept") void request("accept");
    if (action.tag === "Recover") void request(snapshot ? "recover" : "read");
    if (action.tag === "OpenApp") location.assign(address(action.value));
  }

  // Let the document scroll the whole canvas when the invitation exceeds the viewport.
  canvas.addEventListener("wheel", event => event.stopImmediatePropagation(), {passive: true});
  app = await mountHirselApp({
    canvas, a11yRoot, sdkModule: sdk,
    shaderBaseUrl: asset("ui_host_web/web/shaders"),
    wasmUrl: asset("sdk/compute.wasm"),
    fonts: ["Geist-Regular.ttf", "Geist-SemiBold.ttf"].map(name => asset("fonts/" + name)),
    setup(web, given) {
      limits = given;
      return client ? web.next_action(limits) : web.unavailable(false, limits);
    },
    afterStep,
    onStatus(message) {
      if (message.includes(" quads ")) startup.hidden = true;
      if (message.startsWith("Stopped:")) startup.hidden = false;
    },
  });
  if (!client) return;
  const offline = () => update(null);
  window.addEventListener("offline", offline);
  window.addEventListener("pagehide", event => {
    offline();
    if (event.persisted) return;
    closed = true;
    window.removeEventListener("offline", offline);
    stop?.();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) void request("read");
  });
  void request("read");
  stop = client.watch?.(update, offline);
}
