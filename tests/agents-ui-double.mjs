// In-memory stand-ins for the agent manager and Accounts wires, written from
// agents/API.md and accounts/lib/inference.hirsel. Browser-safe: no Node imports.
// Errors follow bindings/wire.js: {code, message}.

const fail = (code, message = code) => Object.assign(new Error(message), {code});
const same = (a, b) => JSON.stringify(a, (_, v) => typeof v === "bigint" ? "n" + v : v instanceof Uint8Array ? [...v] : v)
  === JSON.stringify(b, (_, v) => typeof v === "bigint" ? "n" + v : v instanceof Uint8Array ? [...v] : v);
const hexOf = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

export class Manager {
  constructor() {
    this.places = new Map();
    this.births = 0;
    this.calls = [];
    this.drops = new Set();   // ops whose next reply is lost after applying
    this.refusals = new Map(); // op -> code, thrown before applying
    this.forks = new Map();   // request_id hex -> Branch
    this.gates = new Map();   // op -> promise the next call waits on
    this.apps = [];           // the operator's trusted session.agent.Installed permissions
    this.moved = new Set();   // tools whose installed route or entry changed
  }

  drop(op) { this.drops.add(op); }
  refuse(op, code) { this.refusals.set(op, code); }
  // Hold the next `op` until the returned function is called.
  pause(op) {
    let release;
    this.gates.set(op, new Promise(resolve => { release = resolve; }));
    return release;
  }

  seed(name, {model = "acme/large-1", entries = [], plan = [], active = null} = {}) {
    const s = {birth: "birth-" + ++this.births, model, entries: [...entries], plan, active, runs: 0, version: 1n,
      keys: new Map(), scope: null, last: null, access: {version: 0n, allowed: []}};
    this.places.set(name, s);
    return s;
  }

  live(instance) {
    const s = this.places.get(instance.name);
    if (!s) throw fail("missing");
    if (s.birth !== instance.expected.text) throw fail("stale");
    return s;
  }

  // Finish the active run with an answer, as the session would.
  answer(name, text, plan) {
    const s = this.places.get(name);
    s.entries.push({tag: "Assistant", value: {text, calls: []}});
    if (plan) s.plan = plan;
    s.last = [BigInt(s.active), {tag: "Finished", value: {tag: "Answered"}}];
    s.active = null;
    s.version++;
  }

  call(op, arg) {
    this.calls.push([op, arg]);
    const gate = this.gates.get(op);
    this.gates.delete(op);
    const run = () => {
      const code = this.refusals.get(op);
      if (code) { this.refusals.delete(op); return Promise.reject(fail(code)); }
      let value;
      try { value = this[op](arg); } catch (e) { return Promise.reject(e); }
      if (this.drops.delete(op)) return Promise.reject(fail("unknown_outcome", "lost"));
      return Promise.resolve(value);
    };
    return gate ? gate.then(run) : run();
  }

  close() {}

  sessions() { return [...this.places.keys()]; }

  inspect(name) {
    const s = this.places.get(name);
    if (!s) throw fail("missing");
    return {place: {text: s.birth}, activation: 1n};
  }

  status(instance) {
    const s = this.live(instance);
    return {
      model: s.model, scope: s.scope ? {tag: "Some", value: {tag: s.scope}} : {tag: "None"},
      version: s.version, next_pos: BigInt(s.entries.length),
      active: s.active == null ? {tag: "None"} : {tag: "Some", value: BigInt(s.active)},
      last: s.last ? {tag: "Some", value: s.last} : {tag: "None"},
      plan: s.plan,
    };
  }

  transcript({session, from, limit}) {
    const s = this.live(session);
    if (limit > 64n) throw fail("invalid");
    const entries = [];
    for (let i = Number(from); i < Math.min(Number(from + limit), s.entries.length); i++) entries.push([BigInt(i), s.entries[i]]);
    return {entries, next_pos: BigInt(s.entries.length)};
  }

  create({name, system, model}) {
    if (!/^[a-z0-9_-]{1,64}$/.test(name) || system?.tag !== "None" && system?.tag !== "Some") throw fail("invalid");
    const prior = this.places.get(name);
    if (prior) {
      if (prior.model !== model) throw fail("stale");
      return {name, place: prior.birth};
    }
    return {name, place: this.seed(name, {model}).birth};
  }

  submit({session, client_key, text, offer, scope}) {
    const s = this.live(session);
    const intent = {text, offer, scope};
    const prior = s.keys.get(client_key);
    if (prior) {
      if (!same(prior.intent, intent)) throw fail("stale");
      return prior.turn;
    }
    if (s.active != null || s.model !== offer.model) throw fail("stale");
    if (typeof offer.generation !== "bigint" || !["Chat", "ReadProject", "Propose"].includes(scope?.tag)) throw fail("invalid");
    const turn = {run: BigInt(s.runs), before: s.version, user_pos: BigInt(s.entries.length)};
    s.entries.push({tag: "User", value: text});
    s.active = s.runs++;
    s.scope = scope.tag;
    s.version++;
    s.keys.set(client_key, {intent, turn});
    return turn;
  }

  cancel({session, run}) {
    const s = this.live(session);
    if (s.active == null || BigInt(s.active) !== run) throw fail("stale");
    s.last = [run, {tag: "Finished", value: {tag: "Cancelled"}}];
    s.active = null;
    s.version++;
    return {tag: "Cancelled"};
  }

  fork({from, name, expected_source, version, request_id, model}) {
    if (!(request_id instanceof Uint8Array) || request_id.length !== 16) throw fail("invalid");
    const key = hexOf(request_id);
    const prior = this.forks.get(key);
    if (prior) return prior;
    const source = this.live({name: from, expected: expected_source});
    if (version > source.version || this.places.has(name)) throw fail("stale");
    const copy = this.seed(name, {model, entries: source.entries, plan: source.plan});
    const branch = {name, place: copy.birth, cut: new Uint8Array(101).fill(7)};
    this.forks.set(key, branch);
    return branch;
  }

  // Design 5: the session holds grants; the manager joins them with the
  // trusted list. A consent names the whole key and the version it saw.
  // `routes` stands for the private route and entry the browser never sees.
  catalog(s) {
    const same = (a, b) => Object.keys(b).every(k => a[k] === b[k]);
    const active = ({grant, permission: p}) => {
      const held = s.access.allowed.filter(a => a.grant === grant);
      const offered = this.apps.filter(q => q.app === p.app && q.birth === p.birth && q.key === p.key);
      return held.length === offered.length && held.every(({permission}) =>
        !this.moved.has(permission.tool) && offered.some(q => same(permission, q)));
    };
    return structuredClone({version: s.access.version, available: this.apps,
      allowed: s.access.allowed.map(a => ({...a, active: active(a)}))});
  }

  permissions(instance) { return this.catalog(this.live(instance)); }

  consent({session, choice}) {
    const s = this.live(session);
    const {app, birth, key, expected, allow} = choice;
    if (typeof expected !== "bigint" || typeof allow !== "boolean") throw fail("invalid");
    if (expected !== s.access.version) throw fail("stale");
    const match = p => p.app === app && p.birth === birth && p.key === key;
    const rest = s.access.allowed.filter(a => !match(a.permission));
    if ((rest.length !== s.access.allowed.length) === allow) throw fail("stale");
    if (allow) {
      const offered = this.apps.filter(match);
      if (!offered.length) throw fail("invalid");
      const grant = s.access.version + 1n;
      s.access.allowed = [...rest, ...offered.map(permission => ({permission: structuredClone(permission), grant}))];
    } else {
      s.access.allowed = rest;
    }
    s.access.version++;
    return this.catalog(s);
  }

  remove(instance) {
    const s = this.places.get(instance.name);
    if (!s) return undefined;
    if (s.birth !== instance.expected.text) throw fail("stale");
    this.places.delete(instance.name);
    return undefined;
  }
}

export class Accounts {
  constructor({state = "Enabled", model = "acme/large-1", generation = 3n, limit = 20n, used = 0n} = {}) {
    this.value = {state: {tag: state}, offer: {generation, model}, limit, used};
    this.calls = [];
    this.down = false;
  }

  call(op, arg) {
    this.calls.push([op, arg]);
    if (op !== "status") return Promise.reject(fail("forbidden"));
    if (this.down) return Promise.reject(fail("unavailable"));
    return Promise.resolve(structuredClone(this.value));
  }

  close() {}
}
