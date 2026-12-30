import {page, pages} from "./lib/keld.js";
import {actions, browser, button, caption, card, field, heading, link, stack, text} from "./lib/ui.js";
import {encoder} from "./lib/wire.js";

const VIEWS = {
  agents: ["Conversation", pages.conversation], codebase: ["Surface", pages.surface],
  accounts: ["Accounts", pages.accounts], mosaic: ["Mosaic", pages.mosaic],
};
const title = name => name[0].toUpperCase() + name.slice(1);
const count = (n, one) => n + " " + (n === 1 ? one : one.replace(/y$/, "ie") + "s");

function rightsText(rights) {
  if (rights.tag === "Everything") return "Opens everything";
  return rights.value.map(({app, entries}) => title(new TextDecoder().decode(app)) + ": " + entries.join(", ")).join("\n");
}

export async function mount(root, keld, {ui = browser(root, "Home")} = {}) {
  let apps = [], keys = [], status = "Reading your apps…", alert = "", focus, closed = false;
  let making, made, dropping, busy = false;

  function appCard({name, entries}) {
    const [label, href] = VIEWS[name] ?? [];
    return card(title(name), text(title(name), "Subheading"),
      entries && caption(count(entries.length, "entry")),
      href ? link("Open " + label, href) : caption("No page. Ask the Hub for this app’s connection details."),
      name === "codebase" && link("Open Inbox", pages.inbox));
  }

  function nameError(name) {
    return name === keld.name ? "You’re using this key. Choose another name so you can stay signed in." : "";
  }

  function maker() {
    if (!making) return actions(button("New key…", start, {kind: "Primary", disabled: busy}));
    const {name, everything, choices} = making;
    const chosen = [...choices.values()].some(set => set.size);
    const clean = name.trim();
    const problem = nameError(clean);
    const ready = clean && !problem && (everything || chosen) && !busy;
    return card("New key",
      text("New key", "Subheading"),
      field("Key name", name, value => { making.name = value; draw(); }, {text: "Who or what it is for", disabled: busy}),
      problem ? text(problem, "Alert")
        : keys.some(key => key.name === clean) && text(clean + " already has a key. This replaces it.", "Alert"),
      button("Everything", () => { making.everything = true; draw(); }, {kind: "Radio", active: everything, disabled: busy}),
      button("Only some entries", () => { making.everything = false; draw(); }, {kind: "Radio", active: !everything, disabled: busy}),
      ...everything ? [text("Opens every app and lets its holder manage Keld and its keys.", "Alert")]
        : apps.flatMap(({name: app}) => [
          button(title(app) + (choices.get(app)?.size ? " · " + choices.get(app).size : ""), () => reveal(app),
            {kind: "Disclosure", id: "app:" + app, active: making.open === app, disabled: busy}),
          ...making.open !== app ? [] : making.entries.get(app)?.map(entry => {
            const on = choices.get(app)?.has(entry);
            const label = entry.startsWith(app + "/") ? entry.slice(app.length + 1) : entry;
            return button((on ? "✓ " : "+ ") + label, () => toggle(app, entry),
              {name: (on ? "Remove " : "Add ") + label, id: ["entry", app, entry], active: on, disabled: busy});
          }) ?? [caption("Reading its entries…")],
        ]),
      button("Cancel", () => { making = null; draw(); }, {disabled: busy}),
      button("Make key", create, {kind: "Primary", disabled: !ready}));
  }

  function keyCard({name, rights}) {
    return card("Key " + name, text(name, "Subheading"), text(rightsText(rights)),
      name === keld.name ? caption("The key you are using.")
        : dropping === name ? caption("Apps normally get the change within a second. If disconnected, they stop accepting the key after 30 seconds.") : null,
      name !== keld.name && (dropping === name
        ? [button("Keep it", () => { dropping = null; draw(); }, {disabled: busy}),
          button("Take back", () => takeBack(name), {kind: "Danger", name: "Confirm taking back " + name, disabled: busy})]
        : button("Take back…", () => { dropping = name; focus = "Keep it"; draw(); }, {name: "Take back " + name, disabled: busy})));
  }

  function madeCard() {
    return made && card("Key made",
      text("Key for " + made.name, "Subheading"),
      text("Send this key and " + location.origin + " to its holder. It is shown only once.", "Alert"),
      text(made.key, "Code"),
      button("Copy key", copy), text(made.note, "Status"),
      button("Done", () => { made = null; draw(); }));
  }

  function draw() {
    if (closed) return;
    ui.draw({focus, main: [
      actions(text("Keld", "Subheading"), caption(keld.name), link("Loops", pages.loops), button("Sign out", () => keld.signOut())),
      stack(heading("Home"), text(status, "Status"), text(alert, "Alert"),
        alert && button("Try again", refresh, {disabled: busy})),
      ...apps.map(appCard),
      ...keld.owner ? [stack(heading("Keys"), caption("A key opens the apps you choose. The app decides what each entry does for it.")),
        madeCard(), maker(), ...keys.map(keyCard)] : [],
    ].filter(Boolean)});
    focus = undefined;
  }

  async function act(run) {
    if (busy) return;
    busy = true;
    alert = "";
    draw();
    try { await run(); }
    catch (error) { alert = error.code ? error.message : "Something went wrong. Try again."; }
    finally {
      busy = false;
      draw();
    }
  }

  async function load() {
    [apps, keys] = await Promise.all([keld.apps(), keld.owner ? keld.hub.call("keys") : []]);
    status = apps.length ? "" : keld.owner ? "No apps are installed yet." : "This key opens no apps yet.";
  }
  const refresh = () => act(load);

  function start() {
    making = {name: "", everything: false, choices: new Map(), entries: new Map(), open: null};
    made = null;
    focus = "Key name";
    draw();
  }

  async function reveal(app) {
    const form = making;
    form.open = form.open === app ? null : app;
    draw();
    if (!form.open || form.entries.has(app)) return;
    try { form.entries.set(app, await keld.entries(app)); }
    catch {
      if (form !== making || form.open !== app) return;
      form.open = null;
      alert = title(app) + " entries could not be read. Try again.";
    }
    draw();
  }

  function toggle(app, entry) {
    const set = making.choices.get(app) ?? new Set();
    if (!set.delete(entry)) set.add(entry);
    making.choices.set(app, set);
    draw();
  }

  const create = () => act(async () => {
    const {everything, choices} = making, name = making.name.trim();
    if (nameError(name)) return;
    const only = [...choices].filter(([, set]) => set.size)
      .map(([app, set]) => ({app: encoder.encode(app), entries: [...set].sort()}));
    const key = await keld.give(name, everything ? {tag: "Everything"} : {tag: "Only", value: only});
    making = null;
    made = {name, key, note: ""};
    focus = "Copy key";
    await load();
  });

  const takeBack = name => act(async () => {
    await keld.hub.call("take_back", name);
    dropping = null;
    await load();
  });

  async function copy() {
    const shown = made;
    try {
      await navigator.clipboard.writeText(shown.key);
      shown.note = "Copied.";
    } catch { shown.note = "Could not copy. Select the key instead."; }
    draw();
  }

  await refresh();
  return {unmount() { closed = true; ui.close(); }};
}

if (typeof document !== "undefined" && document.querySelector("#app")) page("Keld", mount);
