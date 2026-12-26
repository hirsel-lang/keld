import * as sdk from "./sdk/index.js";
import {mountHirselApp} from "./web/host.js";
import {unwrapOutcome} from "./web/outcome.js";
import {inventory} from "./inventory.js";

const scheme = matchMedia("(prefers-color-scheme: dark)");
let limits, pending, feedback;
const app = await mountHirselApp({
  canvas: document.querySelector("canvas"),
  a11yRoot: document.getElementById("semantics"),
  imeInput: document.getElementById("ime"),
  sdkModule: sdk,
  wasmUrl: "./sdk/compute.wasm",
  shaderBaseUrl: "./web/shaders",
  fonts: ["./fonts/Geist-Regular.ttf", "./fonts/archivo-black-latin.ttf"],
  setup(web, budget) {
    limits = budget;
    return web.scheme(scheme.matches, limits);
  },
  afterStep(web) {
    const action = unwrapOutcome("request", web.request(limits));
    switch (action.tag) {
      case "Fetch": refresh(); break;
      case "Clipboard": copyLink(...action.values); break;
      case "Navigate":
        if (action.value === "./canvas/") location.assign(action.value);
        else window.open(action.value, "_blank", "noopener,noreferrer");
        break;
    }
  },
});

function update(name, ...args) {
  unwrapOutcome(name, app.web[name](...args, limits));
  app.schedule();
}

async function copyLink(id, url) {
  clearTimeout(feedback);
  let result;
  try {
    await navigator.clipboard.writeText(url);
    result = "Copied";
  } catch {
    result = "Copy failed";
  }
  update("copied", id, result);
  feedback = setTimeout(() => update("copied", id, ""), 1800);
}

async function refresh() {
  if (pending) return;
  pending = true;
  try {
    const response = await fetch("./catalog.json", {cache: "no-store", signal: AbortSignal.timeout(15000)});
    const data = response.ok ? await response.json() : null;
    update("receive", inventory(data, location), new Date().toLocaleTimeString());
  } catch {
    update("receive", inventory(null, location), new Date().toLocaleTimeString());
  } finally {
    pending = false;
  }
}

function sync() {
  if (!document.hidden) refresh();
}
scheme.addEventListener("change", () => update("scheme", scheme.matches));
document.addEventListener("visibilitychange", sync);
window.addEventListener("focus", sync);
window.addEventListener("pageshow", event => { if (event.persisted) sync(); });
const updates = setInterval(sync, 30000);
window.addEventListener("pagehide", event => {
  if (!event.persisted) clearInterval(updates);
});
refresh();
