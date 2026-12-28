# Essentials

The [Essentials App](../essentials.hirsel) hosts Conversation, Inbox and Surface.
The native bundle command prepares their public assets in one atomic operation.
Each Place receives only its own `web` directory. The [Keld App](../app.hirsel)
has no desktop members.

## Assemble the default preset

From a clean deployment checkout, populate the frozen package store as in the
[installation guide](../README.md#frozen-inputs). Keep `input` and `out` private.
Use a fresh staging directory, with no existing `out/essentials`. The SDK command
writes only inside the workspace, so keep STAGE under the ignored `.hirsel`. For example,
with the populated default package store and `STAGE=.hirsel/essentials`:

```sh
node essentials-ui/build.mjs
mkdir -p "$STAGE/input/dev" "$STAGE/input/essentials-ui" "$STAGE/out" \
   "$STAGE/input/clients/agent/sdk" "$STAGE/input/clients/accounts/sdk" "$STAGE/input/clients/codebase/sdk"
cp -R essentials-ui/host.js essentials-ui/dist "$STAGE/input/essentials-ui/"
cp -R conversation inbox surface web "$STAGE/input/"
cat > "$STAGE/input/essentials-sites.json" <<JSON
["https://${CONVERSATION_HOST}/","https://${INBOX_HOST}/","https://${SURFACE_HOST}/"]
JSON
cp -R dev/bindings "$STAGE/input/dev/"
hirsel sdk ts agents/manager --frozen --browser-only --output "$STAGE/input/clients/agent/sdk/agent"
hirsel sdk ts accounts/place --frozen --browser-only --output "$STAGE/input/clients/accounts/sdk/accounts"
hirsel sdk ts dev/codebase/place --frozen --browser-only --output "$STAGE/input/clients/codebase/sdk/codebase"
hirsel build bundle --frozen --output "$STAGE/bundle"
(cd "$STAGE" && ./bundle)
```

Review the returned SHA-256. A fresh assembly with `./bundle essentials SHA256`
checks all three roots and the catalog before publication. Place that reviewed
`out/essentials` directory under the same relative path at the workspace root
before App inspection. Keep it immutable. The catalog contains only display
links to the three sites declared in the App. Set `CONVERSATION_HOST`,
`INBOX_HOST` and `SURFACE_HOST` to the exact host values chosen for
`deploy.origin.conversation`, `deploy.origin.inbox` and `deploy.origin.surface`
before writing `essentials-sites.json`. Supply its links to [Home](../home) alongside the
live Hub inventory. Its initial `hub: null` indicates that no inventory has
been read. Use the actual issued browser origins for connection profiles.

`hirsel inspect essentials.hirsel --frozen --json` checks the composition. Hosting and
activation still require operator approval. To exercise the assembled views
without a service, pass the inspection output to the [browser test](../tests/essentials.browser.mjs).
It checks the selected members and the owner, path, length and digest of each asset.
It then follows the links on desktop and phone using synthetic services.

```sh
hirsel inspect essentials.hirsel --frozen --json > "$STAGE/app.json"
node tests/essentials.browser.mjs out/essentials "$STAGE/app.json"
```

## Individual apps

Select one named view to assemble only its assets. The program
has a read-only grant for `input`, a writable grant for `out`, and standard
output and error. It has no project, home, environment, process or network grant.

## Build and run

Use the repository workspace lock. From the repository root, with an installed
Hirsel toolchain and the frozen dependencies available, run

```sh
hirsel check bundle --frozen
hirsel build bundle --frozen --output "$STAGE/bundle"
```

Choose a fresh staging directory under `.hirsel` for `STAGE`. Create
`input` and `out` there. For example, Loops needs only seven public files.

```sh
mkdir -p "$STAGE/input/loops/web" "$STAGE/out"
cp loops/web/app.js loops/web/icon.svg loops/web/index.html loops/web/library.js \
   loops/web/loops.css loops/web/model.js loops/web/sound.js "$STAGE/input/loops/web/"
(cd "$STAGE" && ./bundle loops)
```

Run `./bundle VIEW [REVIEWED_SHA256]` from the staging directory. A successful
run creates `out/web` and prints one JSON record containing the view and SHA-256. The digest covers sorted
paths, lengths and file digests, including the generated `routes` inventory.
The [desktop](../dev/desktop/place/main.hirsel) reads that inventory under
its read-only web grant. Non-SDK files must match the installed routes and
permitted content types. The routes file itself is private to the handler.
SDK paths are checked against the generated module lists.

Review the first output before trusting its digest. To reproduce a reviewed
bundle, use a fresh output directory and pass the recorded digest. A mismatch
fails before writing. Files are staged in a temporary directory, then renamed
together without replacing an existing `out/web`.

### Mosaic

Build the Hirsel UI view before staging `mosaic/web`. The bundle includes
the UI compute SDK and [board port](../mosaic/web/README.md). Stage the
result as the created App’s read-only `web` tree.

```sh
node mosaic/ui/build.mjs
mkdir -p "$STAGE/input/mosaic" "$STAGE/out"
cp -R mosaic/web "$STAGE/input/mosaic/"
(cd "$STAGE" && ./bundle mosaic)
```

With the resulting tree at `out/web` under the Keld root, exercise the installed
desktop handler with `hirsel test --all dev/desktop/place --grant Fs --exact local/desktop@1/main/installed_mosaic_routes`.

## Public inputs

| VIEW | Browser sources under input | Required SDK components |
| --- | --- | --- |
| loops | loops/web | none |
| accounts | accounts/web and dev/bindings | accounts |
| conversation | conversation/web, essentials-ui, web/lib and dev/bindings | agent, accounts |
| inbox | inbox/web, essentials-ui, web/lib and dev/bindings | codebase |
| surface | surface/web, essentials-ui, web/lib and dev/bindings | codebase |
| mosaic | mosaic/web | none |
| dev | dev/web, web/lib and dev/bindings | codebase |
| dev-compiler | dev/web, web/lib and dev/bindings | codebase, compiler |

[views.hirsel](views.hirsel) lists every selected file. Preserve these relative
paths. Only Dev takes its index from `dev/bindings/index.html`. Accounts,
Conversation, Inbox and Surface use the shared start and wire modules with a fixed
per-view registration. New apps and files require an explicit inventory change.
There is no discovery or recursive copy.

For each required component, stage the public browser output of
`hirsel sdk ts --browser-only` in two sibling directories. For example,
Accounts needs `input/clients/accounts/sdk/accounts/` and
`input/clients/accounts/sdk/client/`. Each has its own `modules.json`.
From the repository root, an example for Accounts is

```sh
mkdir -p "$STAGE/input/clients/accounts/sdk"
hirsel sdk ts accounts/place --frozen --browser-only --output "$STAGE/input/clients/accounts/sdk/accounts"
```

Keep the generated `client/protocol/` subtree. Every component gets its own
copy of the shared client so the assembler can check exact byte agreement.

[sdk.hirsel](sdk.hirsel) checks the reviewed browser module inventory, the
version 2 manifest and its component-specific entry identity. The copy of the
manifest in the generated `codec.js`, which `entries.js` reads, must match.
Review the inventory and `codec.js` format when upgrading
Hirsel. Limits are 16 KiB per module list, 2 MiB per SDK manifest, 8 MiB per
other file and 32 MiB for the assembled tree. Inputs must be nonempty regular
files. Only the two Geist fonts and the compute Wasm module in each reviewed
UI inventory accept binary data. All other inputs require UTF-8. No symlink
component is accepted below the granted roots.

Keep both trees quiescent and exclusive to the build. Supply only reviewed
public files. Never stage credentials, operator state, private configuration
or source workspaces. Inventory checks cannot establish the provenance or
safety of JavaScript bytes. Generate SDKs from trusted frozen sources with
the intended compiler separately. This tool neither runs the compiler nor
verifies compiler/source receipts, installs a Place or starts a service.
Hirsel package asset export alone cannot express this assembly because its
companion file types exclude HTML and SVG and its export covers one library.
