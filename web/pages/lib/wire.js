const idle = new Set(["Connecting", "Backoff"]);
const refusals = new Set(["CredentialNeeded", "ConnectDenied", "Unbound", "BindingRevoked"]);
export const encoder = new TextEncoder();
export const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});

export function problem(code, message, current) {
  return Object.assign(new Error(message), {code, current});
}

export function checkAbort(options) {
  if (options?.signal?.aborted) throw problem("cancelled", "Cancelled.");
}

export function count(value) {
  if (typeof value !== "bigint" || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw problem("invalid", "This integer is outside the browser's exact range.");
  }
  return Number(value);
}

export function word(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw problem("invalid", "Expected an exact nonnegative number.");
  return BigInt(n);
}

export function hex(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw problem("invalid", "Expected a SHA-256 digest.");
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export function digest(s) {
  if (typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) throw problem("invalid", "Malformed SHA-256 digest.");
  return Uint8Array.from(s.match(/../g), pair => parseInt(pair, 16));
}

export function optional(value, convert = x => x) {
  if (value.tag === "None") return null;
  if (value.tag === "Some") return convert(value.value);
  throw problem("unavailable", "Unexpected optional value.");
}

export const option = (x, convert = y => y) => x == null ? {tag: "None"} : {tag: "Some", value: convert(x)};
export const ref = x => ({rev: hex(x.rev), generation: count(x.generation)});
export const guard = x => ({rev: digest(x.rev), generation: word(x.generation)});

function refusal(reason) {
  if (reason === "denied") return problem("forbidden", "Your key does not open this.");
  switch (reason?.tag) {
    case "Forbidden": case "Unauthorized": case "Denied":
      return problem("forbidden", "Your key does not open this.");
    case "Invalid": return problem("invalid", "Invalid request" + (reason.value ? " (" + reason.value + ")." : "."));
    case "Absent": case "Missing": case "NotFound": return problem("missing", "This item is unavailable.");
    case "Exists": case "Taken": return problem("exists", "That name is already in use.");
    case "Conflict": return problem("stale", "Another operation changed this session.");
    case "Stale": return problem("stale", "The reviewed change is no longer current.");
    case "Moved": return problem("moved", "The revision moved.", ref(reason.value));
    case "Unavailable": case "Unsupported": return problem("unavailable", reason.value);
    case "Limited": return problem("too_large", "Compiler limit reached (" + reason.value + ").");
    case "Cancelled": return problem("cancelled", "The compiler cancelled the request.");
    case "Evicted": return problem("evicted", "The compiler no longer has this workspace.");
    case "TooLarge": return problem("too_large", "This request exceeds the Place's size limit.");
    case "InDoubt": case "LocallyUnknown":
      return problem("unknown_outcome", "Confirmation was lost. Check the current state before retrying.");
    case "Busy": return problem("unavailable", "The Place is busy.");
    default: return problem("unavailable", "The Place could not complete the request.");
  }
}

export function result(outcome) {
  if (outcome.tag !== "Returned") throw refusal(outcome);
  const answer = outcome.value;
  if (answer.tag === "Error") throw refusal(answer.value);
  if (answer.tag !== "Ok") throw problem("unknown_outcome", "Unexpected reply. Inspect the result.");
  return answer.value;
}

// A read answers `Ok` and `Error`, or its own `Found` and reasons.
function reading(answer) {
  if (answer.tag === "Found" || answer.tag === "Ok") return answer.value;
  throw refusal(answer.tag === "Error" ? answer.value : answer);
}

function condition(state) {
  if (state === "Ready") return "open";
  return idle.has(state) ? "reconnecting" : "closed";
}

function disconnected(state) {
  return refusals.has(state) ? problem("forbidden", "Your key no longer opens this.")
    : problem("unavailable", "The Place is disconnected.");
}

export class Wire {
  constructor(client, description, bind) {
    this.client = client;
    this.bound = bind(description, client);
    this.names = new Map();
    for (const {key} of description.stubs) {
      const name = key.slice(key.lastIndexOf("/") + 1);
      this.names.set(name, this.names.has(name) ? null : key);
    }
  }

  key(name) {
    const key = this.names.get(name);
    if (!key) throw problem("unavailable", "This app has no " + name + " entry.");
    return key;
  }

  state() { return condition(this.client.state); }
  listen(fn) { return this.client.observeState(state => fn(condition(state))); }
  close() { return this.client.close(); }

  async call(name, argument, options) {
    checkAbort(options);
    if (this.state() === "closed") throw disconnected(this.client.state);
    const pending = this.bound.call(this.key(name), argument);
    let answer;
    try { answer = await pending; }
    catch { throw problem("unknown_outcome", "The Place did not confirm the operation."); }
    return result(answer);
  }

  read(name, argument, options) {
    checkAbort(options);
    const signal = options?.signal;
    return new Promise((resolve, reject) => {
      let stop;
      const finish = (settle, value) => {
        signal?.removeEventListener("abort", cancel);
        queueMicrotask(() => stop());
        settle(value);
      };
      const cancel = () => finish(reject, problem("cancelled", "Read cancelled."));
      signal?.addEventListener("abort", cancel, {once: true});
      stop = this.follow(name, argument, value => finish(resolve, value), error => finish(reject, error));
    });
  }

  // Calls `update` with each new value of a read until the returned function is called.
  follow(name, argument, update, error) {
    if (this.state() === "closed") {
      error(disconnected(this.client.state));
      return () => {};
    }
    const query = this.bound.subscribe(this.key(name), argument);
    let last, done = false;
    const fail = reason => {
      if (done) return;
      stop();
      error(reason);
    };
    const inspect = () => {
      if (done) return;
      if (this.state() === "closed") return fail(disconnected(this.client.state));
      const view = query.value();
      if (view.tag === "Ready") {
        if (view.value === last) return;
        last = view.value;
        let value;
        try { value = reading(last); }
        catch (reason) { return fail(reason); }
        update(value);
      } else if (view.tag === "Ended") {
        fail(problem("unavailable", "The subscription ended."));
      }
    };
    const offs = [];
    const stop = () => {
      if (done) return;
      done = true;
      for (const off of offs) off();
      query.unsubscribe();
    };
    offs.push(this.client.observe(inspect), this.client.observeState(inspect));
    inspect();
    return stop;
  }

  watch(name, update, error) {
    const query = this.bound.subscribe(this.key(name), undefined);
    let last;
    const inspect = () => {
      const state = query.value();
      if (state.tag === "Pending") return;
      if (state.tag !== "Ready" || state.value.tag !== "Allowed") {
        error(refusal(state.value));
        return;
      }
      const rows = query.rows(name);
      if (rows.tag !== "Ready" || rows.value === last) return;
      last = rows.value;
      try { update(rows.value); }
      catch { error(problem("unavailable", "Could not read the " + name + " table.")); }
    };
    const stop = this.client.observe(inspect);
    inspect();
    return () => { stop(); query.unsubscribe(); };
  }
}

// `describe` is what the Place says about itself, so a page needs no code generated for it.
export async function connect(url, describe, key) {
  const [{Client, bindDynamic, decodeDescribe}, {MemoryStorage}] = await Promise.all([
    import("../sdk/client/live.js"), import("../sdk/client/memory.js"),
  ]);
  const description = decodeDescribe(describe);
  const {identity, kinds, wants, stubs} = description;
  const client = await Client.open({
    url, storage: new MemoryStorage(), credential: async () => typeof key === "string" ? encoder.encode(key) : key,
    identity, kinds, wants, stubs,
  });
  let deadline, off;
  try {
    await Promise.race([
      client.whenReady(),
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(problem("unavailable", "Connection timed out.")), 10000);
        off = client.observeState(state => {
          if (refusals.has(state)) reject(problem("forbidden", "This key does not open that."));
        });
      }),
    ]);
    return new Wire(client, description, bindDynamic);
  } catch (error) {
    await client.close();
    throw error?.code ? error : problem("unavailable", "Could not connect. Check your connection and try again.");
  } finally {
    clearTimeout(deadline);
    off?.();
  }
}
