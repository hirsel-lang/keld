# Keld invitations

This workspace builds a Hirsel UI page for an issued invitation. The issuer sees the
exact link as a QR code. The recipient reviews each issuer, application and scope
before accepting. The page has no issuing, pairing or authentication service.

## Install the page

Run `node invitation-ui/build.mjs` from the repository root with `HIRSEL` set to
the Hirsel compiler. The default fonts come from `journey-viewer/fonts`. To build
independently, set `HIRSEL_UI_FONTS` to the Hirsel UI showcase's `assets/fonts`
directory containing Geist Regular, Geist SemiBold and their OFL license.

Serve the contents of `invitation-ui/dist` on the trusted HTTPS origin. Use
`application/wasm` for the Wasm file. Allow same-origin modules, fetch and
WebAssembly compilation. The static entry displays **Invitation unavailable**
until an installed host supplies a client. Set `KELD_INVITATION_ENTRY` at build
time to the host's JS entry module. It runs beside `app.js` and calls
`await mount(document.querySelector("canvas"), client)` using the named
`mount` export from `./app.js`. Keep credentials and invitation data out of
the bundle. Resolve the current invitation through the host at runtime.

## Presentation contract

A client represents one invitation and one browser context. Its methods return
promises for complete snapshots. Keep the receipt and claimant identity in the
host client. The page never reconstructs grants from the display fields.

| Method | Host responsibility |
| --- | --- |
| `read()` | Obtain the review or current decisions without redeeming. |
| `accept(snapshot)` | Act on the exact unclaimed offers reviewed. Preserve each issuer's decision and original attempt identity. |
| `recover(snapshot)` | Read back the same attempt, including any independently committed results. |
| Optional `watch(update, offline)` | Send current snapshots in order, including withdrawal. Call `offline()` on lost contact. Return an unsubscribe function. |

`Snapshot` in [web.hirsel](web/web.hirsel) carries a display string `recipient`,
a string `url` and an array `entries`. Set `url` to the issued HTTPS link for
the issuer and the empty string for a guest. Supply a canonical URL of at most
2,953 bytes. Each entry has five strings.

- `issuer`, `app` and `scope` identify the issuer, application and exact offer
  for review.
- `outcome` uses `Unclaimed`, `Pairing`, `Disconnected`, `Withdrawing`,
  `Accepted`, `Refused` or the refusal reason from Keld invitations, including
  `Claimed`, `Revoked`, `Expired` and `Reselect`. Unrecognized states and
  unavailable issuers show as unavailable.
- `launch` is empty unless the host has an authorized HTTPS destination.
  The guest can only open an accepted entry. A failed read hides prior launches.

Capture the box of the **Invitation QR** image including the quiet zone.
Activate **Accept invitation** or choose **Not now** to dismiss locally.
**Recover invitation** requests readback after an interrupted reply. The
**Mosaic accepted** status and **Open Mosaic** button belong to their own
entry. Use canvas coordinates at the centre of a semantic button for touch.

## Focused pixel check

Install the journey's pinned jsQR with `npm ci --prefix tests/journey-browser`
from Keld's root. The following commands run from `invitation-ui` with the
same font files. Keep the pipe intact so the synthetic QR pixels stay in memory.

```bash
set -o pipefail
mkdir -p fonts
cp "${HIRSEL_UI_FONTS:-../journey-viewer/fonts}"/Geist-{Regular,SemiBold}.ttf fonts/
"$HIRSEL" build check --locked -o pixels
./pixels | node check/decode.mjs
```

This exercises the actual page and `ui_host_web` event and frame protocol
natively. It rasterizes the scene with `ui_test`, crops by the semantic image
bounds and decodes the resulting RGBA pixels independently. It covers portrait,
landscape controls, desktop QR sizes and per-entry results with synthetic
display input. Browser delivery and live authorization require the Wasm build
and a real host client.
