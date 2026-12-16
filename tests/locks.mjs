import {spawnSync} from "node:child_process";
import {readInventory} from "../dev/bindings/locks.js";
import {problem} from "../dev/bindings/wire.js";

export function inspectLock(bytes) {
  const result = spawnSync(process.env.HIRSEL || "hirsel", ["lock", "inspect", "--stdin", "--json"], {input: bytes});
  if (result.error) throw result.error;
  const reply = JSON.parse(result.stdout);
  if (result.status !== 0) throw problem("invalid", reply.error.message);
  const {locals, pins} = reply.result.inventory;
  return readInventory({
    members: locals.filter(row => row.identity !== null).map(row => [row.directory, row.identity]),
    pins: pins.map(row => [row.root, row.identity]),
  });
}
