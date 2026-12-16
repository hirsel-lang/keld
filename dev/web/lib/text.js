// Exact text round-tripping between file bytes and editor strings.
//
// A document remembers how its bytes were spelled (BOM, line ending) so that
// encode(doc, doc.text) reproduces the original bytes exactly. The editor only
// ever sees "\n" line breaks.

const BOM = [0xef, 0xbb, 0xbf];
const utf8 = new TextEncoder();
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const EDIT_LIMIT = 4 * 1024 * 1024; // bytes; larger text opens read-only

/**
 * @param {Uint8Array} bytes
 * @param {{preserveEndings?:boolean}} options Keep original line breaks for review.
 * @returns {{kind:"text", text:string, bom:boolean, eol:"lf"|"crlf", editable:boolean, reason?:string}
 *         | {kind:"mixed", text:string, bom:boolean, eol:"mixed", editable:false, reason:string, lineWidths?:Uint8Array}
 *         | {kind:"binary", size:number, editable:false, reason:string}}
 */
export function decode(bytes, { preserveEndings = false } = {}) {
  if (bytes.indexOf(0) !== -1) return { kind: "binary", size: bytes.length, editable: false, reason: "Contains NUL bytes" };
  const bom = bytes.length >= 3 && bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2];
  let raw;
  try {
    raw = strict.decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    return { kind: "binary", size: bytes.length, editable: false, reason: "Not valid UTF-8" };
  }
  let crlf = 0, lf = 0, cr = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 13) {
      if (raw.charCodeAt(i + 1) === 10) { crlf++; i++; } else cr++;
    } else if (c === 10) lf++;
  }
  if (cr > 0 || (crlf > 0 && lf > 0)) {
    const why = cr > 0 ? "Contains bare CR line breaks" : "Mixes CRLF and LF line breaks";
    const doc = { kind: "mixed", text: raw, bom, eol: "mixed", editable: false, reason: why };
    if (!preserveEndings) {
      doc.lineWidths = new Uint8Array(crlf + lf + cr);
      let line = 0;
      doc.text = raw.replace(/\r\n?|\n/g, (ending) => {
        doc.lineWidths[line++] = ending.length;
        return "\n";
      });
    }
    return doc;
  }
  const eol = crlf > 0 ? "crlf" : "lf";
  const text = !preserveEndings && eol === "crlf" ? raw.replace(/\r\n/g, "\n") : raw;
  const editable = bytes.length <= EDIT_LIMIT;
  const doc = { kind: "text", text, bom, eol, editable };
  if (!editable) doc.reason = "Larger than 4 MiB";
  return doc;
}

/** Encode editor text with the document's spelling. Mixed documents encode as LF (normalize). */
export function encode(doc, text) {
  const body = utf8.encode(doc.eol === "crlf" ? text.replace(/\n/g, "\r\n") : text);
  if (!doc.bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set(BOM, 0);
  out.set(body, 3);
  return out;
}

/** A fresh empty document for a new file. */
export function blankDoc() {
  return { kind: "text", text: "", bom: false, eol: "lf", editable: true };
}

export function bytesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function utf8Len(code) {
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/**
 * Maps between file byte offsets and string indices of a document's text.
 * Built once per text; line starts are cached so lookups scan one line.
 */
export class ByteMap {
  constructor(doc, text) {
    this.text = text;
    this.lead = doc.bom ? 3 : 0;
    this.nl = doc.eol === "crlf" ? 2 : 1;
    this.lineIndex = [0];
    this.lineByte = [this.lead];
    let byte = this.lead, line = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.codePointAt(i);
      if (c > 0xffff) i++;
      byte += c === 10 ? (doc.lineWidths?.[line++] ?? this.nl) : utf8Len(c);
      if (c === 10) {
        this.lineIndex.push(i + 1);
        this.lineByte.push(byte);
      }
    }
    this.totalBytes = byte;
  }

  /** String index for a byte offset; offsets inside a character or line break snap forward. */
  index(byte) {
    if (byte <= this.lead) return 0;
    if (byte >= this.totalBytes) return this.text.length;
    let lo = 0, hi = this.lineByte.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineByte[mid] <= byte) lo = mid; else hi = mid - 1;
    }
    let i = this.lineIndex[lo], b = this.lineByte[lo];
    while (b < byte && i < this.text.length) {
      const c = this.text.codePointAt(i);
      b += c === 10 ? this.nl : utf8Len(c);
      i += c > 0xffff ? 2 : 1;
    }
    return i;
  }

  /** Byte offset of a string index. */
  byte(index) {
    let lo = 0, hi = this.lineIndex.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineIndex[mid] <= index) lo = mid; else hi = mid - 1;
    }
    let i = this.lineIndex[lo], b = this.lineByte[lo];
    while (i < index && i < this.text.length) {
      const c = this.text.codePointAt(i);
      b += c === 10 ? this.nl : utf8Len(c);
      i += c > 0xffff ? 2 : 1;
    }
    return b;
  }

  /** 1-based line and column (in characters) of a string index. */
  position(index) {
    let lo = 0, hi = this.lineIndex.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineIndex[mid] <= index) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, column: index - this.lineIndex[lo] + 1 };
  }
}

/** Validate a path by the Codebase rules. Returns an error string or null. */
export function pathProblem(path, existing) {
  if (!path) return "Enter a path.";
  const len = utf8.encode(path).length;
  if (len > 1024) return "Paths are at most 1024 bytes.";
  if (path.includes("\0")) return "Paths cannot contain NUL.";
  if (path.startsWith("/")) return "Paths are relative; remove the leading /.";
  const parts = path.split("/");
  if (parts.some((p) => p === "")) return "Paths cannot have empty components.";
  if (parts.some((p) => p === "." || p === "..")) return "Paths cannot contain . or .. components.";
  for (const other of existing) {
    if (other === path) return "That path already exists.";
    if (other.startsWith(path + "/")) return `${path} is a directory here.`;
    if (path.startsWith(other + "/")) return `${other} is a file, so it cannot contain ${path}.`;
  }
  return null;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KiB`;
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}
