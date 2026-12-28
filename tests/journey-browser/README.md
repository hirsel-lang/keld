# Keld browser journey

From the repository root, install the pinned Playwright client and QR/PNG
decoders. Use a sandbox-capable Chrome for Testing via `CHROME` or the
installed Hirsel browser.

```
npm ci
npm ci --prefix tests/journey-browser
node tests/journey-browser/run.mjs < "$KELD_DRAW_INPUT"
```

The input is one JSON line with three strings, `{"ada":"…","ben":"…","jo":"…"}`.
Use the paired Mosaic board for Ada and separate invitations or paired
board links for Ben and Jo. Each must open in a fresh browser context.
After acceptance the board URL must be reloadable in that same context.
Each board link opens the parent host page. It embeds the created App on its
own origin in an iframe titled `Mosaic` and supplies the authorized
[board port](../../mosaic/web/README.md). The invitation controls stay on
the parent page.
The test neither starts a service nor provisions access.

For a focused restart exercise on a fresh board, supply `ada` and `jo`
links on one JSON line to `node tests/mosaic.live.mjs drive`. It checks a
guest touch stroke, owner undo, replay and a new write. After the host
restarts, supply a fresh `ada` link to `node tests/mosaic.live.mjs verify`.
It checks the retained cells and history before the next owner write.

## Check the invitation UI separately

Build both pages with `node invitation-ui/build.mjs` and `node mosaic/ui/build.mjs`, then run
`node tests/journey-browser/invitation.mjs`. Chromium renders the built
Hirsel UI, scans the QR pixels and opens the decoded link in Jo's touch
context. A test client supplies the invitation and independent decisions.
The check covers review, rotation, one acceptance, recovery and a touch stroke
through the cross-origin guest frame and a real MessagePort against an in-memory board.
It cannot prove delivery or redemption on an installed host.

## Join from a displayed invitation

The journey driver can keep the same process open through Join and Draw.
Start `node tests/journey-browser/run.mjs join` and write the same line,
but set `jo` to the issuer's **QR display page**. The browser opens it in
Ada's context and decodes the rendered image named “Invitation QR” in memory.
Only the decoded address is opened in Jo's context. Invitations expose
“Accept invitation”, “Recover invitation” when needed, the “Mosaic accepted”
status and “Open Mosaic” in the same tab.

Stdout emits `joined` once Jo has seen acceptance and opened the live board.
Send a second line, `continue` for Draw or `stop` to finish Join alone.
Closing the pipe before that command fails the check. The host independently
checks the issuer decisions, transport interruption and durable receipts.

## What Draw observes

The browser reads all 432 “Cell N colour C” buttons through the accessibility
mirror and uses their screen coordinates to drive the visible canvas. Ben
enables “Grid” and “Accessible palette”. Jo taps a cell on a 390 × 844,
DPR 2 touch-enabled Chromium viewport. The test compares the rendered colour
and all logical cells and rotates to 844 × 390 and back.

Give Ben and Jo distinct invitations scoped to small strokes. Ben uses the
mouse on row 4 and Jo uses a single Chromium touch contact on row 6. Each
drags across 16 cells starting at column 3, then across 17 with another
colour. Use a fresh board with an unused colour for each segment. All three
views must show the same 432 cells and absolute “Board version N” status.
Only Ada has history access and must see one new 16-tile entry.
The longer drag must produce a new receiver alert named “Stroke
refused: small stroke limit is 16 cells”. Silence, a generic error, or
unchanged cells alone fail. All three views must retain the previous cells
and version. Each attempt records a browser-local operation number, actor
and ordered changes (index, previous colour and requested colour). Browser
readback is separate from the host's authorized and durable checks.

Jo goes offline and leaves the document to close existing
connections. Ada paints while Jo is away. Jo returns to the same board,
checks all earlier accepted strokes and Ada's update, and paints again. This tests
browser reconnection. Host restart and loss of a committed reply are separate
host operations.

Exit zero applies only to the requested check. Stderr names a fresh
`~/.cache/hirsel-scratch/keld-browser-*` directory with one JSON result per
participant. Evidence contains no pages, QR images, URLs or browser profiles.

For a short independent browser check, build [Home](../../home/README.md)
with `node home/build.mjs`, then run `node tests/journey-browser/home.mjs`.
It serves the staged Hirsel UI Home and Canvas files with no Hub or catalog. It checks unavailable state, independent
zoom, touch, rotation and reconnect. It cannot establish a live Mosaic result.
