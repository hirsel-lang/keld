// Compositions saved in this browser only (localStorage). Nothing here leaves the device.
// Every read is validated; a library that cannot be read is set aside, never overwritten.
import {validateWorkspace, cleanName, sameWorkspace, FORMAT as PATTERN_FORMAT, VERSION as PATTERN_VERSION} from "./model.js";

export const KEY = "loops.library.v1";
export const DRAFT_KEY = "loops.draft.v1";
export const FORMAT = "loops.library";
export const VERSION = 1;
export const VERSIONS_KEPT = 40;
export const FILE_FORMAT = "loops.file";

function fail(message) { throw new Error(message); }

export function emptyLibrary() { return {format: FORMAT, version: VERSION, compositions: []}; }

function validVersion(v) {
  if (!v || typeof v !== "object") fail("Version is not an object");
  if (!Number.isSafeInteger(v.at) || v.at < 0) fail("Version time missing");
  const ws = validateWorkspace({name: "x", a: v.a, b: v.b, active: "a", composition: null});
  return {at: v.at, a: ws.a, b: ws.b};
}

export function validateLibrary(x) {
  if (!x || typeof x !== "object" || x.format !== FORMAT) fail("Not a Loops library");
  if (x.version !== VERSION) fail("Unsupported library version");
  if (!Array.isArray(x.compositions)) fail("Compositions missing");
  const seen = new Set();
  const compositions = x.compositions.map(c => {
    if (!c || typeof c !== "object" || typeof c.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(c.id)) fail("Bad composition id");
    if (seen.has(c.id)) fail("Duplicate composition id");
    seen.add(c.id);
    if (typeof c.name !== "string") fail("Composition name missing");
    if (!Array.isArray(c.versions) || c.versions.length < 1 || c.versions.length > VERSIONS_KEPT) fail("Composition versions malformed");
    const versions = c.versions.map(validVersion);
    for (let i = 1; i < versions.length; i++) if (versions[i].at < versions[i - 1].at) fail("Versions out of order");
    return {id: c.id, name: cleanName(c.name), versions};
  });
  return {format: FORMAT, version: VERSION, compositions};
}

// Returns {library, problem}. A problem means the stored text was set aside under a backup key.
export function load(storage, now = Date.now()) {
  let text;
  try { text = storage.getItem(KEY); } catch { return {library: emptyLibrary(), problem: "This browser blocks local storage, so saving is unavailable.", blocked: true}; }
  if (text === null) return {library: emptyLibrary(), problem: null};
  try {
    return {library: validateLibrary(JSON.parse(text)), problem: null};
  } catch (e) {
    const backup = `${KEY}.unreadable.${now}`;
    try { storage.setItem(backup, text); storage.removeItem(KEY); } catch { /* keep original in place */ }
    return {library: emptyLibrary(), problem: `Saved loops could not be read (${e.message}). The old data was kept aside as “${backup}”.`};
  }
}

export function persist(storage, library) {
  const checked = validateLibrary(library);
  storage.setItem(KEY, JSON.stringify(checked));
  return checked;
}

export function newId(now = Date.now(), random = Math.random) {
  return now.toString(36) + "-" + Math.floor(random() * 36 ** 6).toString(36).padStart(6, "0");
}

// Saves the workspace as a new version. Returns {library, ws, saved}; saved is false
// when nothing changed since the newest version.
export function save(library, ws, now = Date.now(), id = newId(now)) {
  const existing = ws.composition && library.compositions.find(c => c.id === ws.composition);
  const version = {at: now, a: ws.a, b: ws.b};
  if (existing) {
    const last = existing.versions.at(-1);
    const unchanged = existing.name === ws.name && sameWorkspace({name: ws.name, a: last.a, b: last.b}, ws);
    if (unchanged) return {library, ws, saved: false};
    const versions = [...existing.versions, version].slice(-VERSIONS_KEPT);
    const updated = {...existing, name: ws.name, versions};
    const compositions = [updated, ...library.compositions.filter(c => c !== existing)];
    return {library: {...library, compositions}, ws, saved: true};
  }
  const composition = {id, name: ws.name, versions: [version]};
  return {library: {...library, compositions: [composition, ...library.compositions]}, ws: {...ws, composition: id}, saved: true};
}

export function remove(library, id) {
  return {...library, compositions: library.compositions.filter(c => c.id !== id)};
}

export function open(library, id, index = -1) {
  const c = library.compositions.find(x => x.id === id);
  if (!c) fail("Composition not found");
  const v = c.versions.at(index);
  if (!v) fail("Version not found");
  return {name: c.name, a: v.a, b: v.b, active: "a", composition: c.id};
}

// True when the workspace differs from the newest saved version of its composition.
export function unsaved(library, ws) {
  if (!ws.composition) return true;
  const c = library.compositions.find(x => x.id === ws.composition);
  if (!c) return true;
  const last = c.versions.at(-1);
  return !(c.name === ws.name && sameWorkspace({name: c.name, a: last.a, b: last.b}, ws));
}

// ---------- Draft (the working copy, so a reload does not lose edits) ----------

export function loadDraft(storage) {
  try {
    const text = storage.getItem(DRAFT_KEY);
    return text === null ? null : validateWorkspace(JSON.parse(text));
  } catch { return null; }
}
export function saveDraft(storage, ws) {
  try { storage.setItem(DRAFT_KEY, JSON.stringify(ws)); return true; } catch { return false; }
}
export function clearDraft(storage) { try { storage.removeItem(DRAFT_KEY); } catch { /* ignore */ } }

// ---------- Portable file ----------

export function toFile(ws, now = Date.now()) {
  return JSON.stringify({format: FILE_FORMAT, version: VERSION, exported: new Date(now).toISOString(),
    name: ws.name, a: ws.a, b: ws.b, pattern: {format: PATTERN_FORMAT, version: PATTERN_VERSION}}, null, 1);
}

export function fromFile(text) {
  let x;
  try { x = JSON.parse(text); } catch { fail("The file is not JSON"); }
  if (!x || x.format !== FILE_FORMAT) fail("Not a Loops file");
  if (x.version !== VERSION) fail("Unsupported Loops file version");
  return validateWorkspace({name: x.name, a: x.a, b: x.b ?? null, active: "a", composition: null});
}

export function fileName(name) {
  return (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "loop");
}
