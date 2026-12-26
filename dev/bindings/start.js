// An application gets only its own connections. A private reverse proxy may
// supply a short-lived profile tied to the current signed-in browser. In a
// standalone install the user selects the operator's connection file.
import {endpoint, principal, problem} from "./wire.js";

const APP_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const IDENT = /^[A-Za-z0-9_-]{1,64}$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const RESERVED_APPS = new Set([
  "accounts", "agent", "conversation", "client", "codebase", "compiler", "agents", "inbox", "surface",
  "desktop", "dev", "distribution", "docs", "home", "hub", "loops",
  "keld", "os", "session", "tests", "tools",
]);

const CORE_VIEWS = new Map([
  ["accounts", {
    app: "accounts",
    services: new Map([["accounts", new Set(["owner", "viewer"])]]),
    fields: ["providerReady", "conversationView"],
    links: ["home", "conversationView"],
  }],
  ["inbox", {
    app: "inbox",
    services: new Map([["codebase", new Set(["reader:dev"])]]),
    fields: ["project", "surfaceView"],
    links: ["home", "surfaceView"],
  }],
  ["surface", {
    app: "surface",
    services: new Map([["codebase", new Set(["reader:dev", "owner"])]]),
    fields: ["project", "conversationView"],
    links: ["home", "conversationView"],
  }],
  ["conversation", {
    app: "conversation",
    services: new Map([["agent", new Set(["personal"])], ["accounts", new Set(["viewer"])]]),
    fields: ["project", "accountsView", "surfaceView", "forkReady"],
    links: ["home", "accountsView", "surfaceView"],
  }],
]);

const isRecord = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function trustedOrigin(u) {
  return u.protocol === "https:" || (u.protocol === "http:" &&
    (LOOPBACK.has(u.hostname) || u.hostname.endsWith(".localhost")));
}

function browserOrigin(raw) {
  let u;
  try { u = new URL(raw); }
  catch { throw problem("forbidden", "This connection belongs to another app or address."); }
  if (typeof raw !== "string" || raw === "null" || /[?#\s\\]/.test(raw) || u.port === "0" ||
      u.username || u.password || u.search || u.hash || u.pathname !== "/" || u.origin !== raw ||
      !trustedOrigin(u)) {
    throw problem("forbidden", "This connection belongs to another app or address.");
  }
  return u;
}

function resolveView(descriptor, {requireLoad = false} = {}) {
  const reject = () => problem(
    requireLoad ? "invalid" : "forbidden",
    requireLoad ? "No application selected." : "This connection belongs to another app or address.",
  );
  if (typeof descriptor === "string") {
    const core = CORE_VIEWS.get(descriptor);
    if (!core || requireLoad) throw reject();
    return core;
  }
  if (!isRecord(descriptor) || !Object.hasOwn(descriptor, "app") || typeof descriptor.app !== "string") {
    throw reject();
  }
  const keys = Object.keys(descriptor);
  const hasLoad = Object.hasOwn(descriptor, "load");
  if ((requireLoad && typeof descriptor.load !== "function") ||
      (hasLoad && typeof descriptor.load !== "function")) {
    throw reject();
  }
  const core = CORE_VIEWS.get(descriptor.app);
  if (core) {
    if (keys.some(key => key !== "app" && key !== "load")) throw reject();
    return {...core, load: descriptor.load};
  }
  if (!Object.hasOwn(descriptor, "subject") || typeof descriptor.subject !== "string" ||
      keys.some(key => key !== "app" && key !== "subject" && key !== "load") ||
      !APP_ID.test(descriptor.app) || RESERVED_APPS.has(descriptor.app) ||
      descriptor.app.endsWith("-place") || descriptor.app.endsWith("-program") ||
      !IDENT.test(descriptor.subject)) {
    throw reject();
  }
  return {
    app: descriptor.app,
    services: new Map([[descriptor.app, new Set([descriptor.subject])]]),
    fields: [],
    links: ["home"],
    load: descriptor.load,
  };
}

function viewLink(raw) {
  let u;
  try { u = new URL(raw); }
  catch { throw problem("forbidden", "Choose a connection file with trusted application links."); }
  if (typeof raw !== "string" || /[?#\s\\]/.test(raw) || u.port === "0" || u.username || u.password || u.search || u.hash || u.pathname !== "/" ||
      !trustedOrigin(u)) {
    throw problem("forbidden", "Choose a connection file with trusted application links.");
  }
  return u.origin + "/";
}

export function connections(input, view, origin) {
  const spec = resolveView(view);
  const page = browserOrigin(origin);
  const wants = [...spec.services.keys()];
  const allowed = new Set(["app", "version", "browser", "home", ...wants, ...spec.fields]);
  if (!isRecord(input) || input.app !== spec.app || input.browser !== page.origin ||
      input.version !== 1 || Object.keys(input).some(field => !allowed.has(field))) {
    throw problem("forbidden", "This connection belongs to another app or address.");
  }
  const uses = new Set([page.host]);
  const parts = {};
  for (const [audience, subjects] of spec.services) {
    const entry = Object.hasOwn(input, audience) ? input[audience] : null;
    if (!isRecord(entry) || Object.keys(entry).some(field => field !== "url" && field !== "token")) {
      throw problem("forbidden", "This service or permission is outside the app.");
    }
    const url = endpoint(entry.url);
    const token = entry.token;
    const sub = principal(token, audience);
    const parsed = new URL(url);
    if (uses.has(parsed.host) || parsed.pathname !== "/hirsel" || !subjects.has(sub)) {
      throw problem("forbidden", "This service or permission is outside the app.");
    }
    uses.add(parsed.host);
    parts[audience] = {url, token, sub};
  }
  const links = {};
  for (const key of spec.links) {
    if (!Object.hasOwn(input, key) || input[key] == null) continue;
    const link = viewLink(input[key]);
    const host = new URL(link).host;
    if (uses.has(host)) throw problem("forbidden", "Each app needs a separate address.");
    uses.add(host);
    links[key] = link;
  }
  if (spec.services.has("codebase") || Object.hasOwn(input, "project")) {
    if (typeof input.project !== "string" || !input.project.trim()) {
      throw problem("forbidden", "Choose a connection file for a named project.");
    }
    links.project = input.project;
  }
  if (spec.app === "conversation") {
    if (Object.hasOwn(input, "forkReady") && typeof input.forkReady !== "boolean") {
      throw problem("forbidden", "Expected a confirmed fork setting for Conversation.");
    }
    links.forkReady = input.forkReady === true;
  }
  if (spec.app === "accounts" && Object.hasOwn(input, "providerReady") && typeof input.providerReady !== "boolean") {
    throw problem("forbidden", "Expected a confirmed provider setting for Accounts.");
  }
  return {...links, ...parts, providerReady: spec.app === "accounts" && input.providerReady === true};
}

async function personal(view) {
  const spec = resolveView(view);
  const response = await fetch("./session.json", {
    cache: "no-store", mode: "same-origin", redirect: "error", headers: {"X-Keld-App": spec.app},
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw problem("forbidden", "Sign in on your personal network and reopen the app.");
  return connections(await response.json(), view, location.origin);
}

export function renewable(profile, view, load) {
  const spec = resolveView(view);
  let pending;
  const refresh = () => {
    pending ??= load(spec.app).finally(() => { pending = undefined; });
    return pending;
  };
  return Object.fromEntries(Object.entries(profile).map(([name, part]) => {
    if (!spec.services.has(name)) return [name, part];
    let first = part.token;
    return [name, {...part, token: async () => {
      if (first) {
        const token = first;
        first = undefined;
        return token;
      }
      const next = await refresh();
      for (const audience of spec.services.keys()) {
        if (next?.[audience]?.url !== profile[audience].url || next?.[audience]?.sub !== profile[audience].sub ||
            typeof next?.[audience]?.token !== "string") {
          throw problem("forbidden", "The signed-in account or service has changed. Reopen this app.");
        }
      }
      if (profile.project !== next.project) throw problem("forbidden", "The project has changed.");
      if (profile.forkReady !== next.forkReady) throw problem("forbidden", "Fork availability changed. Reopen Conversation.");
      if (profile.providerReady !== next.providerReady) throw problem("forbidden", "Provider availability changed. Reopen Accounts.");
      return next[name].token;
    }}];
  }));
}

async function loadView() {
  const mod = await import("./view.js");
  return mod?.view;
}

export async function start(mount, register = loadView) {
  const root = document.querySelector("#app");
  let raw, spec;
  try {
    raw = await register();
    spec = resolveView(raw, {requireLoad: true});
  } catch {
    throw problem("invalid", "No application selected.");
  }
  const {app, personal: automatic} = document.documentElement.dataset;
  if (app !== spec.app) throw problem("invalid", "No application selected.");
  let active;
  const open = async source => {
    const loaded = await spec.load();
    const expected = [...spec.services.keys()];
    if (!isRecord(loaded) || Object.keys(loaded).length !== expected.length ||
        expected.some(name => !Object.hasOwn(loaded, name) || !loaded[name])) {
      throw problem("invalid", "This application bundle does not match its registered services.");
    }
    const sdk = Object.fromEntries(expected.map(name => [name, loaded[name]]));
    const profile = automatic === "true" ? renewable(source, raw, () => personal(raw)) : source;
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
    try { await open(await personal(raw)); }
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
      const source = connections(JSON.parse(await file.text()), raw, location.origin);
      await open(source);
    } catch (e) {
      root.replaceChildren(sheet);
      showError(e);
    } finally { picker.disabled = false; }
  });
  root.replaceChildren(sheet);
}
