// An application gets only its own connections. A private reverse proxy may
// supply a short-lived profile tied to the current signed-in browser. In a
// standalone install the user selects the operator's connection file.
import {endpoint, principal, problem} from "./wire.js";

const services = new Map([
  ["accounts", ["accounts"]],
  ["agents", ["agent", "accounts"]],
  ["mosaic", ["mosaic"]],
]);

function view(raw) {
  let u;
  try { u = new URL(raw); }
  catch { throw problem("forbidden", "Choose a connection file with trusted application links."); }
  if (typeof raw !== "string" || /[?#\s\\]/.test(raw) || u.port === "0" || u.username || u.password || u.search || u.hash || u.pathname !== "/" ||
      (u.protocol !== "https:" && !(u.protocol === "http:" &&
        (["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.hostname.endsWith(".localhost"))))) {
    throw problem("forbidden", "Choose a connection file with trusted application links.");
  }
  return u.origin + "/";
}

export function connections(input, app, origin) {
  const wants = services.get(app);
  const allowed = ["app", "version", "browser", "home", ...(wants ?? []),
    ...(app === "agents" ? ["project", "accountsView", "devView", "forkReady"] : []),
    ...(app === "accounts" ? ["providerReady", "agentsView"] : [])];
  if (!wants || !input || input.app !== app || input.browser !== origin || origin === "null" ||
      input.version !== 1 || Object.keys(input).some(field => !allowed.includes(field))) {
    throw problem("forbidden", "This connection belongs to another app or address.");
  }
  const uses = new Set([new URL(origin).host]);
  const parts = {};
  for (const audience of wants) {
    const url = endpoint(input[audience]?.url);
    const token = input[audience]?.token;
    const sub = principal(token, audience);
    const host = new URL(url).host;
    if (uses.has(host) || new URL(url).pathname !== "/hirsel" ||
        Object.keys(input[audience]).some(field => !["url", "token"].includes(field)) ||
        (audience === "agent" && sub !== "personal") ||
        (audience === "accounts" && sub !== "viewer" && !(app === "accounts" && sub === "owner")) ||
        (audience === "mosaic" && sub !== "artist")) {
      throw problem("forbidden", "This service or permission is outside the app.");
    }
    uses.add(host);
    parts[audience] = {url, token, sub};
  }
  const links = {};
  for (const key of ["home", "accountsView", "agentsView", "devView"]) {
    if (input[key] == null) continue;
    const link = view(input[key]);
    if (uses.has(new URL(link).host)) throw problem("forbidden", "Each app needs a separate address.");
    uses.add(new URL(link).host);
    links[key] = link;
  }
  if (typeof input.project === "string" && input.project.trim() && app === "agents") {
    links.project = input.project;
  }
  if (app === "agents") {
    if ("forkReady" in input && typeof input.forkReady !== "boolean") {
      throw problem("forbidden", "Expected a confirmed fork setting for Agents.");
    }
    links.forkReady = input.forkReady === true;
  }
  return {...links, ...parts, providerReady: app === "accounts" && input.providerReady === true};
}

async function personal(app) {
  const response = await fetch("./session.json", {
    cache: "no-store", mode: "same-origin", redirect: "error", headers: {"X-Hirsel-App": app},
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw problem("forbidden", "Sign in on your personal network and reopen the app.");
  return connections(await response.json(), app, location.origin);
}

export function renewable(profile, app, load) {
  let pending;
  const refresh = () => {
    pending ??= load(app).finally(() => { pending = undefined; });
    return pending;
  };
  return Object.fromEntries(Object.entries(profile).map(([name, part]) => {
    if (!services.get(app).includes(name)) return [name, part];
    let first = part.token;
    return [name, {...part, token: async () => {
      if (first) {
        const token = first;
        first = undefined;
        return token;
      }
      const next = await refresh();
      for (const audience of services.get(app)) {
        if (next[audience]?.url !== profile[audience].url || next[audience]?.sub !== profile[audience].sub) {
          throw problem("forbidden", "The signed-in account or service has changed. Reopen this app.");
        }
      }
      if (profile.project !== next.project) throw problem("forbidden", "The project has changed.");
      if (profile.forkReady !== next.forkReady) throw problem("forbidden", "Fork availability changed. Reopen Agents.");
      return next[name].token;
    }}];
  }));
}

export async function start(mount) {
  const root = document.querySelector("#app");
  const {app, personal: automatic} = document.documentElement.dataset;
  if (!services.has(app)) throw problem("invalid", "No application selected.");
  let active;
  const open = async source => {
    const sdk = {};
    for (const name of services.get(app)) sdk[name] = await import("../sdk/" + name + "/entries.js");
    const profile = automatic === "true" ? renewable(source, app, personal) : source;
    root.replaceChildren();
    active = await mount(root, profile, sdk);
  };
  const error = document.createElement("p");
  error.setAttribute("role", "status");
  const showError = cause => {
    error.textContent = cause instanceof Error && typeof cause.code === "string" ? cause.message :
      "Unable to open the app. Check your connection and try again.";
    if (!error.isConnected) root.prepend(error);
  };
  window.addEventListener("pagehide", event => {
    if (!event.persisted) {
      void active?.unmount?.();
      active = undefined;
      root.replaceChildren();
    }
  });
  if (automatic === "true") {
    error.textContent = "Connecting…";
    root.replaceChildren(error);
    try { await open(await personal(app)); }
    catch (e) { showError(e); }
    return;
  }
  const sheet = document.createElement("article");
  const label = document.createElement("label");
  const picker = document.createElement("input");
  label.textContent = "Choose the connection file for this app";
  picker.type = "file";
  picker.accept = "application/json,.json";
  picker.autocomplete = "off";
  label.append(document.createElement("br"), picker);
  sheet.append(label, error);
  picker.addEventListener("change", async () => {
    const file = picker.files[0];
    picker.value = "";
    picker.disabled = true;
    try {
      if (!file || file.size > 32768) throw problem("invalid", "Choose a small JSON connection file.");
      const source = connections(JSON.parse(await file.text()), app, location.origin);
      await open(source);
    } catch (e) {
      root.replaceChildren(sheet);
      showError(e);
    } finally { picker.disabled = false; }
  });
  root.replaceChildren(sheet);
}
