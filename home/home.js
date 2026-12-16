import {catalog, matching} from "./catalog.js";

const byId = id => document.getElementById(id);
const search = byId("search");
const refresh = byId("refresh");
const results = byId("results");
const inspector = byId("inspector");
const filters = byId("filters");
let rows = [], category = "All", current, online = false, available = false;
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
function openLink(item, label) {
  const a = el("a", "open", label);
  a.href = item.view;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.append(el("span", "arrow", "↗"));
  return a;
}
function icon(item) {
  const mark = el("span", "icon " + (item.icon === "dev" ? "dev" : "app"));
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = item.icon === "dev" ? ">_" : item.type === "Services" ? "::" : [...item.name.toUpperCase()].slice(0, 2).join("");
  return mark;
}
function detail(item) {
  inspector.replaceChildren();
  inspector.hidden = !item;
  if (!item) return;
  const visual = el("div", "visual");
  if (item.icon === "dev") {
    const illustration = el("img");
    illustration.src = "workstation.svg";
    illustration.alt = "";
    visual.append(illustration);
  } else visual.append(icon(item));
  const body = el("div", "details");
  body.append(el("div", "eyebrow", item.type === "Services" ? "Pinned service" : item.type + " app"),
    el("h2", "", item.name));
  if (item.description) body.append(el("p", "summary", item.description));
  const facts = el("dl");
  for (const [label, value] of [
    ["Access", item.access], ["Address", item.view && new URL(item.view).host],
    ["Instance", item.birth], ["Activation", item.activation], ["Endpoint", item.endpoint],
    ["Key", item.key],
  ]) {
    if (value) facts.append(el("dt", "", label), el("dd", "", value));
  }
  if (facts.childElementCount) body.append(facts);
  if (item.view) {
    const actions = el("div", "actions");
    const copy = button("Copy link", "copy", async () => {
      try { await navigator.clipboard.writeText(item.view); copy.textContent = "Copied"; }
      catch { copy.textContent = "Copy failed"; }
      setTimeout(() => { copy.textContent = "Copy link"; }, 1800);
    });
    actions.append(openLink(item, "Open " + item.name), copy);
    body.append(actions);
  } else {
    body.append(el("p", "explain", !item.birth ? "This service has not been provisioned." :
      item.remoteLocal ? "This address is local to the Hub machine." : "This service has no browser view."));
  }
  inspector.append(visual, body);
}
function select(item) {
  current = item.id;
  for (const row of results.querySelectorAll(".row")) row.setAttribute("aria-pressed", row.dataset.id === current);
  detail(item);
}
function render() {
  const visible = matching(rows, category, search.value);
  const items = [];
  for (const item of visible) {
    const row = button("", "row", () => {
      select(item);
      if (inspector.getBoundingClientRect().top > window.innerHeight * 0.6) {
        inspector.scrollIntoView({block: "start"});
      }
    });
    row.dataset.id = item.id;
    row.title = "Inspect " + item.name;
    const name = el("span", "name");
    name.append(el("strong", "", item.name), el("small", "", item.type === "Services"
      ? item.birth ? "Provisioned service" : "Available service" : item.type + " app"));
    const caret = el("span", "caret", "›");
    caret.setAttribute("aria-hidden", "true");
    row.append(icon(item), name, caret);
    items.push(row);
  }
  if (!items.length) {
    const text = !available ? "Cannot load the catalog." :
      !online && category !== "Linked" ? "The Hub could not be reached." :
      search.value.trim() ? "No apps match this search." : category === "Linked" ? "No linked apps." :
      category === "Services" ? "No pinned services." : "No apps installed on this Hub.";
    items.push(el("p", "empty", text));
  }
  results.replaceChildren(...items);
  const active = visible.find(item => item.id === current) || visible[0];
  if (active) select(active); else detail(null);
  for (const btn of filters.children) btn.setAttribute("aria-pressed", btn.dataset.category === category);
}
function tabs() {
  const buttons = [];
  for (const type of ["All", "Installed", "Linked", "Services"]) {
    const count = type === "All" ? rows.length : rows.filter(r => r.type === type).length;
    if (type === "Services" && !count && category !== type) continue;
    const btn = button(type, "tab", () => { category = type; render(); });
    btn.dataset.category = type;
    btn.append(el("span", "", online || (available && type === "Linked") ? String(count) : "–"));
    buttons.push(btn);
  }
  filters.replaceChildren(...buttons);
}
async function load() {
  if (refresh.disabled) return;
  refresh.disabled = true;
  byId("state").textContent = "Checking Hub";
  delete byId("state").dataset.live;
  const error = byId("error");
  try {
    const reply = await fetch("./catalog.json", {cache: "no-store", signal: AbortSignal.timeout(15000)});
    if (!reply.ok) throw new Error("Catalog unavailable");
    const data = await reply.json();
    rows = catalog(data, location);
    available = true;
    online = data.hub !== null;
  } catch {
    // Hide every old launch target when the inventory cannot be checked.
    rows = [];
    available = false;
    online = false;
  } finally {
    refresh.disabled = false;
  }
  error.hidden = online;
  error.textContent = online ? "" : available ? "Hub inventory unavailable. Refresh to check again." :
    "Catalog unavailable. Refresh to check again.";
  byId("state").dataset.live = online ? "yes" : "no";
  byId("state").textContent = online ? "Hub connected" : "Hub unavailable";
  byId("checked").textContent = "Last checked " + new Date().toLocaleTimeString();
  tabs();
  render();
}
search.addEventListener("input", render);
refresh.addEventListener("click", load);
document.addEventListener("keydown", event => {
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && event.target !== search) {
    event.preventDefault();
    search.focus();
  }
});
load();
