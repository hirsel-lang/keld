// Client state for one Mosaic board. Everything shown comes from the Place's
// board, artist-only strokes and this device's own strokes still on
// their way. Each stroke carries the value it saw under every cell. The Place
// refuses the whole stroke if any of those values changed, so this device never
// silently paints over another one.
export const WIDTH = 24;
export const HEIGHT = 18;
export const CELLS = WIDTH * HEIGHT;
export const COLOURS = 12;
export const KEEP = 96;

export function line(a, b) {
  let x0 = a % WIDTH, y0 = Math.floor(a / WIDTH);
  const x1 = b % WIDTH, y1 = Math.floor(b / WIDTH);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  const out = [];
  let err = dx + dy;
  for (;;) {
    out.push(y0 * WIDTH + x0);
    if (x0 === x1 && y0 === y1) return out;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

// The four-connected region around `at` that shares its value.
export function region(cells, at) {
  const value = cells[at];
  const seen = new Uint8Array(CELLS);
  const out = [];
  const stack = [at];
  seen[at] = 1;
  while (stack.length) {
    const i = stack.pop();
    out.push(i);
    const x = i % WIDTH;
    for (const j of [x > 0 ? i - 1 : -1, x < WIDTH - 1 ? i + 1 : -1, i - WIDTH, i + WIDTH]) {
      if (j >= 0 && j < CELLS && !seen[j] && cells[j] === value) {
        seen[j] = 1;
        stack.push(j);
      }
    }
  }
  return out.sort((p, q) => p - q);
}

// The board as it was at `version`, rebuilt backwards from the current board through
// retained strokes. Null when history no longer reaches that far.
export function rewind(cells, version, strokes, target) {
  const byVersion = new Map(strokes.map(s => [s.version, s]));
  const out = Uint8Array.from(cells);
  for (let v = version; v > target; v--) {
    const stroke = byVersion.get(v);
    if (!stroke) return null;
    for (const p of stroke.pixels) out[p.at] = p.from;
  }
  return out;
}

export function earliest(version, strokes) {
  const have = new Set(strokes.map(s => s.version));
  let v = version;
  while (v > 0 && have.has(v)) v--;
  return v;
}

function hex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function some(option) {
  if (option.tag === "None") return null;
  if (option.tag === "Some") return option.value;
  throw new Error("Unexpected optional value from Mosaic.");
}

const exact = n => {
  if (typeof n !== "bigint" || n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Mosaic sent a number outside the browser's exact range.");
  }
  return Number(n);
};

function stroke(id, row) {
  const undoes = some(row.undoes), undoneBy = some(row.undone_by);
  return {
    id: exact(id), version: exact(row.version), device: row.device, request: hex(row.request),
    pixels: row.pixels.map(p => ({at: p.at, from: p.from, to: p.to})),
    undoes: undoes === null ? null : exact(undoes), undoneBy: undoneBy === null ? null : exact(undoneBy),
  };
}

const refusedSmallStroke = Symbol("refusedSmallStroke");

export class Session {
  get hasHistory() { return true; }

  constructor(source, {device = "", random = n => crypto.getRandomValues(new Uint8Array(n)), now = () => Date.now()} = {}) {
    this.source = source;
    this.device = device;
    this.random = random;
    this.now = now;
    this.cells = new Uint8Array(CELLS);
    this.version = 0;
    this.strokes = [];
    this.seen = new Map();
    this.sent = new Set();
    this.queue = [];
    this.landed = [];
    this.busy = false;
    this.mine = [];
    this.redos = [];
    this.connection = source.state();
    this.listeners = new Set();
    this.stops = [];
    this.loaded = {board: false, strokes: false};
  }

  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = error => {
        this.failure = error;
        this.connection = "closed";
        this.emit({type: "connection", state: "closed", detail: error.message});
        if (!settled) { settled = true; reject(error); }
      };
      const ready = () => {
        if (!settled && this.loaded.board && (!this.hasHistory || this.loaded.strokes)) { settled = true; resolve(this); }
      };
      this.stops.push(this.source.listen(state => {
        this.connection = this.failure ? "closed" : state;
        this.emit({type: "connection", state: this.connection});
        if (state === "closed") fail(Object.assign(new Error("Mosaic disconnected."), {code: "unavailable"}));
        else this.pump();
      }));
      this.watch(ready, fail);
    });
  }

  watch(ready, fail) {
    this.stops.push(this.source.watch("board", rows => { this.onBoard(rows); ready(); }, fail));
    this.stops.push(this.source.watch("strokes", rows => { this.onStrokes(rows); ready(); }, fail));
  }

  async close() {
    this.connection = "closed";
    for (const stop of this.stops.splice(0)) stop();
    this.listeners.clear();
    return this.source.close();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) { for (const listener of this.listeners) listener(event); }

  onBoard(rows) {
    const row = rows.find(r => r.key === "main");
    this.acceptBoard(row && some(row.value));
  }

  acceptBoard(board) {
    if (board) {
      if (board.cells.length !== CELLS || board.cells.some(c => c > COLOURS)) {
        throw new Error("Mosaic sent a malformed board.");
      }
      this.cells = Uint8Array.from(board.cells);
      this.version = exact(board.version);
    }
    this.loaded.board = true;
    this.landed = this.landed.filter(job => job.receipt.version > this.version);
    this.emit({type: "board"});
  }

  onStrokes(rows) {
    const first = !this.loaded.strokes;
    const list = [];
    const arrived = [];
    for (const row of rows) {
      const value = some(row.value);
      if (!value) continue;
      const s = stroke(row.key, value);
      if (!this.seen.has(s.id)) {
        this.seen.set(s.id, first ? null : this.now());
        if (!first && !this.sent.has(s.request)) arrived.push(s);
      }
      s.seenAt = this.seen.get(s.id);
      s.own = this.sent.has(s.request);
      list.push(s);
    }
    list.sort((p, q) => p.version - q.version);
    this.strokes = list;
    // A stroke undone from any device, or pruned from history, can no longer be
    // this device's next undo or redo.
    const oldest = list.length ? list[0].id : 0;
    const live = id => id >= oldest && !list.some(s => s.id === id && s.undoneBy !== null);
    this.mine = this.mine.filter(live);
    this.redos = this.redos.filter(live);
    this.loaded.strokes = true;
    this.emit({type: "history", arrived});
  }

  // The board this device shows: the Place's board with its own unconfirmed strokes on top.
  display() {
    const out = Uint8Array.from(this.cells);
    const jobs = [...this.landed, ...this.queue];
    for (const job of jobs) for (const p of job.pixels) out[p.at] = p.to;
    return out;
  }

  pending() { return this.queue.length; }

  request() {
    const id = this.random(16);
    if (this.hasHistory) this.sent.add(hex(id));
    return id;
  }

  paint(pixels) {
    if (!pixels.length) return;
    this.redos = [];
    this.queue.push({kind: "paint", request: this.request(), pixels});
    this.emit({type: "pending", submitted: true});
    this.pump();
  }

  undo(id, redo = false) {
    if (!this.hasHistory) return;
    const target = this.strokes.find(s => s.id === id);
    if (!target) {
      this.emit({type: "notice", tone: "warn", text: "That stroke has left the history."});
      return;
    }
    const pixels = target.pixels.map(p => ({at: p.at, from: p.to, to: p.from}));
    this.queue.push({kind: redo ? "redo" : "undo", stroke: id, request: this.request(), pixels});
    this.emit({type: "pending"});
    this.pump();
  }

  undoLast() {
    const id = this.mine.at(-1);
    if (id === undefined) return false;
    this.undo(id);
    return true;
  }

  redoLast() {
    const id = this.redos.at(-1);
    if (id === undefined) return false;
    this.undo(id, true);
    return true;
  }

  submitPaint(paint) {
    return this.source.call("paint", paint);
  }

  async pump() {
    if (this.busy || !this.queue.length || this.connection !== "open") return;
    this.busy = true;
    const job = this.queue[0];
    const device = this.device;
    try {
      const outcome = job.kind === "paint"
        ? await this.submitPaint({request: job.request, device, pixels: job.pixels})
        : await this.source.call("undo", {request: job.request, device, stroke: BigInt(job.stroke)});
      this.settle(job, outcome);
    } catch (error) {
      this.failed(job, device, error);
    } finally {
      this.busy = false;
      this.emit({type: "pending"});
    }
    if (this.connection === "open") this.pump();
  }

  applied(job, receipt) {
    this.queue.shift();
    if (receipt.version > this.version) this.landed.push({...job, receipt});
    if (!this.hasHistory) return;
    // History may have moved ahead of the reply, including a remote undo.
    const live = receipt.stroke >= (this.strokes[0]?.id ?? 0)
      && !this.strokes.some(s => s.id === receipt.stroke && s.undoneBy !== null);
    if (job.kind === "undo") {
      this.mine = this.mine.filter(id => id !== job.stroke);
      if (live) this.redos.push(receipt.stroke);
    } else {
      if (job.kind === "redo") this.redos = this.redos.filter(id => id !== job.stroke);
      if (live) this.mine.push(receipt.stroke);
    }
  }

  settle(job, outcome) {
    if (outcome.tag === "Applied") {
      this.applied(job, {stroke: exact(outcome.value.stroke), version: exact(outcome.value.version)});
      return;
    }
    const clashed = new Set(outcome.value.cells);
    this.emit({type: "clash", cells: [...clashed], kind: job.kind});
    if (job.kind !== "paint") {
      this.queue.shift();
      this.emit({type: "notice", tone: "warn",
        text: job.kind === "undo"
          ? plural(clashed.size, "cell was", "cells were") + " painted over since, so this stroke can no longer be undone."
          : "That cell has changed since, so the stroke cannot come back."});
      return;
    }
    const rest = job.pixels.filter(p => !clashed.has(p.at));
    this.emit({type: "notice", tone: "info",
      text: "Another device changed " + plural(clashed.size, "cell", "cells") + " first. Theirs were kept"
        + (rest.length ? ". Sending the remaining cells." : ".")});
    if (!rest.length) { this.queue.shift(); return; }
    job.pixels = rest;
    job.request = this.request();
  }

  failed(job, device, error) {
    if (error === refusedSmallStroke) {
      this.queue.shift();
      this.emit({type: "notice", tone: "warn", text: "Stroke refused: small stroke limit is 16 cells"});
      return;
    }
    if (error?.code === "unknown_outcome") {
      // Artist request ids expire with history. Even an immediate resend
      // can race eviction and a return to the original cell colours.
      const request = hex(job.request);
      const match = this.strokes.find(s => s.request === request && s.device === device
        && s.undoes === (job.stroke ?? null) && s.pixels.length === job.pixels.length
        && s.pixels.every(({at, from, to}, i) =>
          at === job.pixels[i].at && from === job.pixels[i].from && to === job.pixels[i].to));
      if (match) {
        this.applied(job, {stroke: match.id, version: match.version});
        return;
      }
      this.queue.shift();
      this.emit({type: "notice", tone: "warn",
        text: this.hasHistory ? "Stroke unconfirmed. Check the board and history before painting again."
          : "Stroke unconfirmed. Check the board before painting again."});
      return;
    }
    this.queue.shift();
    const text = {
      stale: "That stroke was already undone.",
      missing: "That stroke has left the history.",
      forbidden: "This sign-in is not allowed to paint.",
    }[error?.code] ?? "Mosaic could not confirm that stroke, so it was dropped. Check the board and try again.";
    this.emit({type: "notice", tone: "warn", text});
  }
}

// The issuer supplies a checked board feed and one recovered transaction.
// Guests never open artist Wire, request history, or choose an offer or Caller.
export class GuestSession extends Session {
  get hasHistory() { return false; }

  watch(ready, fail) {
    if (typeof this.source.watchBoard !== "function" || typeof this.source.sketch_small !== "function") {
      fail(Object.assign(new Error("Reopen the invitation for board access and small strokes."), {code: "unavailable"}));
      return;
    }
    this.stops.push(this.source.watchBoard(board => {
      if (this.failure) return;
      try {
        if (!(board?.cells instanceof Uint8Array)) throw new Error("Missing guest board.");
        this.acceptBoard(board);
        ready();
      } catch (error) { fail(error); }
    }, fail));
  }

  async submitPaint(paint) {
    const count = paint.pixels.length;
    const reply = await this.source.sketch_small(paint);
    if (reply?.tag === "Returned") {
      const result = reply.value;
      if (result?.tag === "Ok" && ["Applied", "Clashed"].includes(result.value?.tag)) return result.value;
      if (result?.tag === "Error") {
        const reason = result.value;
        if (count === 17 && reason?.tag === "Invalid" && reason.value === "small stroke limit is 16 cells") {
          throw refusedSmallStroke;
        }
        throw Object.assign(new Error("Stroke refused."), {code: reason?.tag === "Forbidden" ? "forbidden" : "invalid"});
      }
    }
    throw Object.assign(new Error("Unconfirmed stroke."), {code: "unknown_outcome"});
  }
}

export function plural(n, one, many) {
  return n + " " + (n === 1 ? one : many);
}
