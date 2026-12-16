// Content digests and the Codebase tree digest (dev/codebase/API.md).

const utf8 = new TextEncoder();
const TREE_HEADER = utf8.encode("hirsel-os/codebase/tree/1\n");
const KIND_BYTE = { file: 0x66, executable: 0x78, symlink: 0x6c };

export function hasDigest() {
  return Boolean(globalThis.crypto && globalThis.crypto.subtle);
}

export function toHex(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export async function sha256(bytes) {
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** Sort entries strictly by the UTF-8 bytes of their paths (not UTF-16 order). */
export function sortEntries(entries) {
  return entries
    .map((e) => ({ e, k: utf8.encode(e.path) }))
    .sort((x, y) => compareBytes(x.k, y.k))
    .map((x) => x.e);
}

/** Tree digest over entries `{path, kind, file}`. */
export async function treeDigest(entries) {
  const sorted = sortEntries(entries).map((e) => ({ k: utf8.encode(e.path), kind: KIND_BYTE[e.kind], file: fromHex(e.file) }));
  let len = TREE_HEADER.length;
  for (const s of sorted) len += s.k.length + 2 + 32;
  const buf = new Uint8Array(len);
  buf.set(TREE_HEADER, 0);
  let o = TREE_HEADER.length;
  for (const s of sorted) {
    buf.set(s.k, o); o += s.k.length;
    buf[o++] = 0;
    buf[o++] = s.kind;
    buf.set(s.file, o); o += 32;
  }
  return sha256(buf);
}

/**
 * Apply writes (with precomputed file digests) to entries.
 * writes: [{path, delete:true} | {path, kind, file, size}]
 */
export function applyWrites(entries, writes) {
  const map = new Map(entries.map((e) => [e.path, e]));
  for (const w of writes) {
    if (w.delete) map.delete(w.path);
    else map.set(w.path, { path: w.path, kind: w.kind, file: w.file, size: w.size });
  }
  return sortEntries([...map.values()]);
}

// Quadrant-block sigils: four glyphs from the first four hex digits, so equal
// revisions look equal at a glance. Index 0 is the empty cell.
const QUADRANTS = [" ", "▘", "▝", "▀", "▖", "▌", "▞", "▛", "▗", "▚", "▐", "▜", "▄", "▙", "▟", "█"];

export function sigil(hex, n = 4) {
  let s = "";
  for (let i = 0; i < n; i++) s += QUADRANTS[parseInt(hex[i] || "0", 16)];
  return s;
}

export function short(hex) {
  return hex ? hex.slice(0, 8) : "--------";
}

export function sameRef(a, b) {
  return Boolean(a && b && a.rev === b.rev && a.generation === b.generation);
}

export async function emptyTreeDigest() {
  return sha256(TREE_HEADER);
}
