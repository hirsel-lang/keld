import {catalog, matching, unavailableReason} from "./catalog.js";
import {kindOf} from "./canvas/model.js";

const byId = id => document.getElementById(id);
const search = byId("search");
const refresh = byId("refresh");
const refreshMark = byId("refresh-mark");
const results = byId("results");
const filters = byId("filters");
const expanded = new Set();
let rows = [], category = "All", previous, online = false, available = false;
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label, style, onClick) {
  const node = el("button", style, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}
const glyphs = {dev: ">_", conversation: "✳", inbox: "↳", surface: "◫", accounts: "◎", loops: "♫", mosaic: "▦", service: "::"};
function mark(item, kind) {
  const node = el("span", "mark", glyphs[kind] ?? [...item.name.replace(/^0x/, "")][0]?.toUpperCase() ?? "·");
  node.dataset.kind = kind;
  node.setAttribute("aria-hidden", "true");
  return node;
}
function status(item) {
  if (item.recovery) return item.access + " · " + item.recovery;
  if (item.type === "Linked") return item.access || "Linked";
  if (!item.birth) return "Not provisioned";
  if (item.remoteLocal) return "Local to the Hub machine";
  return item.type === "Installed" ? "Site access unavailable" : "No browser view";
}
function destinations(choices, id) {
  const group = el("div", "destinations");
  const preview = el("div", "preview");
  preview.id = id;
  preview.hidden = true;
  preview.setAttribute("aria-live", "polite");
  const controls = choices.map(choice => {
    const control = button(choice.label, "pill", () => {
      const open = control.getAttribute("aria-expanded") !== "true";
      for (const other of controls) other.setAttribute("aria-expanded", String(open && other === control));
      preview.hidden = !open;
      preview.replaceChildren();
      if (!open) return;
      const launch = el("a", "pill", "Continue ↗");
      launch.href = choice.href;
      launch.target = "_blank";
      launch.rel = "noopener noreferrer";
      launch.setAttribute("aria-label", "Continue · " + choice.title);
      preview.append(el("strong", "", choice.title), el("p", "", choice.detail), launch);
    });
    control.setAttribute("aria-expanded", "false");
    control.setAttribute("aria-controls", id);
    return control;
  });
  group.append(...controls, preview);
  return group;
}
function details(item, id) {
  const panel = el("div", "details");
  panel.id = id;
  panel.hidden = !expanded.has(item.id);
  if (item.description) panel.append(el("p", "", item.description));
  if (!item.view) panel.append(el("p", "", unavailableReason(item)));
  const facts = el("dl");
  for (const [label, value] of [
    ["View revision", item.revision], ["Accepted source", item.acceptedSource],
    ["Running release", item.release], ["Requested release", item.target], ["Operation", item.operation],
    ["Address", item.view && new URL(item.view).host], ["Instance", item.birth],
    ["Activation", item.activation], ["Endpoint", item.endpoint], ["Key", item.key],
  ]) {
    if (value) facts.append(el("dt", "", label), el("dd", "", value));
  }
  if (facts.childElementCount) panel.append(facts);
  if (item.recovery) panel.append(button("Check running release", "pill", () => load()));
  if (item.choices?.length) panel.append(destinations(item.choices, id + "-choice"));
  if (item.view) {
    const copy = button("Copy link", "copy", async () => {
      try { await navigator.clipboard.writeText(item.view); copy.textContent = "Copied"; }
      catch { copy.textContent = "Copy failed"; }
      setTimeout(() => { copy.textContent = "Copy link"; }, 1800);
    });
    panel.append(copy);
  }
  return panel;
}
function entry(item, index) {
  const kind = kindOf(item);
  const li = el("li", "item");
  li.dataset.id = item.id;
  const head = el("div", "head");
  const name = item.view ? el("a", "go", item.name) : el("span", "name", item.name);
  if (item.view) {
    name.href = item.view;
    name.target = "_blank";
    name.rel = "noopener noreferrer";
    name.title = "Open in a new tab";
  }
  const text = el("div", "text");
  text.append(name, el("span", "status", status(item)));
  const panel = details(item, "details-" + index);
  const more = button("", item.view ? "more" : "more go", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
    if (open) expanded.add(item.id); else expanded.delete(item.id);
  });
  more.setAttribute("aria-expanded", String(!panel.hidden));
  more.setAttribute("aria-controls", panel.id);
  more.setAttribute("aria-label", "Details for " + item.name);
  more.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';
  if (item.view) {
    const arrow = el("span", "arrow", "↗");
    arrow.setAttribute("aria-hidden", "true");
    name.append(arrow);
  }
  head.append(mark(item, kind), text, more);
  li.append(head, panel);
  return li;
}
function empty() {
  // A failed read already shows its alert above the list.
  if (search.value.trim()) return [el("p", "empty", "No apps match this search.")];
  return online ? [el("p", "empty", "No apps installed on this Hub.")] : [];
}
function render() {
  // A search typed during startup applies as soon as the first result arrives.
  if (previous === undefined) return;
  const visible = matching(rows, category, search.value);
  const focused = document.activeElement?.closest?.("#results .item");
  const focusRole = focused && ["copy", "more", "go"].find(role => document.activeElement.classList.contains(role));
  if (visible.length) {
    const list = el("ul", "apps");
    list.append(...visible.map(entry));
    results.replaceChildren(list);
  } else results.replaceChildren(...empty());
  if (focused) {
    const again = [...results.querySelectorAll(".item")].find(node => node.dataset.id === focused.dataset.id);
    (again?.querySelector("." + (focusRole || "more")) ?? search).focus();
  }
  for (const btn of filters.children) btn.setAttribute("aria-pressed", btn.dataset.category === category);
}
function tabs() {
  const counts = new Map(["Installed", "Linked", "Services"].map(type => [type, rows.filter(r => r.type === type).length]));
  const present = [...counts].filter(([, count]) => count);
  filters.hidden = present.length < 2;
  if (filters.hidden || !counts.get(category)) category = "All";
  filters.replaceChildren(...(filters.hidden ? [] : [["All", rows.length], ...present]).map(([type, count]) => {
    const btn = button(type, "pill", () => { category = type; render(); });
    btn.dataset.category = type;
    btn.append(el("span", "", String(count)));
    return btn;
  }));
}
const targets = () => [...results.querySelectorAll(".head .go")];
document.addEventListener("keydown", event => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" || event.altKey || event.ctrlKey || event.metaKey) return;
  const list = targets();
  const at = list.indexOf(document.activeElement);
  if (document.activeElement === search && event.key === "ArrowDown" && list.length) {
    event.preventDefault();
    list[0].focus();
  } else if (at >= 0) {
    event.preventDefault();
    const next = at + (event.key === "ArrowDown" ? 1 : -1);
    (next < 0 ? search : list[Math.min(next, list.length - 1)]).focus();
  }
});
search.addEventListener("keydown", event => {
  if (event.key === "Enter" && targets().length) targets()[0].focus();
});

const session = byId("session");
const connection = byId("connection");
const identity = byId("identity");
function toggleSession(open) {
  connection.hidden = !open;
  identity.setAttribute("aria-expanded", String(open));
}
identity.addEventListener("click", () => toggleSession(connection.hidden));
document.addEventListener("click", event => {
  if (!session.contains(event.target)) toggleSession(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !connection.hidden) {
    toggleSession(false);
    identity.focus();
  }
});
function signedIn(info) {
  session.hidden = !info || typeof info.label !== "string" || typeof info.method !== "string";
  byId("access").textContent = session.hidden ? "" : info.label;
  byId("principal").textContent = session.hidden ? "" : info.name;
  byId("method").textContent = session.hidden ? "" : info.method;
  const accounts = byId("accounts");
  const account = rows.find(item => item.view && item.icon === "accounts" && item.type === "Linked");
  accounts.hidden = !account;
  if (account) accounts.href = account.view;
  else accounts.removeAttribute("href");
  if (session.hidden) toggleSession(false);
}

async function load(quiet = false) {
  if (refresh.disabled) return;
  refresh.disabled = true;
  // The first read already shows the large monogram. A manual check that is still waiting shows the small one.
  const waiting = quiet || previous === undefined ? undefined : setTimeout(() => { refreshMark.hidden = false; }, 350);
  if (!quiet) {
    byId("state").textContent = "Checking Hub";
    delete byId("state").dataset.live;
  }
  let info;
  const error = byId("error");
  try {
    const reply = await fetch("./catalog.json", {cache: "no-store", signal: AbortSignal.timeout(15000)});
    if (!reply.ok) throw new Error("Catalog unavailable");
    const data = await reply.json();
    rows = catalog(data, location);
    info = data.session;
    available = true;
    online = data.hub !== null;
  } catch {
    // Hide every old launch target when the inventory cannot be checked.
    rows = [];
    available = false;
    online = false;
  } finally {
    refresh.disabled = false;
    clearTimeout(waiting);
    refreshMark.hidden = true;
  }
  error.hidden = online;
  error.textContent = online ? "" : available ? "Hub inventory unavailable. Refresh to check again." :
    "Catalog unavailable. Refresh to check again.";
  byId("state").dataset.live = online ? "yes" : "no";
  byId("state").textContent = online ? "Hub connected" : "Hub unavailable";
  byId("checked").textContent = "Last checked " + new Date().toLocaleTimeString();
  const fingerprint = JSON.stringify([rows, info, online, available]);
  if (previous !== fingerprint) {
    previous = fingerprint;
    signedIn(info);
    tabs();
    render();
  }
}
search.addEventListener("input", render);
refresh.addEventListener("click", () => load());
function sync() {
  if (!document.hidden) load(true);
}
document.addEventListener("visibilitychange", sync);
window.addEventListener("focus", sync);
window.addEventListener("pageshow", event => { if (event.persisted) sync(); });
const updates = window.setInterval(sync, 30000);
window.addEventListener("pagehide", event => {
  if (!event.persisted) window.clearInterval(updates);
});
document.addEventListener("keydown", event => {
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && event.target !== search) {
    event.preventDefault();
    search.focus();
  }
});
load();
