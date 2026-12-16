import {checkAbort, problem} from "./wire.js";

export function readInventory({members, pins}) {
  const names = new Map([["ws", ""]]);
  for (const [dir, id] of members) names.set(dir === "." ? "ws" : "ws/" + dir, id);
  for (const [root, id] of pins) names.set("@" + root, id);
  const dirs = members.map(([dir]) => dir).sort();
  const roots = pins.map(([root]) => root).sort();
  return {dirs, roots, names};
}

export async function inspectLock(compiler, content, options) {
  checkAbort(options);
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  if (content.byteLength > 245760) throw problem("too_large", "The lock exceeds the browser call limit.");
  const answer = await compiler.call("inspect_lock", {content}, options);
  checkAbort(options);
  return readInventory(answer);
}
