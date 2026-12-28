// In-memory stand-ins for the agent manager and Accounts wires, written from
// agents/API.md and accounts/lib/inference.hirsel. Browser-safe: no Node imports.
// Errors follow bindings/wire.js: {code, message}.

const fail = (code, message = code) => Object.assign(new Error(message), {code});
const same = (a, b) => JSON.stringify(a, (_, v) => typeof v === "bigint" ? "n" + v : v instanceof Uint8Array ? [...v] : v)
  === JSON.stringify(b, (_, v) => typeof v === "bigint" ? "n" + v : v instanceof Uint8Array ? [...v] : v);
const option = value => value == null ? {tag: "None"} : {tag: "Some", value};
const NAME = /^[a-z0-9_-]{1,58}$/;
const PAGE = 64;

export class Manager {
  constructor() {
    this.agents = new Map();
    this.deleted = new Set();
    this.calls = [];
    this.drops = new Set();   // ops whose next reply is lost after applying
    this.refusals = new Map(); // op -> code, thrown before applying
    this.gates = new Map();   // op -> promise the next call waits on
  }

  drop(op) { this.drops.add(op); }
  refuse(op, code) { this.refusals.set(op, code); }
  // Hold the next `op` until the returned function is called.
  pause(op) {
    let release;
    this.gates.set(op, new Promise(resolve => { release = resolve; }));
    return release;
  }

  seed(name, {model = "acme/large-1", entries = [], plan = [], active = null, made = null, by = null} = {}) {
    const s = {model, entries: [...entries], plan, active, runs: active == null ? 0 : active + 1, version: 1n, made, by,
      keys: new Map(), waiting: [], last: null, keyName: "agent:" + name};
    this.agents.set(name, s);
    return s;
  }

  live(name) {
    const s = this.agents.get(name);
    if (!s) throw fail("missing");
    return s;
  }

  // One request makes an agent once. Any other finds the name taken, in use or deleted.
  make(name, key, options) {
    if (!NAME.test(name) || typeof key !== "string" || !key) throw fail("invalid");
    if (this.deleted.has(name)) throw fail("exists");
    const prior = this.agents.get(name);
    if (prior && prior.made !== key) throw fail("exists");
    if (!prior) this.seed(name, {...options(), made: key});
    return new Uint8Array(32).fill(name.charCodeAt(0));
  }

  start(s, {text}) {
    const run = s.runs++;
    s.entries.push({tag: "User", value: text});
    s.active = run;
    s.version++;
    return {run: BigInt(run), before: s.version - 1n, user_pos: BigInt(s.entries.length - 1)};
  }

  // End the active run, as the session would, and start the next waiting message.
  settle(s, outcome) {
    s.last = [BigInt(s.active), {tag: "Finished", value: outcome}];
    s.active = null;
    s.version++;
    if (s.waiting.length) this.start(s, s.waiting.shift());
  }

  answer(name, text, plan) {
    const s = this.live(name);
    s.entries.push({tag: "Assistant", value: {text, calls: []}});
    if (plan) s.plan = plan;
    this.settle(s, {tag: "Answered"});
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

  // Shorter names first, as the platform orders its keys.
  sessions({after}) {
    const order = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
    const from = after.tag === "Some" ? after.value : null;
    return [...this.agents.keys()].sort(order).filter(name => from == null || order(name, from) > 0).slice(0, PAGE);
  }

  status(name) {
    const s = this.live(name);
    return {
      model: s.model, made_by: option(s.by), key_name: s.keyName,
      version: s.version, next_pos: BigInt(s.entries.length),
      active: option(s.active == null ? null : BigInt(s.active)), waiting: BigInt(s.waiting.length),
      last: option(s.last), plan: s.plan,
    };
  }

  transcript({name, from, limit}) {
    const s = this.live(name);
    if (limit > 64n) throw fail("invalid");
    const entries = [];
    for (let i = Number(from); i < Math.min(Number(from + limit), s.entries.length); i++) entries.push([BigInt(i), s.entries[i]]);
    return {entries, next_pos: BigInt(s.entries.length)};
  }

  create({name, system, model, key}) {
    if (system?.tag !== "None" && system?.tag !== "Some") throw fail("invalid");
    return this.make(name, key, () => ({model}));
  }

  submit({name, key, text, offer}) {
    const s = this.live(name);
    const intent = {text, offer};
    const prior = s.keys.get(key);
    if (prior) {
      if (!same(prior.intent, intent)) throw fail("stale");
      return prior.placed;
    }
    if (s.model !== offer.model) throw fail("stale");
    if (typeof offer.generation !== "bigint") throw fail("invalid");
    const placed = s.active == null ? {tag: "Started", value: this.start(s, intent)} : {tag: "Queued"};
    if (placed.tag === "Queued") s.waiting.push(intent);
    s.keys.set(key, {intent, placed});
    return placed;
  }

  cancel({name, run}) {
    const s = this.live(name);
    if (s.active == null) return {tag: "None"};
    if (run.tag === "Some" && BigInt(s.active) !== run.value) throw fail("stale");
    this.settle(s, {tag: "Cancelled"});
    return option({tag: "Cancelled"});
  }

  fork({from, name, key}) {
    return this.make(name, key, () => {
      const source = this.live(from);
      const end = source.active == null ? source.entries.length : source.entries.findLastIndex(e => e.tag === "User");
      return {model: source.model, entries: source.entries.slice(0, end), plan: source.plan};
    });
  }

  remove(name) {
    this.live(name);
    this.agents.delete(name);
    this.deleted.add(name);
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

export function home(open) {
  const keys = new Map();
  return {
    owner: true, open, keys,
    hub: {async call(op, name) {
      if (op === "keys") return [...keys.values()];
      if (op === "take_back") return keys.delete(name);
      throw fail("invalid");
    }},
    async register(name, hash, rights) {
      keys.set(name, {name, hash, rights});
    },
  };
}
