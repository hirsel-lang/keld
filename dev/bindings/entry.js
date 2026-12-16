import {mount} from "../web/dev.js";
import {profile} from "./profile.js";
import {connect, problem} from "./wire.js";
import {Dev} from "./lash.js";

const login = document.getElementById("login");
const workbench = document.getElementById("workbench");
const form = login.querySelector("form");
const submit = form.querySelector("button");
const chooser = document.getElementById("profile");
const status = document.getElementById("status");
document.getElementById("host").textContent = location.host;

let app;
let active;

async function open(data) {
  const {codebase, agent, compiler, project} = data;
  const wire = await connect(await import("../sdk/codebase/entries.js"), "codebase", codebase.url, codebase.token);
  let dev, manager, engine;
  try {
    manager = agent && await connect(await import("../sdk/agent/entries.js"), "main", agent.url, agent.token);
    engine = compiler && await connect(await import("../sdk/compiler/entries.js"), "main", compiler.url, compiler.token);
    const service = compiler?.access && {url: compiler.url, token: compiler.access};
    dev = new Dev(wire, codebase.sub, project, manager, codebase.url, agent?.access, engine, service);
    let timer;
    try {
      await Promise.race([
        dev.open(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(problem("unavailable", "The project did not finish loading.")), 10000);
        }),
      ]);
      return dev;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    if (dev) await dev.close();
    else await Promise.allSettled([engine?.close(), manager?.close(), wire.close()]);
    throw error;
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (submit.disabled || active) return;
  const file = chooser.files[0];
  chooser.value = "";
  submit.disabled = true;
  status.textContent = "Connecting…";
  try {
    if (!file || file.size > 32768) throw problem("invalid", "Choose a small JSON connection file.");
    const data = profile(await file.text(), location.origin);
    active = await open(data);
    workbench.hidden = false;
    app = mount(workbench, active);
    login.hidden = true;
    document.title = data.project + " · Hirsel Dev";
  } catch (error) {
    if (active) await active.close();
    active = undefined;
    workbench.hidden = true;
    status.textContent = typeof error.code === "string" && error instanceof Error
      ? error.message : "The workspace could not open. Check the addresses and issue a fresh file.";
  } finally {
    submit.disabled = false;
  }
});

window.addEventListener("pagehide", () => {
  app?.unmount();
  active?.close();
  app = active = undefined;
  form.reset();
  status.textContent = "";
  workbench.hidden = true;
  login.hidden = false;
  document.title = "Hirsel Dev";
});
