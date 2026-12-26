# Mosaic UI

This workspace pins Hirsel UI at `7ad464796a839051d949472b37637b2080811f8e`.
It has its own lock and test lock. The compute machine uses `ui_core`,
`ui_widgets`, `ui_text` and `ui_host_web`. The two bundled Geist faces and
their license come from the Hirsel UI showcase.

## Build and stage

From the Keld root with Node 22.16+ and the Hirsel 0.6 development toolchain:

```sh
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
node mosaic/ui/build.mjs
```

The build uses the locked package roots and places the matching compute SDK,
host, shaders and fonts in the generated `mosaic/web/ui/` directory. Stage
the complete `mosaic/web` directory as `input/mosaic/web`. Follow the
[Mosaic bundle instructions](../../bundle/README.md) to add the reviewed
`bindings/` modules and the generated Place client at `sdk/mosaic/`.
Serve JS modules, Wasm as `application/wasm`, TTF fonts and WGSL on the same
origin. Permit same-origin fetch and WebAssembly compilation in the site
policy. The web host uses WebGPU or WebGL2.

## Exercise the view

```sh
node --test mosaic/ui/receiver.test.mjs tests/mosaic.test.mjs
cd mosaic/ui
"$HIRSEL" test web --all --frozen --exact local/mosaic_ui@0/web/board_points_and_personal_views --grant Fs --test-timeout 300 -j 4
```

Use `--locked` in place of `--frozen` once if the shared package store
needs to fetch the pinned Git revisions.

The Hirsel test drives the web protocol and retained root with the bundled fonts at
390 × 844 and 844 × 390 (scale 2) and 1280 × 860 (scale 1). It finds actions
by accessible name, presses their measured bounds, checks all 432 cell
labels and bounds, samples rendered colour using the UI test rasterizer, and
exercises keyboard painting, drag, cancellation, undo, rewind and a guest
view without history. Its subscription snapshot and refusal notice are test
inputs. The Node test supplies typed replies to the session adapter. These
checks cover rendering and binding separately. Browser transport, grants
and durable delivery require a run against a serving Mosaic.

## Connect a board

`entry.js` starts the usual Keld launcher. Hosts may instead import
`mount(root, profile, sdk)` from `app.js` and call the returned `unmount()`
when leaving. Supply the authorized `profile.mosaic.url`, its renewable
or fixed `token`, the generated `sdk.mosaic` entries and optionally
`profile.home`. Only the web bridge receives the credential. The board
opens once the actual `board` and `strokes` subscriptions are ready.

`Session` owns request IDs, ordered optimistic edits, guarded paint, undo
and lost-reply reconciliation. Each drag becomes one sorted stroke with the
first observed logical colour under each changed cell. Eraser writes zero.
Fill selects the four-connected region. The browser uses the existing
artist `paint` and `undo` calls. Any grant-specific cell limit must be
enforced by the service. Grid lines and the numbered alternate palette are
local preferences stored per browser profile and Mosaic URL. They never
change a request, a subscription or the shared colour IDs.

## Connect an invited viewer

`mountGuest(root, {url, home, open})` is a separate host integration point.
Pass a stable public board URL with no invitation data for the preference
key. The optional Home link has the same meaning as in the artist view.
Each call to `await open()` must return a fresh adapter for this recipient
after the issuer checks the invitation. The issuer retains the approval.
A cookie for the site alone cannot authorize a stroke.

- `state()` returns the connection state. `listen(next)` reports changes
  such as `open`, `reconnecting` or `closed` and returns an unsubscribe
  function. `close()` ends delivery.
- `watchBoard(next, fail)` supplies the first and subsequent approved
  Board reads, each with a bigint version and 432 bytes of cells. Return a
  stop function. On withdrawal, stop forwarding and call `fail(error)`.
- `sketch_small(paint)` forwards the complete Paint through the host's
  checked transaction and recovery path. Preserve the request bytes,
  device, ordered pixels and typed result through recovery. Resolve to the
  SDK-shaped `Returned(Ok(Outcome))` or `Returned(Error(MosaicError))`.
  Reject an unresolved reply with `code: "unknown_outcome"`.

The guest view omits history, undo and playback. It never uses an artist
session or sends a caller or grant. A host that lacks the checked transaction
must leave the drawing launch unavailable. The standalone `entry.js` starts
the artist launcher only. Supplying the invited guest adapter and wiring it
into the authorized host launch remain host work.

## Browser controls

The visible canvas has role application and name **Mosaic board**. The host
mirrors the following controls for assistive technology. For a real pointer
or touchscreen, use the centre of each mirror element's bounding box on
the canvas. The mirror itself passes pointer events through.

- **Cell N colour C** buttons use row-major indices 0–431 and colour IDs
  0–12. They reflect the displayed frame, including a draft or a historical
  selection. Compare acknowledgements and durable reads independently.
- **Colour 1** through **Colour 12**, **Grid**, **Accessible palette**,
  **Brush**, **Eraser** and **Fill** are pressed-state buttons.
- **Undo** and **Redo** apply to this tab. The history offers **Undo vN**,
  **Bring back vN**, **Older strokes** and **Newer strokes**. Tap a row to
  highlight its cells. **Board version** is a slider over retained history.
  Use **Decrease Board version**, **Increase Board version**, **Back to now**
  or **Play the recent history**. Edit **This device's name** in the textbox.
- Status names are **Live**, **Sending**, **Reconnecting** and **Offline**.
  **Live** requires an open connection, an empty send queue and a board
  update covering every accepted stroke. The independent **Board version N**
  status always shows the latest subscribed version, including during rewind.
- The guest alert **Stroke refused: small stroke limit is 16 cells** appears
  only for a 17-cell submission whose checked receiver returns
  `Returned(Error(Invalid("small stroke limit is 16 cells")))`. The client
  sends the entire stroke. Other errors and lost replies have separate notices.
- Use arrows and Space or Enter to paint, B/E/F to switch tools,
  1–9/0/minus/equals to pick a colour, and Ctrl or Command with Z or Shift+Z
  to undo or redo.
