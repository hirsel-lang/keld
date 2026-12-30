# Frozen Keld packages

[keld.hpkg-set](keld.hpkg-set) is a private Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#run-it). It includes the
Lash harness. Its embedded lock must match the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `d6cfa268819f701cf05b85dd87a66f10f16a1fb95a866c3e282d256e0e68cd91`.

## Codebase

The [Place library](../dev/codebase/lib/hirsel.hdata) pins standalone
`hirsel.ai/codebase@0` from `hirsel-lang/codebase` at
`7ba984bfa252b17e4be1ed7557c76b81280a24da` and its matching
`hirsel.ai/source_tree@1` from `hirsel-lang/git` at
`554fbcfde9564cc2a99d84cd70a3d837253dee4a`.

## Lash

The workspace uses public Lash revision
`2d923ee048b6178fe667b67691d95e5385bcb923` of `hirsel.ai/lash@2`, version
2.0.0. The expected package root is
`sha256:8f7bc4d0cfeed0747cd771d29c320bdc3562d932dd07da9f9ee46dd646dabee1`.
The frame must match the canonical export from that revision.

## Updating

Start with the previous lock and import its matching archive before
changing dependencies. Use the reviewed Hirsel toolchain and canonical
frames for any new packages. For Lash, pack the reviewed harness revision
with Hirsel and update its root in the workspace manifest. Check dependency
and license changes. Refresh the workspace lock and the test selection with
the same toolchain, then export at the workspace root.

Use `fetch` before locking so the store records the origin of each new
revision. Copy the toolchain’s `core-packages/vendor` frames into the store
if its bundled libraries are missing.

```sh
hirsel fetch . --package-store "$STORE"
hirsel lock . --offline --package-store "$STORE"
hirsel check --workspace --offline --package-store "$STORE"
hirsel vendor . --archive vendor/keld.hpkg-set --package-store "$STORE"
```

Check a fresh import with `node tests/acceptance.mjs frozen` and run the
affected consumer tests. Rebuild deployment recipes with the selected kit.

## Licenses

[LICENSE](LICENSE) covers the Lash harness and analytics, assets, h2, h3,
http_wire, mime, multipath, path_keys, quic, search, unicode and MCP's router,
bearer admission, session registry and raw JSON-RPC helpers.
[LICENSE-HIRSEL](LICENSE-HIRSEL) covers aws_sigv4, bitpack, jsonschema,
regex and s3. Both are MIT notices. The closure also includes the MCP
SDK under [Apache 2.0](LICENSE-APACHE).
