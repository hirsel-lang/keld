import {page, pages} from "../lib/keld.js";
import {mount} from "./app.js";

// A key without `paint` draws through `sketch`, which Mosaic keeps small.
export async function board(keld) {
  const wire = await keld.open("mosaic");
  const draw = keld.opens("mosaic", "mosaic/paint") ? "paint" : "sketch";
  return {
    watchBoard: (next, fail) => wire.follow("board", undefined, next, fail),
    stroke: stroke => wire.call(draw, stroke),
    undo: undo => wire.call("undo", undo),
    ...(keld.opens("mosaic", "mosaic/history") && {history: before => wire.read("history", before)}),
    close: () => wire.close(),
  };
}

if (typeof document !== "undefined") {
  page("Mosaic", (root, keld) => mount(root, {home: () => location.assign(pages.home), open: () => board(keld)}));
}
