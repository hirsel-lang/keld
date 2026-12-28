import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, encode, ByteMap, pathProblem } from "../web/lib/text.js";
import { treeDigest, emptyTreeDigest, sha256, applyWrites } from "../web/lib/digest.js";
import {treeRev} from "./codebase-fixture.mjs";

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
    assert.ok(!doc.text.includes("\r"), "display text only uses \\n");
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
  assert.equal(treeRev([]), "f2d713378755574141937f258ca83888196d54889ed12358a1f29c126c46bf53");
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
