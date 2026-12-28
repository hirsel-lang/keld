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
    id, version: exact(row.version), device: row.device, request: hex(row.request),
    pixels: row.pixels.map(p => ({at: p.at, from: p.from, to: p.to})),
    undoes: undoes === null ? null : exact(undoes), undoneBy: undoneBy === null ? null : exact(undoneBy),
  };
}

export class Session {
  get hasHistory() { return this.source.role === "owner"; }

  constructor(source, {device = "", random = n => crypto.getRandomValues(new Uint8Array(n)), now = () => Date.now()} = {}) {
    this.source = source;
    this.device = device;
    this.random = random;
    this.now = now;
    this.cells = new Uint8Array(CELLS);
    this.version = 0;
    this.strokes = [];
    this.local = new Map();
    this.seen = new Map();
    this.sent = new Set();
    this.queue = [];
    this.landed = [];
    this.busy = false;
    this.mine = [];
    this.redos = [];
    this.connection = "opening";
    this.listeners = new Set();
  }

  open() {
    return new Promise((resolve, reject) => {
      const fail = error => {
        if (this.connection === "closed") return;
        this.connection = "closed";
        this.emit({type: "connection", state: "closed"});
        reject(error);
      };
      if ((this.source.role !== undefined && !this.hasHistory) || typeof this.source.stroke !== "function" ||
          typeof this.source.undo !== "function" || (this.hasHistory && typeof this.source.history !== "function")) {
        return fail(Object.assign(new Error("Missing drawing permission."), {code: "unavailable"}));
      }
      this.stop = this.source.watchBoard(async board => {
        if (this.connection === "closed") return;
        try {
          const version = exact(board.version);
          if (version < this.version || (version === this.version && this.connection === "open")) return;
          if (!(board.cells instanceof Uint8Array) || board.cells.length !== CELLS || board.cells.some(c => c > COLOURS)) {
            throw new Error("Mosaic sent a malformed board.");
          }
          this.cells = Uint8Array.from(board.cells);
          this.version = version;
          this.landed = this.landed.filter(job => job.receipt.version > version);
          if (!this.hasHistory) {
            for (const id of this.local.keys()) if (id < version - KEEP) this.local.delete(id);
            this.mine = this.mine.filter(id => this.local.has(id));
            this.redos = this.redos.filter(id => this.local.has(id));
          }
          this.emit({type: "board"});
          if (this.hasHistory) await this.readHistory(version);
          if (version !== this.version || this.connection === "closed") return;
          this.connection = "open";
          resolve(this);
        } catch (error) { fail(error); }
      }, fail);
    });
  }

  async readHistory(version) {
    const low = Math.max(0, version - KEEP);
    const rows = [];
    let cursor = version;
    while (cursor > low) {
      const page = await this.source.history(BigInt(cursor));
      if (this.connection === "closed" || this.version !== version) return;
      if (!page.length) break;
      for (const row of page) {
        if (cursor <= low || exact(row.version) !== cursor) throw new Error("Mosaic history is out of order.");
        rows.push(stroke(--cursor, row));
      }
    }
    const arrived = [];
    this.strokes = rows.reverse();
    for (const s of this.strokes) {
      s.own = this.sent.has(s.request);
      if (!this.seen.has(s.id)) {
        this.seen.set(s.id, this.connection === "opening" ? null : this.now());
        if (this.connection === "open" && !s.own) arrived.push(s);
      }
      s.seenAt = this.seen.get(s.id);
    }
    const live = id => id >= low && !rows.some(s => s.id === id && s.undoneBy !== null);
    this.mine = this.mine.filter(live);
    this.redos = this.redos.filter(live);
    this.emit({type: "history", arrived});
  }

  async close() {
    this.connection = "closed";
    this.stop?.();
    this.listeners.clear();
    return this.source.close();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) { for (const listener of this.listeners) listener(event); }

  display() {
    const out = Uint8Array.from(this.cells);
    const jobs = this.unconfirmed ? this.landed : [...this.landed, ...this.queue];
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
    if (!pixels.length || this.unconfirmed) return;
    this.redos = [];
    this.queue.push({kind: "paint", request: this.request(), device: this.device, pixels});
    this.emit({type: "pending", submitted: true});
    this.pump();
  }

  undo(id, redo = false) {
    if (this.unconfirmed) return;
    const target = this.hasHistory ? this.strokes.find(s => s.id === id) : this.local.get(id);
    if (!target) {
      this.emit({type: "notice", tone: "warn", text: "That stroke has left the history."});
      return;
    }
    const pixels = target.pixels.map(p => ({at: p.at, from: p.to, to: p.from}));
    this.queue.push({kind: redo ? "redo" : "undo", stroke: id, device: this.device, request: this.request(), pixels});
    this.emit({type: "pending", submitted: true});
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

  retry() {
    if (!this.unconfirmed || this.connection !== "open") return;
    this.unconfirmed = false;
    this.emit({type: "pending", submitted: true});
    this.pump();
  }

  async pump() {
    if (this.busy || this.unconfirmed || !this.queue.length || this.connection !== "open") return;
    this.busy = true;
    const job = this.queue[0];
    const {device, request, pixels} = job;
    try {
      const reply = job.kind === "paint"
        ? await this.source.stroke({request, device, pixels})
        : await this.source.undo({request, device, stroke: BigInt(job.stroke)});
      if (reply?.tag === "Ok" && ["Applied", "Clashed"].includes(reply.value?.tag)) {
        this.settle(job, reply.value);
      } else if (reply?.tag === "Error" && reply.value?.tag) {
        const reason = reply.value;
        const limit = !this.hasHistory && pixels.length === 17 && reason.tag === "Invalid"
          && reason.value === "small stroke limit is 16 cells";
        this.refused(reason.tag, limit);
      } else this.uncertain();
    } catch (error) {
      if (error?.code === "forbidden") this.refused("Forbidden");
      else this.uncertain();
    } finally {
      this.busy = false;
      this.emit({type: "pending"});
    }
    this.pump();
  }

  uncertain() {
    this.unconfirmed = true;
    this.emit({type: "notice", tone: "warn", text: "Stroke unconfirmed."});
  }

  refused(code, limit = false) {
    this.queue.shift();
    const text = limit ? "Stroke refused: small stroke limit is 16 cells" : ({
      Stale: "That stroke was already undone.",
      Missing: "That stroke has left the history.",
      Forbidden: "This action is not allowed on the board.",
    }[code] ?? "Stroke refused.");
    this.emit({type: "notice", tone: "warn", text});
  }

  applied(job, receipt) {
    this.queue.shift();
    if (receipt.version > this.version) this.landed.push({...job, receipt});
    if (!this.hasHistory) this.local.set(receipt.stroke, job);
    // History may have moved ahead of the reply, including a remote undo.
    const live = receipt.stroke >= this.version - KEEP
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
      const {stroke, version} = outcome.value;
      if (exact(stroke) + 1 !== exact(version)) throw new Error("Invalid receipt.");
      this.applied(job, {stroke: Number(stroke), version: Number(version)});
      return;
    }
    if (!outcome.value?.cells?.length) throw new Error("Invalid conflict.");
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
    if (rest.length === job.pixels.length) throw new Error("Invalid conflict.");
    this.emit({type: "notice", tone: "info",
      text: "Another device changed " + plural(clashed.size, "cell", "cells") + " first. Theirs were kept"
        + (rest.length ? ". Sending the remaining cells." : ".")});
    if (!rest.length) { this.queue.shift(); return; }
    job.pixels = rest;
    job.request = this.request();
  }

}

export function plural(n, one, many) {
  return n + " " + (n === 1 ? one : many);
}
