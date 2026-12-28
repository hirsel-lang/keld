// Loops state laws: pattern validation, A/B isolation, undo, and browser-local library history.
import {test} from "node:test";
import assert from "node:assert/strict";
import * as M from "../web/pages/loops/model.js";
import * as L from "../web/pages/loops/library.js";

class Memory {
  constructor(entries = {}) { this.map = new Map(Object.entries(entries)); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

test("Scale degrees map to the hand-derived semitones and note names", () => {
  assert.deepEqual([0, 1, 2, 6, 7, 8, -1, -7].map(d => M.semitones("dorian", d)), [0, 2, 3, 10, 12, 14, -2, -12]);
  const d = M.starter(); // root D
  assert.equal(M.noteName(d, 0, M.OCTAVE.bass), "D2");
  assert.equal(M.noteName(d, 2, M.OCTAVE.keys), "F4");
  assert.equal(M.noteName(d, -1, M.OCTAVE.bass), "C2");
  assert.equal(M.noteName({...d, root: 11, scale: "major"}, 1, 2), "C♯3");
});

test("Swing delays only the off sixteenths by half the swing fraction of a step", () => {
  const p = {...M.starter(), tempo: 120, swing: 0.5};
  assert.equal(M.stepSeconds(120), 0.125);
  assert.equal(M.stepOffset(p, 0), 0);
  assert.equal(M.stepOffset(p, 1), 0.03125);
  assert.equal(M.stepOffset(p, 14), 0);
});

test("The starter is a valid, playable pattern on every voice", () => {
  const p = M.validatePattern(M.starter());
  for (const id of M.TRACK_IDS) assert.ok(p.tracks[id].some(Boolean), id + " is silent");
});

test("Editing a forked variation never changes the original, and revert restores an exact copy", () => {
  let ws = M.workspace();
  const original = structuredClone(ws.a);
  ws = M.fork(ws);
  assert.equal(ws.active, "b");
  ws = M.edit(ws, p => M.toggle(p, "kick", 2));
  ws = M.edit(ws, p => M.nudgeNote(p, "bass", 0, 3));
  ws = M.edit(ws, p => M.toggleAccent(p, "hat", 0));
  ws = M.edit(ws, p => M.setTempo(p, 128));
  assert.deepEqual(ws.a, original);
  const d = M.diff(ws.a, ws.b);
  assert.deepEqual([...d.cells].sort(), ["bass:0", "hat:0", "kick:2"]);
  assert.equal(d.tempo, true);
  assert.equal(d.swing, false);
  ws = M.select(ws, "a");
  ws = M.edit(ws, p => M.toggle(p, "snare", 0));
  assert.equal(ws.b.tracks.snare[0], null, "an edit on A leaked into B");
  ws = M.revert(ws);
  assert.ok(M.samePattern(ws.a, ws.b));
  ws = M.edit(ws, p => M.toggle(p, "perc", 0));
  assert.equal(ws.a.tracks.perc[0], null, "revert shared storage between A and B");
  const kept = M.keep(ws);
  assert.ok(M.samePattern(kept.a, ws.b));
  assert.equal(kept.b, null);
  assert.ok(M.samePattern(M.discard(ws).a, ws.a));
});

test("A newly lit tone step takes the nearest lit note to its left, wrapping around the bar", () => {
  let p = M.emptyPattern();
  p = M.setCell(p, "bass", 12, {note: 4, accent: false});
  assert.equal(M.toggle(p, "bass", 14).tracks.bass[14].note, 4);
  assert.equal(M.toggle(p, "bass", 3).tracks.bass[3].note, 4);
  assert.equal(M.toggle(p, "kick", 3).tracks.kick[3].note, 0);
  assert.equal(M.toggle(M.emptyPattern(), "keys", 5).tracks.keys[5].note, 0);
});

test("Notes, tempo and swing clamp to their ranges and drums have no pitch", () => {
  let p = M.setCell(M.emptyPattern(), "keys", 0, {note: M.NOTE.max, accent: false});
  assert.equal(M.nudgeNote(p, "keys", 0, 5), p);
  assert.equal(M.nudgeNote(M.starter(), "kick", 0, 1).tracks.kick[0].note, 0);
  assert.equal(M.setTempo(p, 999).tempo, 180);
  assert.equal(M.setTempo(p, 10.4).tempo, 60);
  assert.equal(M.setSwing(p, 0.333).swing, 0.33);
});

test("Validation refuses every malformed or foreign pattern", () => {
  const good = M.starter();
  const bad = [
    null, [], {...good, format: "other"}, {...good, version: 2}, {...good, tempo: 59}, {...good, tempo: 100.5},
    {...good, swing: -0.1}, {...good, swing: NaN}, {...good, root: 12}, {...good, scale: "toString"},
    {...good, tracks: {...good.tracks, extra: good.tracks.kick}},
    {...good, tracks: {...good.tracks, kick: good.tracks.kick.slice(1)}},
    {...good, tracks: {...good.tracks, kick: [{note: 1, accent: false}, ...good.tracks.kick.slice(1)]}},
    {...good, tracks: {...good.tracks, bass: [{note: 15, accent: false}, ...good.tracks.bass.slice(1)]}},
    {...good, tracks: {...good.tracks, bass: [{note: 0, accent: 1}, ...good.tracks.bass.slice(1)]}},
    {...good, tracks: {...good.tracks, bass: [{note: 0, accent: false, x: 1}, ...good.tracks.bass.slice(1)]}},
  ];
  for (const x of bad) assert.throws(() => M.validatePattern(x), undefined, JSON.stringify(x)?.slice(0, 80));
  const {kick, ...rest} = good.tracks;
  assert.throws(() => M.validatePattern({...good, tracks: rest}));
});

test("Undo and redo walk back and forward through workspaces, and a new edit drops the redo branch", () => {
  const w0 = M.workspace(), w1 = M.fork(w0), w2 = M.edit(w1, p => M.toggle(p, "kick", 1));
  let h = M.record(M.record(M.history(), w0), w1);
  let r = M.undo(h, w2);
  assert.equal(r.ws, w1);
  r = M.undo(r.h, r.ws);
  assert.equal(r.ws, w0);
  assert.equal(M.undo(r.h, r.ws), null);
  r = M.redo(r.h, r.ws);
  assert.equal(r.ws, w1);
  h = M.record(r.h, r.ws);
  assert.equal(M.redo(h, w2), null);
  let small = M.history(2);
  for (const w of [w0, w1, w2]) small = M.record(small, w);
  assert.deepEqual(small.past, [w1, w2]);
});

test("Saving appends versions only on change, keeps a bounded history, and reopens any version exactly", () => {
  let lib = L.emptyLibrary();
  let ws = M.workspace();
  let r = L.save(lib, ws, 1000, "first-id");
  assert.equal(r.saved, true);
  lib = r.library; ws = r.ws;
  assert.equal(ws.composition, "first-id");
  assert.equal(L.unsaved(lib, ws), false);
  assert.equal(L.save(lib, ws, 2000).saved, false);
  const v1 = ws.a;
  ws = M.fork(ws);
  ws = M.edit(ws, p => M.toggle(p, "kick", 1));
  assert.equal(L.unsaved(lib, ws), true);
  r = L.save(lib, ws, 3000);
  lib = r.library;
  assert.equal(lib.compositions.length, 1);
  assert.deepEqual(lib.compositions[0].versions.map(v => v.at), [1000, 3000]);
  const first = L.open(lib, "first-id", 0);
  assert.deepEqual(first.a, v1);
  assert.equal(first.b, null);
  const latest = L.open(lib, "first-id");
  assert.ok(M.samePattern(latest.b, ws.b));
  r = L.save(lib, {...latest, name: "Renamed"}, 4000);
  assert.equal(r.saved, true, "a rename alone must be saved");
  lib = r.library;
  for (let i = 0; i < L.VERSIONS_KEPT + 5; i++) {
    lib = L.save(lib, M.edit({...latest, name: "Renamed"}, p => M.setTempo(p, 60 + i)), 5000 + i).library;
  }
  const versions = lib.compositions[0].versions;
  assert.equal(versions.length, L.VERSIONS_KEPT);
  assert.equal(versions.at(-1).a.tempo, 60 + L.VERSIONS_KEPT + 4);
});

test("A library survives storage, and an unreadable one is set aside instead of overwritten", () => {
  const store = new Memory();
  const lib = L.save(L.emptyLibrary(), M.workspace(), 1000, "a1").library;
  L.persist(store, lib);
  assert.deepEqual(L.load(store).library, lib);

  const corrupt = JSON.parse(store.getItem(L.KEY));
  corrupt.compositions[0].versions[0].a.tracks.kick[0] = {note: 3, accent: true};
  const raw = JSON.stringify(corrupt);
  const broken = new Memory({[L.KEY]: raw});
  const loaded = L.load(broken, 42);
  assert.deepEqual(loaded.library.compositions, []);
  assert.match(loaded.problem, /kick step 1/);
  assert.equal(broken.getItem(L.KEY + ".unreadable.42"), raw);
  assert.equal(broken.getItem(L.KEY), null);

  const blocked = {getItem() { throw new Error("denied"); }};
  assert.equal(L.load(blocked).blocked, true);
  assert.throws(() => L.persist(new Memory(), {...lib, compositions: [lib.compositions[0], lib.compositions[0]]}), /Duplicate/);
});

test("A downloaded file opens back to the same A and B, and foreign files are refused", () => {
  let ws = M.edit(M.fork(M.workspace()), p => M.toggle(p, "keys", 0));
  ws = {...ws, name: "Night\u0007 Swim  "};
  const back = L.fromFile(L.toFile(ws));
  assert.equal(back.name, "Night Swim");
  assert.deepEqual(back.a, ws.a);
  assert.deepEqual(back.b, ws.b);
  assert.equal(back.composition, null);
  assert.throws(() => L.fromFile("not json"), /not JSON/);
  assert.throws(() => L.fromFile(JSON.stringify({format: "loops.file", version: 2})), /version/);
  assert.throws(() => L.fromFile(JSON.stringify({...JSON.parse(L.toFile(ws)), a: {...ws.a, tempo: 400}})), /Tempo/);
  assert.equal(L.fileName("Night Swim / take 2!"), "night-swim-take-2");
});
