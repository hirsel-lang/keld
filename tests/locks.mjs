import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {readInventory} from "../dev/bindings/locks.js";
import {problem} from "../dev/bindings/wire.js";

const path = fileURLToPath(new URL("../dev/analysis/inputs", import.meta.url));
const cache = new Map();

export function inspectLock(bytes) {
  const key = Buffer.from(bytes).toString("base64");
  if (!cache.has(key)) {
    const output = execFileSync(process.env.HIRSEL || "hirsel", ["run", path, "--frozen"], {input: bytes});
    cache.set(key, JSON.parse(output));
  }
  const answer = cache.get(key);
  if (answer.error) throw problem("invalid", answer.error);
  return readInventory(answer.ok.scope);
}
