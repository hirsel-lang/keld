// One key signs a person in on every page. The Hub says what the key opens and
// where each app is, and the page then connects to that app with the same key.
import {connect, encoder} from "./wire.js";

const STORED = "keld.key";
const PATH = "/hirsel";

export const pages = {
  home: "/", conversation: "/conversation/", inbox: "/inbox/", surface: "/surface/",
  accounts: "/accounts/", mosaic: "/mosaic/", loops: "/loops/",
};

function remembered() {
  try { return localStorage.getItem(STORED); } catch { return null; }
}

function remember(key) {
  try {
    if (key) localStorage.setItem(STORED, key);
    else localStorage.removeItem(STORED);
  } catch { /* the key then lasts until the page closes */ }
}

// `mosaic/paint` reads as `paint`.
export const entryName = path => path.slice(path.lastIndexOf("/") + 1);
const text = bytes => new TextDecoder().decode(bytes);
const socket = (host, path) => (location.protocol === "https:" ? "wss://" : "ws://") + host + path;

export class Keld {
  constructor(key, hub, {name, rights}, connecting = connect) {
    this.key = key;
    this.hub = hub;
    this.name = name;
    this.rights = rights;
    this.connecting = connecting;
  }

  get owner() { return this.rights.tag === "Everything"; }

  // Whether this key opens an entry, such as `paint` for `mosaic/paint`. The app
  // still decides what the entry does for this key.
  opens(app, entry) {
    if (this.owner) return true;
    return this.rights.value.some(row => text(row.app) === app &&
      row.entries.some(path => entryName(path) === entry));
  }

  async open(app) {
    const {host, path, describe} = await this.hub.call("open_app", encoder.encode(app));
    return this.connecting(socket(host + (location.port && ":" + location.port), path), describe, this.key, true);
  }

  // Apps and services this key could use now.
  async apps() {
    if (!this.owner) return this.rights.value.map(({app, entries}) => ({name: text(app), entries}));
    const {apps, services} = await this.hub.call("catalog");
    return [...apps.map(({key}) => ({name: text(key)})),
      ...services.filter(({reach}) => reach.tag === "Some").map(({name}) => ({name}))];
  }

  // The names of every entry an app has.
  async entries(app) {
    const {describe} = await this.hub.call("open_app", encoder.encode(app));
    const {decodeDescribe} = await import("../sdk/client/dynamic.js");
    return decodeDescribe(describe).stubs.map(({key}) => key);
  }

  // Makes a key in this page. The Hub gets only its hash.
  async give(name, rights) {
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/[+/=]/g, "");
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(key)));
    await this.hub.call("give", {name, hash, rights});
    return key;
  }

  async has(app) { return (await this.apps()).some(({name}) => name === app); }

  signOut() {
    remember(null);
    location.assign(pages.home);
  }

  close() { return this.hub.close(); }
}

async function enter(key) {
  const response = await fetch(new URL("../sdk/hub.bin", import.meta.url));
  if (!response.ok) throw new Error("The Hub's description is missing.");
  const describe = new Uint8Array(await response.arrayBuffer());
  const hub = await connect(socket(location.host, PATH), describe, key);
  try { return new Keld(key, hub, await hub.call("mine")); }
  catch (error) {
    await hub.close();
    throw error;
  }
}

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function ask(root, title, reason) {
  return new Promise(resolve => {
    const field = element("input", {type: "password", name: "key", required: true, autocomplete: "current-password", spellcheck: false});
    const form = element("form", {},
      element("h1", {textContent: title}),
      element("label", {}, "Your key", field),
      element("p", {role: "alert", textContent: reason}),
      element("button", {textContent: "Open"}));
    form.addEventListener("submit", event => {
      event.preventDefault();
      const key = field.value.trim();
      if (key) resolve(key);
    });
    root.replaceChildren(form);
    field.focus();
  });
}

function broken(root, title, error) {
  root.replaceChildren(element("form", {},
    element("h1", {textContent: title}),
    element("p", {role: "alert", textContent: error?.code ? error.message : "The page could not open. Try again."}),
    element("button", {textContent: "Try again"}),
    element("a", {href: pages.home, textContent: "Home"})));
}

export async function page(title, mount) {
  const root = document.querySelector("#app");
  let key = remembered(), reason = "", keld, view;
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    void view?.unmount?.();
    void keld?.close();
    root.replaceChildren();
  });
  try {
    while (!keld) {
      key ||= await ask(root, title, reason);
      root.replaceChildren(element("p", {role: "status", textContent: "Connecting…"}));
      try { keld = await enter(key); }
      catch (error) {
        if (error.code !== "forbidden") throw error;
        remember(null);
        key = null;
        reason = "This key opens nothing here. Check it, or ask for a new one.";
      }
    }
    remember(key);
    root.replaceChildren();
    view = await mount(root, keld);
  } catch (error) {
    console.error(error);
    broken(root, title, error);
  }
}
