# Mosaic board port

Serve the bundled view in an iframe titled `Mosaic` on the created App's own
origin. Install the parent listener before navigating the frame. Check
`event.source === iframe.contentWindow` and the exact installed site origin.
The frame sends `{type: "mosaic-ready"}` once. Reply to that window at that
origin with `{type: "mosaic-connect"}` and transfer one end of a new
`MessageChannel`. Only the first such message from the frame's parent is used.
The parent keeps the other end and all host authority. Never send a service
address, credential, grant or key to the frame.

Each request is `{id, op, args}`. Reply on the port with `{id, value}` or
`{id, error: {code, message}}`. Echo the string ID. Send plain structured
clones, including `bigint` for u64, numbers for u32/u8 and `Uint8Array` for
bytes. Do not JSON encode or transfer the buffers. The parent resolves the
approved offer, supplies the host session and unwraps Runner's answer.
Select the exact [offer](../place/offers.hirsel) for each operation on member
`mosaic`, interface `drawing`. Supply `role: "owner"` on open only with
history access. A board without that field uses its own acknowledged
strokes for undo and never requests history.

| op | args | value |
| --- | --- | --- |
| `open` | `null` | `{board: {version, cells}, role?: "owner"}` from an authorized `board_read`. Start delivery on this same port. |
| `stroke` | `{request, device, pixels: [{at, from, to}]}` | Hirsel `Result[Outcome, MosaicError]` from the approved `paint_full` or `sketch_small`. |
| `undo` | `{request, device, stroke}` | Same result from `undo_own`. The target is a zero-based stroke ID. |
| `history` | `before` (bigint) | The successful `history_read` list, newest first. Owner only. |
| `close` | `null` | Stop delivery and release the session. No reply is needed. |

Push `{op: "board", value: {version, cells}}` after opening and whenever
the board advances. Supply all 432 row-major colour bytes. Recheck access
for each read. On withdrawal or feed failure stop delivery and send
`{op: "board", error: {code, message}}`. End delivery on frame teardown too.

For writes, send `{tag: "Ok", value: {tag: "Applied", value: {stroke, version}}}`
or use `Clashed` with `{version, cells}` (indices). A receiver refusal is
`{tag: "Error", value: {tag: "Invalid", value: "small stroke limit is 16 cells"}}`
or the corresponding `Forbidden`, `Missing`, `Stale` or `Store` variant.
A host denial uses `error.code = "forbidden"`. An uncertain write uses
`"unknown_outcome"`. Only a definitive receiver result or host refusal
settles a request. Never infer success from a board push or history match.

Write IDs are the lower-case hex of the 16 request bytes. A retry sends
the same ID and unchanged arguments. Use those bytes as the host operation
and retain the same approval, selection, arguments and issued request for
recovery. A timeout is unconfirmed. Never reissue as a fresh stroke.
Read and close IDs start with `r` and are local to the port.

For history, start with the live board version. Each row has `version`,
`artist` (opaque subject bytes), `request`, `device`, `pixels`, `undoes`
and `undone_by`. Options are `{tag: "None"}` or `{tag: "Some", value: id}`.
The next cursor is the final row's version minus one. Stop at zero, an
empty page or the 96-stroke retention boundary.

Use `export_drawing` to copy only the current 432 colour bytes. The
`import_drawing` offer initializes a blank board once, at version zero,
without carrying over strokes or request IDs.

For an embedded client, call `await mount(root, {home, open})` from
[app.js](app.js). The optional `home` callback returns to Home. Each
`await open()` returns an adapter with optional `role`, `watchBoard(next, fail)`
(immediate initial board, then updates, returns unsubscribe), `stroke(args)`,
`undo(args)`, owner-only `history(before)` and `close()`. The async methods
use the same arguments and values as the port. Call `unmount()` on exit.

## Check a restart

On a fresh board, provide two authorized launch links on one JSON line
to `node tests/mosaic.live.mjs drive`. Use `ada` for the owner and `jo`
for a touch device with drawing access and no history. The check paints
from both devices, undoes a stroke and replays history. After restarting
the host, supply a fresh `ada` link to `node tests/mosaic.live.mjs verify`
to check the retained cells and history before the next write.
