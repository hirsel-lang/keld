import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require = createRequire(new URL("../../tests/journey-browser/package.json", import.meta.url));
const decode = require("jsqr");
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = Buffer.concat(chunks);
let pos = 0;
const sizes = [17, 106, 135, 231, 512, 1024, 2953, 135, 1024, 2953];
for (const size of sizes) {
  const end = input.indexOf(10, pos);
  assert.ok(end > pos && end - pos <= 4, "Missing QR frame for input size " + size);
  const side = Number(input.toString("ascii", pos, end));
  assert.ok(Number.isInteger(side) && side > 0 && side <= 780);
  pos = end + 1;
  const length = side * side * 4;
  assert.ok(pos + length <= input.length);
  const pixels = new Uint8ClampedArray(input.buffer, input.byteOffset + pos, length);
  const found = decode(pixels, side, side, {inversionAttempts: "dontInvert"});
  assert.ok(found?.data === "https://x.test/".padEnd(size, "a"), "QR mismatch at " + size + " bytes");
  pos += length;
}
assert.equal(pos, input.length);
console.log("Decoded all " + sizes.length + " synthetic invitation links from rendered QR pixels.");
