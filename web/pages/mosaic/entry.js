import {page, pages} from "../lib/keld.js";
import {problem} from "../lib/wire.js";
import {mount} from "./app.js";

export async function board(keld) {
  const allows = entry => keld.opens("mosaic", "mosaic/" + entry);
  if (!allows("board")) throw problem("forbidden", "Your key does not open the Mosaic board.");
  const wire = await keld.open("mosaic");
  const draw = allows("paint") ? "paint" : allows("sketch") ? "sketch" : null;
  return {
    watchBoard: (next, fail) => wire.follow("board", undefined, next, fail),
    ...(draw && {stroke: stroke => wire.call(draw, stroke)}),
    ...(allows("undo") && {undo: undo => wire.call("undo", undo)}),
    ...(allows("history") && {history: before => wire.read("history", before)}),
    close: () => wire.close(),
  };
}

if (typeof document !== "undefined") {
  page("Mosaic", (root, keld) => mount(root, {home: () => location.assign(pages.home), open: () => board(keld)}));
}
