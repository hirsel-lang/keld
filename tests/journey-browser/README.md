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
The host supplies the published Hirsel UI application and its live binding.
The test neither starts a service nor provisions access.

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
and all logical cells, rotates to 844 × 390 and back, and drags a 16-cell
stroke as Ben. Use a fresh drawing with a common unused colour on row 4,
columns 3–18. Jo goes offline and leaves the document to close existing
connections. Ada paints while Jo is away. Jo returns to the same board,
checks both earlier strokes and Ada's update, and paints again. This tests
browser reconnection. Host restart and loss of a committed reply are separate
host operations.

Exit zero applies only to the requested check. Stderr names a fresh
`~/.cache/hirsel-scratch/keld-browser-*` directory with one JSON result per
participant. Evidence contains no pages, QR images, URLs or browser profiles.

For a short independent browser check, run
`node tests/journey-browser/home.mjs`. It serves the checked-in Home and
Canvas files with no Hub or catalog. It checks unavailable state, independent
zoom, touch, rotation and reconnect. It cannot establish a live Mosaic result.
