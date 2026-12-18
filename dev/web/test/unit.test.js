// Pure-logic tests for the workbench libraries. Run: node --test dev/web/test/
// Expected values come from the Codebase spec, SHA-256, hand derivation
// or brute-force reference implementations, never from the code under test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, encode, ByteMap, pathProblem } from "../../../web/lib/text.js";
import { treeDigest, emptyTreeDigest, sha256, applyWrites } from "../../../web/lib/digest.js";
import { diffLines, hunks, merge3 } from "../lib/diff.js";
import { tokenize } from "../lib/hirsel.js";

const u8 = (s) => new TextEncoder().encode(s);
const bytes = (...xs) => new Uint8Array(xs);

// ── text round trip: a save must write back exactly the bytes it read ────────

test("decode→encode reproduces LF, CRLF and BOM files byte for byte", () => {
  const cases = [
    u8("fn main() {\n  1\n}\n"),
    u8("line one\r\nline two\r\n"),
    new Uint8Array([0xef, 0xbb, 0xbf, ...u8("é\r\nx")]),
    u8("no trailing newline"),
    u8(""),
  ];
  for (const b of cases) {
    const doc = decode(b);
    assert.equal(doc.kind, "text");
    assert.ok(!doc.text.includes("\r"), "the editor only sees \\n");
    assert.deepEqual(encode(doc, doc.text), b);
  }
});

test("an edit to a CRLF+BOM file keeps its spelling", () => {
  const doc = decode(new Uint8Array([0xef, 0xbb, 0xbf, ...u8("a\r\nb\r\n")]));
  assert.deepEqual(encode(doc, "a\nX\nb\n"), new Uint8Array([0xef, 0xbb, 0xbf, ...u8("a\r\nX\r\nb\r\n")]));
});

test("mixed line endings are not editable in place (an edit would rewrite unrelated lines)", () => {
  assert.equal(decode(u8("a\r\nb\nc")).editable, false);
  assert.equal(decode(u8("a\rb")).editable, false);
});

test("invalid UTF-8 and NUL bytes open as binary, never as lossy text", () => {
  assert.equal(decode(bytes(0x61, 0xff, 0x62)).kind, "binary");
  assert.equal(decode(bytes(0xc3)).kind, "binary"); // truncated sequence
  assert.equal(decode(bytes(0x61, 0x00, 0x62)).kind, "binary");
});

// ── byte offsets: compiler ranges and Conversation selections are byte offsets ─────

test("mixed line endings stay aligned to the saved bytes in read-only selections", () => {
  const doc = decode(u8("é\r\na\nb\rc\r\nd"));
  assert.equal(doc.text, "é\na\nb\nc\nd");
  const map = new ByteMap(doc, doc.text);
  const bytes = [0, 2, 4, 5, 6, 7, 8, 9, 11, 12];
  for (const [index, byte] of bytes.entries()) {
    assert.equal(map.byte(index), byte);
    assert.equal(map.index(byte), index);
  }
  assert.equal(map.index(10), 8);
  assert.equal(map.totalBytes, 12);
});

test("ByteMap converts hand-computed offsets across multibyte text, BOM and CRLF", () => {
  // bytes: EF BB BF | 'a' | C3 A9 (é) | 0D 0A | F0 9F 98 80 (😀) | 'b'
  //        0..2       3     4..5        6..7    8..11              12
  const raw = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xa9, 0x0d, 0x0a, 0xf0, 0x9f, 0x98, 0x80, 0x62]);
  const doc = decode(raw);
  const text = doc.text; // "aé\n😀b" → indices a0 é1 \n2 😀3,4 b5
  assert.equal(text, "aé\n😀b");
  const m = new ByteMap(doc, text);
  const pairs = [[0, 3], [1, 4], [2, 6], [3, 8], [5, 12], [6, 13]];
  for (const [index, byte] of pairs) {
    assert.equal(m.byte(index), byte, `byte(${index})`);
    assert.equal(m.index(byte), index, `index(${byte})`);
  }
  assert.deepEqual(m.position(5), { line: 2, column: 3 });
  // an offset inside a character snaps forward to the next boundary
  assert.equal(m.index(5), 2);
  assert.equal(m.index(10), 5);
});

// ── tree digest: how every save is verified offline ──────────────────────────

test("the empty tree digest matches the value published in dev/codebase/API.md", async () => {
  assert.equal(await emptyTreeDigest(), "f2d713378755574141937f258ca83888196d54889ed12358a1f29c126c46bf53");
  assert.equal(await treeDigest([]), "f2d713378755574141937f258ca83888196d54889ed12358a1f29c126c46bf53");
});

test("treeDigest matches an independent SHA-256 computation, including UTF-8 path order", async () => {
  // "z～" (U+FF5E, EF BD BE) sorts before "z😀" (F0 ...) in UTF-8 byte order,
  // the reverse of UTF-16 code-unit order. Oracle: SHA-256 over the
  // spec's byte layout (see the report for the script).
  const files = { "a.txt": u8("#!/bin/sh\n"), "a/b.hirsel": u8("hello\n"), "z～": u8("target"), "z\u{1F600}": u8("") };
  const kinds = { "a.txt": "executable", "a/b.hirsel": "file", "z～": "symlink", "z\u{1F600}": "file" };
  const entries = [];
  for (const path of ["z\u{1F600}", "a/b.hirsel", "z～", "a.txt"]) {
    entries.push({ path, kind: kinds[path], file: await sha256(files[path]), size: files[path].length });
  }
  assert.equal(await treeDigest(entries), "b735a03d96562328dcaa6722d18e3f05b2b69a4e5d0c93560f5aa5eac9fceda6");
});

test("applyWrites then treeDigest predicts the tree a guarded write produces", async () => {
  const f = async (s) => ({ file: await sha256(u8(s)), size: u8(s).length });
  const before = [
    { path: "a.txt", kind: "executable", ...(await f("#!/bin/sh\n")) },
    { path: "gone", kind: "file", ...(await f("x")) },
    { path: "z\u{1F600}", kind: "file", ...(await f("")) },
  ];
  const after = applyWrites(before, [
    { path: "gone", delete: true },
    { path: "a/b.hirsel", kind: "file", ...(await f("hello\n")) },
    { path: "z～", kind: "symlink", ...(await f("target")) },
  ]);
  assert.equal(await treeDigest(after), "b735a03d96562328dcaa6722d18e3f05b2b69a4e5d0c93560f5aa5eac9fceda6");
});

// ── line diff ────────────────────────────────────────────────────────────────

function lcsLength(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  return dp[0][0];
}

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

test("diffLines is a valid, minimal edit script (checked against brute-force LCS)", () => {
  const r = rng(7);
  for (let n = 0; n < 400; n++) {
    const a = Array.from({ length: Math.floor(r() * 9) }, () => "abc"[Math.floor(r() * 3)]);
    const b = Array.from({ length: Math.floor(r() * 9) }, () => "abc"[Math.floor(r() * 3)]);
    const ops = diffLines(a, b);
    const ra = [], rb = [];
    let eq = 0;
    for (const o of ops) {
      if (o.op !== "+") ra.push(a[o.a]);
      if (o.op !== "-") rb.push(b[o.b]);
      if (o.op === "=") { eq++; assert.equal(a[o.a], b[o.b]); }
    }
    assert.deepEqual(ra, a);
    assert.deepEqual(rb, b);
    assert.equal(eq, lcsLength(a, b), `${a.join("")} → ${b.join("")}`);
  }
});

test("hunks carry unified-diff headers (hand derived)", () => {
  const a = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
  const b = ["1", "2", "3", "4", "X", "6", "7", "8", "9", "10", "11"];
  // context 1: change at line 5 → @@ -4,3 +4,3 @@ ; append after 10 → @@ -10,1 +10,2 @@
  const hs = hunks(a, b, 1).map((h) => [h.aStart, h.aLen, h.bStart, h.bLen]);
  assert.deepEqual(hs, [[4, 3, 4, 3], [10, 1, 10, 2]]);
  // a pure insertion into an empty file starts at 0 on the old side, like diff -u
  assert.deepEqual(hunks([], ["x"], 3).map((h) => [h.aStart, h.aLen, h.bStart, h.bLen]), [[0, 0, 1, 1]]);
});

// ── three-way merge: the recovery path after a competing write ───────────────

const flat = (regions) => regions.flatMap((r) => (r.ok ? r.ok : [`<<${r.conflict.mine.join("|")}//${r.conflict.theirs.join("|")}>>`]));

test("merge3 combines edits to different lines and flags the same line changed two ways", () => {
  const base = ["a", "b", "c", "d", "e"];
  assert.deepEqual(flat(merge3(base, ["A", "b", "c", "d", "e"], ["a", "b", "c", "d", "E"])), ["A", "b", "c", "d", "E"]);
  assert.deepEqual(flat(merge3(base, ["a", "b", "M", "d", "e"], ["a", "b", "T", "d", "e"])), ["a", "b", "<<M//T>>", "d", "e"]);
  // identical change on both sides is not a conflict
  assert.deepEqual(flat(merge3(base, ["a", "X", "c", "d", "e"], ["a", "X", "c", "d", "e"])), ["a", "X", "c", "d", "e"]);
  // a deletion on one side and an edit elsewhere on the other
  assert.deepEqual(flat(merge3(base, ["a", "c", "d", "e"], ["a", "b", "c", "d", "E"])), ["a", "c", "d", "E"]);
});

test("merge3 laws: one-sided changes pass through unchanged (random cases)", () => {
  const r = rng(11);
  const gen = () => Array.from({ length: Math.floor(r() * 8) }, () => "abcd"[Math.floor(r() * 4)]);
  for (let n = 0; n < 500; n++) {
    const base = gen(), x = gen();
    assert.deepEqual(flat(merge3(base, x, base)), x, "theirs unchanged → mine");
    assert.deepEqual(flat(merge3(base, base, x)), x, "mine unchanged → theirs");
    assert.deepEqual(flat(merge3(base, x, x)), x, "both made the same change");
  }
});

// ── path rules (dev/codebase/API.md) ─────────────────────────────────────────

test("pathProblem refuses what the Codebase refuses and accepts ordinary paths", () => {
  const bad = ["", "/abs", "a//b", "a/", "./a", "a/../b", "a\0b", "x".repeat(1025)];
  for (const p of bad) assert.ok(pathProblem(p, []), JSON.stringify(p.slice(0, 20)));
  assert.ok(pathProblem("é".repeat(513), []), "1026 UTF-8 bytes"); // 513 chars but 1026 bytes
  assert.equal(pathProblem("é".repeat(512), []), null);
  assert.ok(pathProblem("src", ["src/main.hirsel"]), "a file cannot shadow a directory");
  assert.ok(pathProblem("src/main.hirsel/x", ["src/main.hirsel"]), "a file cannot become a directory");
  assert.equal(pathProblem("src/main2.hirsel", ["src/main.hirsel"]), null);
  assert.equal(pathProblem("srcx", ["src/main.hirsel"]), null);
});

// ── highlighting ─────────────────────────────────────────────────────────────

test("keywords inside strings and comments are not highlighted as keywords", () => {
  const src = 'fn f() { let s = "if fn"; // return\n return }';
  const kinds = tokenize(src, "hirsel").map(([s, e, c]) => `${src.slice(s, e)}:${c}`);
  assert.ok(kinds.includes("fn:kw"));
  assert.ok(kinds.includes('"if fn":str'));
  assert.ok(kinds.includes("// return:com"));
  assert.ok(kinds.includes("return:ctl"));
  assert.equal(kinds.filter((k) => k.startsWith("if:")).length, 0);
});
