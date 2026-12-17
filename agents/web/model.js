// Pure rules shared by the Agents view. Nothing here touches the network,
// the DOM or browser storage.

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214";
export const CONTEXT_PREFIX = "Hirsel Dev saved context ";
export const SCOPES = ["Chat", "ReadProject", "Propose"];
// Project access for one message. Allowed apps stay available under every
// choice, including "No project".
export const SCOPE_LABEL = {Chat: "No project", ReadProject: "Read project", Propose: "Propose changes"};
export const TEXT_MAX = 16384;
export const INSTRUCTIONS_MAX = 65536;
const SELECTIONS_MAX = 32;
const PATH_MAX = 512;
const FRAGMENT_MAX = 16384;
const encoder = new TextEncoder();

export function fault(code, message) {
  return Object.assign(new Error(message), {code});
}

export const bytes = s => encoder.encode(s).length;

export function hex(data) {
  return Array.from(data, b => b.toString(16).padStart(2, "0")).join("");
}

// Mirrors accounts/lib/inference.hirsel `valid_model`: one slash, neither end,
// ASCII letters, digits, '.', '-' and '_' otherwise, at most 160 bytes.
export function validModel(model) {
  if (typeof model !== "string" || bytes(model) > 160 || model.startsWith("/") || model.endsWith("/")) return false;
  let slashes = 0;
  for (const c of model) {
    if (c === "/") slashes++;
    else if (!/^[A-Za-z0-9._-]$/.test(c)) return false;
  }
  return slashes === 1;
}

// A session name is 1–64 bytes of [a-z0-9_-].
export const validName = name => typeof name === "string" && /^[a-z0-9_-]{1,64}$/.test(name);

// A manager name is a friendly base plus a generated suffix, so two agents
// given the same friendly name still get distinct names.
const SUFFIX_BYTES = 10;
const BASE_MAX = 64 - 1 - 2 * SUFFIX_BYTES;

export function newName(base, random) {
  return base + "-" + hex(random(SUFFIX_BYTES));
}

// Friendly text → a name base of [a-z0-9-], or "" when nothing usable is left.
export function slug(text) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, BASE_MAX).replace(/-+$/, "");
}

const SUFFIX = /^(.+)-([0-9a-f]{16,})$/;
export const baseOf = name => SUFFIX.exec(name)?.[1] ?? name;

export function displayName(name) {
  const words = baseOf(name).replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

// Session names → labels. Names that read the same get a short tag each.
export function labels(names) {
  const groups = new Map();
  for (const name of names) {
    const label = displayName(name);
    groups.set(label, [...(groups.get(label) ?? []), name]);
  }
  const out = new Map();
  for (const [label, group] of groups) {
    const tags = group.map(name => (SUFFIX.exec(name)?.[2] ?? name).slice(0, 6));
    const unique = new Set(tags).size === group.length;
    group.forEach((name, i) => out.set(name, group.length === 1 ? label : label + " · " + (unique ? tags[i] : name)));
  }
  return out;
}

// A base no listed agent uses yet: "agent", "agent-2", … A trailing number is
// replaced rather than stacked, so a copy of "menu-2" suggests "menu-3".
export function suggest(text, names) {
  const root = slug(text) || "agent";
  const taken = new Set([...names].map(baseOf));
  if (!taken.has(root)) return root;
  const stem = root.replace(/-[0-9]+$/, "") || root;
  for (let i = 2; ; i++) {
    const tail = "-" + i;
    const candidate = stem.slice(0, BASE_MAX - tail.length).replace(/-+$/, "") + tail;
    if (!taken.has(candidate)) return candidate;
  }
}

// Optional links to sibling views. Each must be an http(s) URL without
// credentials. A bad link is dropped rather than shown.
export function viewLink(value) {
  if (typeof value !== "string" || /[\s\\]/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  return url.href;
}

// `keys` is sorted. The value must have exactly those own keys.
function plainObject(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((k, i) => k === keys[i]);
}

const exact = n => Number.isSafeInteger(n) && n >= 0;

function relativePath(path) {
  if (typeof path !== "string" || !path || bytes(path) > PATH_MAX || /[\u0000-\u001f\u007f\\]/.test(path)) return false;
  return path.split("/").every(part => part && part !== "." && part !== "..");
}

const REV = /^[0-9a-f]{64}$/;
const changeName = change => typeof change === "string" && change.length > 0 && bytes(change) <= 128
  && !/[\s\u0000-\u001f\u007f\\]/.test(change);
// A u64 generation in decimal, as the Codebase prints it.
const generationWord = g => typeof g === "string" && /^(0|[1-9][0-9]{0,19})$/.test(g) && BigInt(g) <= 0xffffffffffffffffn;

// Dev passes a saved revision and UTF-8 ranges in the URL fragment as
// #context=<encodeURIComponent(JSON)>. Only those public fields are accepted.
// Anything else (including a credential-shaped extra field) rejects the hint.
export function parseContext(hash) {
  if (typeof hash !== "string" || !hash || hash === "#") return null;
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw.startsWith("context=")) return null;
  if (raw.length > FRAGMENT_MAX) throw fault("invalid", "The project context from Dev is too large.");
  let value;
  try { value = JSON.parse(decodeURIComponent(raw.slice(8))); }
  catch { throw fault("invalid", "The project context from Dev could not be read."); }
  const bad = () => fault("invalid", "The project context from Dev is not a saved revision.");
  if (!plainObject(value, ["change", "selections", "tip"])) throw bad();
  const {change, tip, selections} = value;
  if (!changeName(change)) throw bad();
  if (!plainObject(tip, ["generation", "rev"]) || typeof tip.rev !== "string" || !REV.test(tip.rev)) throw bad();
  if (!generationWord(tip.generation) && !exact(tip.generation)) throw bad();
  const generation = String(tip.generation);
  if (!Array.isArray(selections) || selections.length > SELECTIONS_MAX) throw bad();
  const ranges = selections.map(s => {
    if (!plainObject(s, ["end", "path", "start"]) || !relativePath(s.path)
        || !exact(s.start) || !exact(s.end) || s.start > s.end) throw bad();
    return {path: s.path, start: s.start, end: s.end};
  });
  return {change, tip: {rev: tip.rev, generation}, selections: ranges};
}

export function contextLabel(context) {
  const n = context.selections.length;
  return context.change + " @ " + context.tip.rev.slice(0, 8)
    + (n ? " · " + n + (n === 1 ? " selection" : " selections") : "");
}

// The context is part of the exact text, so a retried send repeats it.
export function compose(text, context) {
  if (!context) return text;
  const saved = {change: context.change, tip: context.tip.rev + ":" + context.tip.generation, selections: context.selections};
  return CONTEXT_PREFIX + JSON.stringify(saved) + "\n" + text;
}

export function decompose(text) {
  const end = text.indexOf("\n");
  if (text.startsWith(CONTEXT_PREFIX) && end > 0) {
    try {
      const saved = JSON.parse(text.slice(CONTEXT_PREFIX.length, end));
      if (typeof saved?.change === "string" && typeof saved.tip === "string" && Array.isArray(saved.selections)) {
        const [rev, generation] = saved.tip.split(":");
        return {text: text.slice(end + 1), context: {change: saved.change, tip: {rev, generation}, selections: saved.selections}};
      }
    } catch { /* A handwritten first line stays visible. */ }
  }
  return {text, context: null};
}

export const tagOf = value => value?.tag;
export const some = value => value?.tag === "Some" ? value.value : null;

// Accounts status → what the composer may do. Amounts stay BigInt.
export function allowance(account) {
  if (!account || account.error) return {ready: false, kind: "offline", text: "Can't reach Accounts. Sending is off until it answers."};
  const s = account.status;
  if (!s) return {ready: false, kind: "loading", text: "Checking your allowance…"};
  const state = tagOf(s.state);
  const left = s.limit > s.used ? s.limit - s.used : 0n;
  const base = {model: s.offer.model, generation: s.offer.generation, left, limit: s.limit, used: s.used};
  if (state === "Disconnected") return {...base, ready: false, kind: "disconnected", text: "No model account is connected. Check access in Accounts."};
  if (state === "Paused") return {...base, ready: false, kind: "paused", text: "Your allowance is paused in Accounts."};
  if (state !== "Enabled") return {...base, ready: false, kind: "offline", text: "Accounts reported an unknown state."};
  if (left === 0n) return {...base, ready: false, kind: "spent", text: "This allowance is used up. Raise it in Accounts."};
  return {...base, ready: true, kind: "enabled", text: left + " of " + s.limit + (s.limit === 1n ? " call" : " calls") + " left"};
}

// Why the composer is off, or null when a send is allowed.
export function blocked({account, row, text, scope, projectScopes, offline = false}) {
  if (!row) return "Open an agent first.";
  if (offline) return "The agent service disconnected. Copy your draft, then reload to reconnect.";
  if (row.pendingSend) return "Retry or discard the unconfirmed message first.";
  if ("birth" in row && (!row.birth || !row.status)) return "Refresh this agent before sending.";
  if (row.status && some(row.status.active) != null) return "Wait for the reply, or stop it.";
  const a = allowance(account);
  if (!a.ready) return a.text;
  if (row.model && row.model !== a.model) {
    return "This agent uses " + row.model + ". Your allowance covers " + a.model + ". Start a new agent to use that model.";
  }
  if (!SCOPES.includes(scope) || (scope !== "Chat" && !projectScopes)) return "Choose Chat. No project is linked.";
  if (!text.trim()) return "Write a message.";
  if (bytes(text) > TEXT_MAX) return "This message is too long.";
  return null;
}

// Lash's exact stop reason when a model call may have reached the provider
// (harness/settle.hirsel in Lash 2). It is not a clean failure.
const MODEL_DOUBT = "model call in doubt";
export const DOUBT_WARNING = "The provider may have processed this model call. Check the conversation first, "
  + "because a new message may cost another request.";

export function phase(status) {
  if (!status) return {kind: "unknown", label: "…"};
  if (some(status.active) != null) return {kind: "working", label: "Working"};
  const last = some(status.last);
  if (!last) return {kind: "new", label: "New"};
  const p = last[1];
  if (p?.tag !== "Finished") return {kind: "working", label: "Working"};
  switch (p.value?.tag) {
    case "Answered": return {kind: "done", label: "Answered"};
    case "Cancelled": return {kind: "stopped", label: "Stopped"};
    case "OutOfRounds": return {kind: "failed", label: "Ran out of steps"};
    case "Stopped": {
      const why = typeof p.value.value === "string" ? p.value.value : "";
      if (why === MODEL_DOUBT) return {kind: "unsure", label: "Outcome unknown", warning: DOUBT_WARNING};
      return {kind: "failed", label: "Failed", detail: why};
    }
    default: return {kind: "failed", label: "Ended"};
  }
}

// A Lash call's arguments as an object, when they were sent inline as a JSON
// object. Anything else (a blob, unreadable bytes) is null.
const decoder = new TextDecoder("utf-8", {fatal: true});
function callArgs(name, payload) {
  if (!PROJECT_TOOLS.has(name) || payload?.tag !== "Inline" || !(payload.value instanceof Uint8Array)) return null;
  try {
    const value = JSON.parse(decoder.decode(payload.value));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    // Keep only the fields needed to identify the result, never file contents.
    if (name === "open_change") return {name: value.name, target: value.target};
    return {change: value.change, expected: value.expected};
  } catch { return null; }
}

// One Lash transcript entry → a visible row, or null for bookkeeping.
// `tools` maps a call id to {name, args} across pages of one transcript.
export function project(position, entry, tools) {
  const base = {pos: position};
  switch (entry?.tag) {
    case "User": {
      const {text, context} = decompose(entry.value);
      return {...base, role: "user", text, context};
    }
    case "Assistant": {
      for (const call of entry.value?.calls ?? []) tools.set(call.id, {name: call.name, args: callArgs(call.name, call.args)});
      return entry.value?.text ? {...base, role: "agent", text: entry.value.text} : null;
    }
    case "Inform": return {...base, role: "agent", text: entry.value};
    case "ToolResult": {
      const [call, outcome, shown] = entry.values ?? [];
      const known = tools.get(call);
      tools.delete(call);
      const ok = outcome?.tag === "Returned" && !shown?.error;
      const text = shown?.text ?? "";
      const row = {...base, role: "tool", name: known?.name ?? String(call ?? "tool"), text, ok};
      const step = known && projectStep(known.name, known.args, outcome?.tag, ok, text);
      if (step) row.step = step;
      return row;
    }
    case "Note": case "System": return null;
    default: return {...base, role: "note", text: "This entry type isn't supported here."};
  }
}

// ---------- project work ----------
// The session's Codebase tools (agents/session/repo.hirsel) answer fixed text:
// open_change "REV:GEN", write_files "saved; the change tip is REV:GEN" or
// "not saved: …", propose "proposal N". A step is read only from a call and its
// own result, so text the model wrote elsewhere never names a change or tip.

const PROJECT_TOOLS = new Set(["open_change", "write_files", "propose"]);

function refText(text) {
  const m = typeof text === "string" ? /^([0-9a-f]{64}):([0-9]+)$/.exec(text) : null;
  return m && generationWord(m[2]) ? {rev: m[1], generation: m[2]} : null;
}

// One project tool call and its outcome → a step, or null when it says nothing
// reliable about a change. `outcome` is the Lash Outcome tag.
export function projectStep(name, args, outcome, ok, text) {
  if (!PROJECT_TOOLS.has(name) || !args) return null;
  const change = name === "open_change" ? args.name : args.change;
  if (!changeName(change)) return null;
  if (!ok) {
    return {change, kind: name, result: outcome === "InDoubt" ? "doubt" : "failed", detail: text};
  }
  if (name === "open_change") {
    const tip = refText(text);
    return tip ? {change, kind: name, result: "opened", target: typeof args.target === "string" ? args.target : null, tip} : null;
  }
  if (name === "write_files") {
    const tip = refText(/^saved; the change tip is (\S+)$/.exec(text)?.[1]);
    if (tip) return {change, kind: name, result: "saved", tip};
    return text.startsWith("not saved:") ? {change, kind: name, result: "conflict", detail: text} : null;
  }
  // A proposal is guarded on `expected`, so its tip is the one the call named.
  const id = /^proposal (0|[1-9][0-9]{0,15})$/.exec(text)?.[1];
  const proposal = id == null ? NaN : Number(id);
  const tip = refText(args.expected);
  return Number.isSafeInteger(proposal) && tip ? {change, kind: name, result: "proposed", proposal, tip} : null;
}

// Visible transcript rows → one entry per change the agent touched, most
// recent first. `tip` is the last tip a result confirmed; `proposal` is kept
// only while that tip is the proposed one.
//   state  open | saved | proposed | conflict | doubt | failed
export function projectWork(messages) {
  const changes = new Map();
  for (const m of messages) {
    const s = m.step;
    if (!s) continue;
    let c = changes.get(s.change);
    if (!c) changes.set(s.change, c = {change: s.change, target: null, tip: null, proposal: null, state: "open", detail: "", pos: 0});
    c.pos = m.pos;
    c.detail = s.detail ?? "";
    switch (s.result) {
      case "opened": c.target = s.target ?? c.target; c.tip = s.tip; c.proposal = null; c.state = "open"; break;
      case "saved": c.tip = s.tip; c.proposal = null; c.state = "saved"; break;
      case "proposed": c.tip = s.tip; c.proposal = s.proposal; c.state = "proposed"; break;
      default: c.state = s.result;
    }
  }
  return [...changes.values()].sort((a, b) => b.pos - a.pos);
}

export const WORK_LABEL = {
  open: "Opened", saved: "Saved", proposed: "Proposed",
  conflict: "Not saved: someone else changed it", doubt: "Outcome unknown", failed: "Last step failed",
};

export function stepLabel(step) {
  switch (step.result) {
    case "opened": return "Opened change " + step.change;
    case "saved": return "Saved " + step.change + " @ " + step.tip.rev.slice(0, 8);
    case "proposed": return "Proposed " + step.change + " as #" + step.proposal;
    case "conflict": return "Couldn't save " + step.change;
    case "doubt": return "Unconfirmed step on " + step.change;
    default: return "Failed step on " + step.change;
  }
}

// Dev opens #review=<encodeURIComponent(JSON)> as a hint and reads everything
// again. Null without Dev, without a confirmed tip, or for any field the
// contract can't carry.
export function reviewLink(view, item) {
  const base = viewLink(view);
  if (!base || !item?.tip) return null;
  const {change, tip, proposal} = item;
  if (!changeName(change) || typeof tip.rev !== "string" || !REV.test(tip.rev)
      || !generationWord(tip.generation) || !exact(Number(tip.generation))) return null;
  if (proposal !== null && !(Number.isSafeInteger(proposal) && proposal >= 0)) return null;
  const url = new URL(base);
  if (url.search || url.hash || url.pathname !== "/") return null;
  url.hash = "review=" + encodeURIComponent(JSON.stringify({change, tip: {rev: tip.rev, generation: tip.generation}, proposal}));
  return url.href;
}

const COPY = {
  forbidden: "This sign-in isn't allowed to do that. Open Agents again from Home.",
  missing: "That agent no longer exists.",
  stale: "The agent changed meanwhile. Refresh and try again.",
  too_large: "That's larger than the agent accepts.",
  unavailable: "Agents is unavailable. Try again in a moment.",
  unknown_outcome: "The reply was lost. The request may have gone through.",
  access_changed: "App access changed meanwhile. Check the current access and choose again.",
  access_doubt: "We couldn't confirm that change. Check app access before choosing again.",
};

export function explain(error) {
  if (error?.code === "invalid" && error.message) return error.message;
  if (error?.code === "unavailable") {
    switch (error.message) {
      case "session limit reached": return "Your inbox is full. Remove an agent before creating another.";
      case "session unreachable": case "session not ready": case "session connection timed out":
        return "The agent couldn't start. Try again in a moment.";
      case "session binding refused": return "The session refused access. Reopen Agents from Home.";
    }
  }
  return COPY[error?.code] ?? (error?.message || "Something went wrong.");
}

export const inDoubt = error => error?.code === "unknown_outcome";

// ---------- app permissions ----------
// The manager's Catalog joins the operator's trusted app list (`available`)
// with this agent's grants (`allowed`). Apps define what a key means; the
// owner grants or revokes a whole key, never a single tool.

const PERMISSION_FIELDS = ["action", "app", "birth", "description", "input", "key", "name", "tool"];
const word = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

function permission(value) {
  if (!plainObject(value, PERMISSION_FIELDS)) return false;
  return PERMISSION_FIELDS.every(k => typeof value[k] === "string")
    && word(value.app) && word(value.key) && word(value.action) && word(value.tool) && value.birth.length > 0;
}

const unreadable = () => fault("unavailable", "The agent service sent unreadable app access.");

export function catalog(value) {
  if (!plainObject(value, ["allowed", "available", "version"]) || typeof value.version !== "bigint"
      || !Array.isArray(value.available) || !Array.isArray(value.allowed)) throw unreadable();
  if (!value.available.every(permission)) throw unreadable();
  if (!value.allowed.every(a => plainObject(a, ["active", "grant", "permission"]) && typeof a.grant === "bigint"
      && typeof a.active === "boolean" && permission(a.permission))) {
    throw unreadable();
  }
  return value;
}

const samePermission = (a, b) => PERMISSION_FIELDS.every(k => a[k] === b[k]);
// A change to an offer need not advance the session's grant version.
export function sameCatalog(a, b) {
  return a?.version === b.version && a.available.length === b.available.length && a.allowed.length === b.allowed.length
    && a.available.every((p, i) => samePermission(p, b.available[i]))
    && a.allowed.every(({permission, grant, active}, i) => grant === b.allowed[i].grant && active === b.allowed[i].active
      && samePermission(permission, b.allowed[i].permission));
}

const keyId = p => p.app + "\n" + p.birth + "\n" + p.key;

export function humanize(id) {
  const words = String(id).replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(id);
}

// App names and permission keys are opaque. Two distinct identifiers can
// read identically after replacing punctuation and capitalizing the label.
function distinguish(items, identity) {
  const labels = items.map(item => item.label);
  const repeated = new Set(labels.filter((label, i) => labels.indexOf(label) !== i));
  for (const item of items) {
    if (repeated.has(item.label)) item.label += " · " + identity(item);
  }
}

// Catalog → apps → independently grantable keys.
// A key's state. The manager marks each grant `active` only while it matches
// the current installation exactly, including parts the browser can't see,
// so `active` decides; inactive grants stay listed so the owner can revoke them.
//   on      every callable the app offers under it has an active grant
//   off     nothing under it is granted
//   review  granted before, but the app changed what the key covers
//   gone    granted, but the app no longer offers the key (revoke only)
// `shares` names other keys of the same installation over the same action,
// so the owner sees they are separate grants for one callable.
export function accessGroups(value) {
  if (!value) return [];
  const keys = new Map();
  const entry = p => {
    const id = keyId(p);
    let k = keys.get(id);
    if (!k) keys.set(id, k = {id, app: p.app, birth: p.birth, key: p.key, label: humanize(p.key), offered: [], held: []});
    return k;
  };
  for (const p of value.available) entry(p).offered.push(p);
  for (const a of value.allowed) entry(a.permission).held.push(a);
  const apps = new Map();
  for (const k of keys.values()) {
    const covered = k.offered.every(p => k.held.some(a => a.active && samePermission(a.permission, p)));
    k.state = !k.held.length ? "off" : !k.offered.length ? "gone" : covered && k.held.every(a => a.active) ? "on" : "review";
    k.callables = k.offered.length ? k.offered : k.held.map(a => a.permission);
    const appId = k.app + "\n" + k.birth;
    let app = apps.get(appId);
    if (!app) apps.set(appId, app = {id: appId, app: k.app, birth: k.birth, label: humanize(k.app), keys: []});
    app.keys.push(k);
  }
  const groups = [...apps.values()].sort((a, b) => a.label.localeCompare(b.label) || a.birth.localeCompare(b.birth));
  distinguish(groups, g => g.app + " / " + g.birth);
  for (const g of groups) {
    distinguish(g.keys, k => k.key);
    g.keys.sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
    for (const k of g.keys) {
      const actions = new Set(k.callables.map(p => p.action));
      k.shares = g.keys.filter(o => o !== k && o.callables.some(p => actions.has(p.action))).map(o => o.label);
    }
    g.active = g.keys.filter(k => k.state === "on").length;
  }
  return groups;
}

// Apps this agent can use right now, by label.
export function activeApps(value) {
  return accessGroups(value).filter(g => g.active).map(g => g.label);
}

// Issue a scoped credential for one session from the owner’s HirselOS
// checkout, or null when the name or birth isn't in canonical form. A birth is
// a routable Place key; only `~` needs quoting, and nothing may read as an option.
const MCP_BIRTH = /^[A-Za-z0-9._~-]{1,128}$/;
const shellWord = value => /^[A-Za-z0-9._-]+$/.test(value) ? value : "'" + value + "'";

export function mcpCommand(name, birth) {
  if (!validName(name) || typeof birth !== "string" || !MCP_BIRTH.test(birth) || name[0] === "-" || birth[0] === "-") return null;
  return 'AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp ' + name + " " + shellWord(birth) + ')" hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX --allow main/app_tools --allow main/app_call';
}

// A tool result names the callable; show the app's name for it when known.
export function toolLabel(value, tool) {
  const p = value?.available.find(p => p.tool === tool) ?? value?.allowed.find(a => a.permission.tool === tool)?.permission;
  return p ? humanize(p.app) + " · " + p.name : tool;
}
