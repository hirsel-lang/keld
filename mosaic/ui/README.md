# Mosaic UI

The [web package](web/hirsel.hdata) pins the Hirsel UI revision.
This workspace has its own lock and test lock. The compute machine uses `ui_core`,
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
[Mosaic bundle instructions](../../bundle/README.md) to stage only the
reviewed files under the created App’s read-only `web` directory.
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

The [board port](../web/README.md) connects both owners and guests.
The host supplies an initial board and subsequent authorized reads.
The owner also receives pages of recent strokes for replay. Guests
can undo their own strokes from this tab without reading history.

Each drag becomes one sorted stroke with the first observed logical colour
under each changed cell. Eraser writes zero. Fill selects the four-connected
region. Grid lines and the numbered alternate palette are preferences
local to the view’s origin. They never change shared colour IDs.

A lost reply leaves the stroke unconfirmed. **Retry stroke** repeats the
same operation with the original device name, guards and request bytes.
If the port closes, reopen the board through its host and reconcile the
outstanding operation before making another change.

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
  `Error(Invalid("small stroke limit is 16 cells"))`. The client
  sends the entire stroke. Other errors and lost replies have separate notices.
- Use arrows and Space or Enter to paint, B/E/F to switch tools,
  1–9/0/minus/equals to pick a colour, and Ctrl or Command with Z or Shift+Z
  to undo or redo.
