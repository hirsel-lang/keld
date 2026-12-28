import { test } from "node:test";
import assert from "node:assert/strict";
import { treeDigest, sha256 } from "../web/pages/lib/digest.js";
import {treeRev} from "./codebase-fixture.mjs";

const u8 = (s) => new TextEncoder().encode(s);

test("the empty tree digest matches the value published in dev/codebase/API.md", async () => {
  assert.equal(treeRev([]), "f2d713378755574141937f258ca83888196d54889ed12358a1f29c126c46bf53");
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
