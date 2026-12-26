# Keld Home

Home uses Hirsel UI. The web host renders the app on a canvas with WebGPU or WebGL2 and exposes the same controls through its accessibility tree. The browser reads the display catalog, follows selected links and writes to the clipboard. Owner approvals happen in the linked owner client.

Build from the Keld root with Node 22.16 or later and the shared Hirsel toolchain.

```sh
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
node home/build.mjs
```

Serve the generated **out/home/** directory with the site's own **catalog.json** at its root. Keep the Canvas subdirectory intact. Use JavaScript modules, application/wasm for the WebAssembly module, font/ttf for fonts and text/plain for shaders. The page needs same-origin assets and fetch, and its script policy must permit WebAssembly compilation with `'wasm-unsafe-eval'`. Home works with the keyboard as well as a pointer. Press / to find an app, use the arrows to move through results and press Enter to open one. Tab reaches details and destination controls.

Run the UI check with the repository's Playwright dependency and Chromium installation. It uses synthetic catalog responses and exercises the generated site. No Hub, installation, grant or activation is required or verified.

```sh
node tests/home.browser.mjs "$HOME/.cache/hirsel-scratch/keld-home-screens"
```
