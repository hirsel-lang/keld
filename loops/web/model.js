// Loops pattern model. Pure data and pure operations: every edit returns a new value
// and never mutates its input, so an original pattern stays exact while a fork changes.

export const STEPS = 16;
export const FORMAT = "loops.pattern";
export const VERSION = 1;
export const TEMPO = {min: 60, max: 180};
export const SWING = {min: 0, max: 0.6};
export const NOTE = {min: -7, max: 14};

export const TRACKS = Object.freeze([
  {id: "kick", name: "Kick", kind: "drum"},
  {id: "snare", name: "Snare", kind: "drum"},
  {id: "hat", name: "Hat", kind: "drum"},
  {id: "perc", name: "Wood", kind: "drum"},
  {id: "bass", name: "Bass", kind: "tone"},
  {id: "keys", name: "Keys", kind: "tone"},
]);
export const TRACK_IDS = TRACKS.map(t => t.id);
// The octave each tone voice plays its scale degrees in (bass D2, keys D4 for root D).
export const OCTAVE = Object.freeze({bass: 2, keys: 4});
export const trackById = id => TRACKS.find(t => t.id === id);

export const SCALES = Object.freeze({
  dorian: [0, 2, 3, 5, 7, 9, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
});
export const ROOTS = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

// Semitones above the root's pitch class for a scale degree (degree 0 = root, 7 = octave).
export function semitones(scale, degree) {
  const steps = SCALES[scale];
  const octave = Math.floor(degree / steps.length);
  return octave * 12 + steps[degree - octave * steps.length];
}

export function noteName(pattern, degree, octave) {
  const midi = 12 * (octave + 1) + pattern.root + semitones(pattern.scale, degree);
  return ROOTS[midi % 12] + (Math.floor(midi / 12) - 1);
}

const on = (note = 0, accent = false) => ({note, accent});
function lane(cells) {
  const steps = Array(STEPS).fill(null);
  for (const [i, cell] of Object.entries(cells)) steps[i] = cell;
  return steps;
}

// "Low Tide": an original 112 BPM groove in D dorian.
export function starter() {
  return {
    format: FORMAT, version: VERSION, tempo: 112, swing: 0.18, root: 2, scale: "dorian",
    tracks: {
      kick: lane({0: on(0, true), 7: on(), 8: on(0, true), 11: on()}),
      snare: lane({4: on(0, true), 12: on(0, true), 15: on()}),
      hat: lane({0: on(), 2: on(0, true), 4: on(), 6: on(0, true), 7: on(), 8: on(), 10: on(0, true),
        12: on(), 13: on(), 14: on(0, true)}),
      perc: lane({3: on(), 6: on(), 10: on(0, true), 13: on()}),
      bass: lane({0: on(0, true), 2: on(0), 6: on(-1), 8: on(2, true), 11: on(3), 14: on(4)}),
      keys: lane({2: on(0, true), 6: on(0), 10: on(-1, true), 13: on(2)}),
    },
  };
}

export const emptyPattern = (from = starter()) =>
  ({...from, tracks: Object.fromEntries(TRACK_IDS.map(id => [id, Array(STEPS).fill(null)]))});

const isInt = x => Number.isInteger(x);
function fail(message) { throw new Error(message); }

// Accepts unknown input (a parsed file or stored JSON) and returns a fresh, exact pattern or throws.
export function validatePattern(x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) fail("Pattern is not an object");
  if (x.format !== FORMAT) fail("Not a Loops pattern");
  if (x.version !== VERSION) fail(`Unsupported pattern version ${JSON.stringify(x.version)}`);
  if (!isInt(x.tempo) || x.tempo < TEMPO.min || x.tempo > TEMPO.max) fail("Tempo must be a whole number from 60 to 180");
  if (typeof x.swing !== "number" || !(x.swing >= SWING.min && x.swing <= SWING.max)) fail("Swing must be from 0 to 0.6");
  if (!isInt(x.root) || x.root < 0 || x.root > 11) fail("Root must be a pitch class from 0 to 11");
  if (!Object.hasOwn(SCALES, x.scale)) fail("Unknown scale");
  const t = x.tracks;
  if (!t || typeof t !== "object" || Array.isArray(t)) fail("Tracks missing");
  const keys = Object.keys(t);
  if (keys.length !== TRACK_IDS.length || !TRACK_IDS.every(id => Object.hasOwn(t, id))) fail("Tracks must be exactly " + TRACK_IDS.join(", "));
  const tracks = {};
  for (const {id, kind} of TRACKS) {
    const steps = t[id];
    if (!Array.isArray(steps) || steps.length !== STEPS) fail(`${id} must have ${STEPS} steps`);
    tracks[id] = steps.map((cell, i) => {
      if (cell === null) return null;
      if (!cell || typeof cell !== "object" || Object.keys(cell).length !== 2) fail(`${id} step ${i + 1} is malformed`);
      if (!isInt(cell.note) || cell.note < NOTE.min || cell.note > NOTE.max) fail(`${id} step ${i + 1} note out of range`);
      if (kind === "drum" && cell.note !== 0) fail(`${id} step ${i + 1} is a drum and has no note`);
      if (typeof cell.accent !== "boolean") fail(`${id} step ${i + 1} accent must be true or false`);
      return {note: cell.note, accent: cell.accent};
    });
  }
  return {format: FORMAT, version: VERSION, tempo: x.tempo, swing: x.swing, root: x.root, scale: x.scale, tracks};
}

export const clone = p => validatePattern(p);

function withCell(p, track, step, cell) {
  if (!trackById(track)) fail("Unknown track " + track);
  if (!isInt(step) || step < 0 || step >= STEPS) fail("Step out of range");
  const steps = p.tracks[track].slice();
  steps[step] = cell;
  return {...p, tracks: {...p.tracks, [track]: steps}};
}

// The note a newly lit tone step takes: the nearest lit note to its left, else the root.
export function nearbyNote(p, track, step) {
  if (trackById(track).kind === "drum") return 0;
  for (let i = 1; i < STEPS; i++) {
    const cell = p.tracks[track][(step - i + STEPS) % STEPS];
    if (cell) return cell.note;
  }
  return 0;
}

export function toggle(p, track, step) {
  const cell = p.tracks[track][step];
  return withCell(p, track, step, cell ? null : on(nearbyNote(p, track, step)));
}

export function setCell(p, track, step, cell) {
  return withCell(p, track, step, cell && {note: cell.note, accent: !!cell.accent});
}

export function nudgeNote(p, track, step, delta) {
  const cell = p.tracks[track][step];
  if (!cell || trackById(track).kind === "drum") return p;
  const note = Math.max(NOTE.min, Math.min(NOTE.max, cell.note + delta));
  return note === cell.note ? p : withCell(p, track, step, {...cell, note});
}

export function toggleAccent(p, track, step) {
  const cell = p.tracks[track][step];
  return cell ? withCell(p, track, step, {...cell, accent: !cell.accent}) : p;
}

export function setTempo(p, tempo) {
  const v = Math.round(Math.max(TEMPO.min, Math.min(TEMPO.max, tempo)));
  return v === p.tempo ? p : {...p, tempo: v};
}

export function setSwing(p, swing) {
  const v = Math.round(Math.max(SWING.min, Math.min(SWING.max, swing)) * 100) / 100;
  return v === p.swing ? p : {...p, swing: v};
}

export function setKey(p, root, scale) {
  if (!isInt(root) || root < 0 || root > 11 || !Object.hasOwn(SCALES, scale)) fail("Invalid key");
  return {...p, root, scale};
}

export const sameCell = (a, b) => a === b || (!!a && !!b && a.note === b.note && a.accent === b.accent);

export function samePattern(a, b) {
  if (a === b) return true;
  if (!a || !b || a.tempo !== b.tempo || a.swing !== b.swing || a.root !== b.root || a.scale !== b.scale) return false;
  return TRACK_IDS.every(id => a.tracks[id].every((c, i) => sameCell(c, b.tracks[id][i])));
}

// Cells ("track:step") where b differs from a, and whether the global settings differ.
export function diff(a, b) {
  const cells = new Set();
  for (const id of TRACK_IDS) for (let i = 0; i < STEPS; i++) {
    if (!sameCell(a.tracks[id][i], b.tracks[id][i])) cells.add(id + ":" + i);
  }
  return {cells, tempo: a.tempo !== b.tempo, swing: a.swing !== b.swing, key: a.root !== b.root || a.scale !== b.scale};
}

// Swing delays every odd sixteenth by a fraction of one sixteenth.
export function stepSeconds(tempo) { return 60 / tempo / 4; }
export function stepOffset(p, step) { return step % 2 ? p.swing * stepSeconds(p.tempo) * 0.5 : 0; }

// ---------- Workspace: an original (A) and an optional forked variation (B) ----------

export const NAME_MAX = 48;
export function cleanName(name) {
  const s = String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  return s || "Untitled loop";
}

export function workspace(a = starter(), name = "Low Tide") {
  return {name: cleanName(name), a, b: null, active: "a", composition: null};
}

export const current = ws => ws[ws.active];

export function validateWorkspace(x) {
  if (!x || typeof x !== "object") fail("Workspace is not an object");
  const a = validatePattern(x.a);
  const b = x.b === null ? null : validatePattern(x.b);
  if (x.active !== "a" && x.active !== "b") fail("Active slot must be a or b");
  if (x.active === "b" && !b) fail("Active slot b has no variation");
  if (x.composition !== null && (typeof x.composition !== "string" || !/^[a-z0-9-]{1,40}$/.test(x.composition))) fail("Bad composition id");
  if (typeof x.name !== "string") fail("Name missing");
  return {name: cleanName(x.name), a, b, active: x.active, composition: x.composition};
}

export function edit(ws, fn) {
  const before = ws[ws.active];
  const after = fn(before);
  return after === before ? ws : {...ws, [ws.active]: after};
}

export function fork(ws) {
  return {...ws, b: clone(ws[ws.active]), active: "b"};
}

export function select(ws, slot) {
  if (slot === "b" && !ws.b) return ws;
  return slot === ws.active ? ws : {...ws, active: slot};
}

export function revert(ws) {
  return ws.b ? {...ws, b: clone(ws.a), active: "b"} : ws;
}

export function keep(ws) {
  return ws.b ? {...ws, a: ws.b, b: null, active: "a"} : ws;
}

export function discard(ws) {
  return ws.b ? {...ws, b: null, active: "a"} : ws;
}

export function sameWorkspace(x, y) {
  return !!x && !!y && x.name === y.name && samePattern(x.a, y.a) &&
    (x.b === null ? y.b === null : y.b !== null && samePattern(x.b, y.b));
}

// ---------- Undo history (bounded) ----------

export function history(limit = 100) { return {past: [], future: [], limit}; }
export function record(h, before) {
  const past = [...h.past, before];
  if (past.length > h.limit) past.shift();
  return {...h, past, future: []};
}
export function undo(h, now) {
  if (!h.past.length) return null;
  return {h: {...h, past: h.past.slice(0, -1), future: [now, ...h.future]}, ws: h.past.at(-1)};
}
export function redo(h, now) {
  if (!h.future.length) return null;
  return {h: {...h, past: [...h.past, now], future: h.future.slice(1)}, ws: h.future[0]};
}
