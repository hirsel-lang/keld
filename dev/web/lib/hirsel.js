// Lexical highlighting for Hirsel source, following the keyword sets in the
// toolchain's tree-sitter highlights (editors/tree-sitter-hirsel/queries).
// Highlighting is presentation only; the compiler is the authority on meaning.

const KEYWORDS = new Set(
  "fn type let const pub pkg opaque cold resource scoped region bound where in take mut copy view bytes clone drop grant own removed steps via waits was".split(" "),
);
const CONTROL = new Set("if else match for while loop limit forever break continue return".split(" "));
const BUILTIN = new Set("u8 u16 u32 u64 i8 i16 i32 i64 f32 f64 bool int string".split(" "));
const BOUNDS = new Set("plain shareable send cross key ordered integer float packed streamable codec inert".split(" "));
const CONSTANT = new Set("true false Ok Err Some None".split(" "));

/**
 * Tokens as [start, end, class] over string indices. Unclassified text is
 * left out; callers fill gaps as plain text.
 */
export function tokenize(text, lang) {
  if (lang !== "hirsel") return [];
  const out = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    // line comment
    if (c === 47 && text.charCodeAt(i + 1) === 47) {
      let e = text.indexOf("\n", i);
      if (e < 0) e = n;
      out.push([i, e, text.charCodeAt(i + 2) === 47 ? "doc" : "com"]);
      i = e;
      continue;
    }
    // string
    if (c === 34) {
      let e = i + 1;
      while (e < n) {
        const d = text.charCodeAt(e);
        if (d === 92) { e += 2; continue; }
        if (d === 34) { e++; break; }
        if (d === 10) break;
        e++;
      }
      out.push([i, e, "str"]);
      i = e;
      continue;
    }
    // char literal 'x'
    if (c === 39) {
      const m = /^'(?:\\.|[^'\\\n])'/.exec(text.slice(i, i + 8));
      if (m) { out.push([i, i + m[0].length, "str"]); i += m[0].length; continue; }
    }
    // attribute #[...]
    if (c === 35 && text.charCodeAt(i + 1) === 91) {
      let e = text.indexOf("]", i);
      const nl = text.indexOf("\n", i);
      if (e < 0 || (nl >= 0 && nl < e)) e = nl < 0 ? n : nl; else e++;
      out.push([i, e, "attr"]);
      i = e;
      continue;
    }
    // number with optional suffix
    if (c >= 48 && c <= 57) {
      const m = /^(?:0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?:[iuf](?:8|16|32|64))?/.exec(text.slice(i, i + 64));
      const len = m ? m[0].length : 1;
      out.push([i, i + len, "num"]);
      i += len;
      continue;
    }
    // identifier
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95) {
      let e = i + 1;
      while (e < n) {
        const d = text.charCodeAt(e);
        if ((d >= 65 && d <= 90) || (d >= 97 && d <= 122) || (d >= 48 && d <= 57) || d === 95) e++;
        else break;
      }
      const w = text.slice(i, e);
      let cls = null;
      if (KEYWORDS.has(w)) cls = "kw";
      else if (CONTROL.has(w)) cls = "ctl";
      else if (CONSTANT.has(w)) cls = "lit";
      else if (BUILTIN.has(w) || BOUNDS.has(w)) cls = "ty";
      else if (c >= 65 && c <= 90) cls = "ty";
      else {
        let k = e;
        while (k < n && text.charCodeAt(k) === 32) k++;
        if (text.charCodeAt(k) === 40 || (text.charCodeAt(k) === 91 && /^\[[A-Z]/.test(text.slice(k, k + 2)))) cls = "fn";
        else if (text.charCodeAt(e) === 46 && /[a-z_]/.test(text[e + 1] || "")) cls = "mod";
      }
      if (cls) out.push([i, e, cls]);
      i = e;
      continue;
    }
    i++;
  }
  return out;
}

export function languageOf(path) {
  if (path.endsWith(".hirsel")) return "hirsel";
  return "plain";
}
