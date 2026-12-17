# Browser bundle

Build one browser view from an explicit public staging directory. The program
has a read-only grant for `input`, a writable grant for `out`, and standard
output and error. It has no project, home, environment, process or network grant.

## Build and run

Use the repository workspace lock. From the repository root, with an installed
Hirsel toolchain and the frozen dependencies available, run

```sh
hirsel check bundle --frozen
hirsel test bundle --frozen --rerun
hirsel build bundle --frozen --output "$STAGE/bundle"
```

Choose a fresh staging directory outside the checkout for `STAGE`. Create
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

## Public inputs

| VIEW | Browser sources under input | Required SDK components |
| --- | --- | --- |
| loops | loops/web | none |
| accounts | accounts/web and dev/bindings | accounts |
| agents | agents/web and dev/bindings | agent, accounts |
| mosaic | mosaic/web and dev/bindings | mosaic |
| dev | dev/web and dev/bindings | codebase |
| dev-compiler | dev/web and dev/bindings | codebase, compiler |

[views.hirsel](views.hirsel) lists every selected file. Preserve these relative
paths. Only Dev takes its index from `dev/bindings/index.html`. Accounts,
Agents and Mosaic use the shared start and wire modules with a fixed
per-view registration. New apps and files require an explicit inventory change.
There is no discovery or recursive copy.

For each required component, stage the public browser output of
`hirsel sdk ts --browser-only` in two sibling directories. For example,
Accounts needs `input/clients/accounts/sdk/accounts/` and
`input/clients/accounts/sdk/client/`. Each has its own `modules.json`.
From the repository root, an example for Accounts is

```sh
hirsel sdk ts accounts/place --frozen --browser-only --output "$STAGE/input/clients/accounts/sdk/accounts"
```

Keep the generated `client/protocol/` subtree. Every component gets its own
copy of the shared client so the assembler can check exact byte agreement.

[sdk.hirsel](sdk.hirsel) checks the reviewed browser module inventory,
version 2 manifest and a component-specific entry identity against the
generated `entries.js` export. Mosaic requires the full agent identity and
uses the artist subject. Review the inventory and entry format when upgrading
Hirsel. Limits are 16 KiB per module list, 2 MiB per SDK manifest, 8 MiB per
other file and 32 MiB for the assembled tree. Inputs must be nonempty UTF-8
regular files. No symlink component is accepted below the granted roots.

Keep both trees quiescent and exclusive to the build. Supply only reviewed
public files. Never stage credentials, operator state, private configuration
or source workspaces. Inventory checks cannot establish the provenance or
safety of JavaScript bytes. Generate SDKs from trusted frozen sources with
the intended compiler separately. This tool neither runs the compiler nor
verifies compiler/source receipts, installs a Place or starts a service.
Hirsel package asset export alone cannot express this assembly because its
companion file types exclude HTML and SVG and its export covers one library.
