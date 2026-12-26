# Frozen Keld packages

[keld.hpkg-set](keld.hpkg-set) is a private Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#frozen-inputs). It includes the
Desktop assets library and the Lash harness. Its embedded lock must match
the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `bace83728a806b8bccc75f636ba872b4166e2dfb85f1cbaedb43db0535c590ba`.

## Codebase

The [Place library](../dev/codebase/lib/hirsel.hdata) pins standalone
`hirsel.ai/codebase@0` from `hirsel-lang/codebase` at
`7ba984bfa252b17e4be1ed7557c76b81280a24da` and its matching
`hirsel.ai/source_tree@1` from `hirsel-lang/git` at
`554fbcfde9564cc2a99d84cd70a3d837253dee4a`.

## Lash

The workspace uses public Lash revision
`e232f41ea337ae040076b63d9dd9ff91a3ca6885` of `hirsel.ai/lash@2`, version
2.0.0. The expected package root is
`sha256:6c9dd8749b8bf2f5ff170d8d52e5226f4a2957cc8722ea1b8d336da28ecce887`.
The frame must match the canonical export from that revision.

## Updating

Start with the previous lock and import its matching archive before
changing dependencies. Use the reviewed Hirsel toolchain and canonical
frames for any new packages. For Lash, pack the reviewed harness revision
with Hirsel and update its root in the workspace manifest. Check dependency
and license changes. Refresh both workspaces and the test selection with
the same toolchain, then export at the workspace root.

Locking and vendoring look in the store for the libraries that Hirsel itself
ships. Copy the toolchain's `core-packages/vendor` frames into it first.

```sh
hirsel lock . --offline --package-store "$STORE"
hirsel lock mosaic --offline --package-store "$STORE"
hirsel check --workspace --offline --package-store "$STORE"
hirsel vendor . --archive vendor/keld.hpkg-set --package-store "$STORE"
```

Check a fresh import, the affected frozen checks, both App definitions
and the native caller laws before accepting the pin. Deployment recipes
and installed services require their own qualification.

## Licenses

[LICENSE](LICENSE) covers the Lash harness and analytics, assets, h2, h3,
http_wire, mime, multipath, path_keys, quic, search, unicode and MCP's router,
bearer admission, session registry and raw JSON-RPC helpers.
[LICENSE-HIRSEL](LICENSE-HIRSEL) covers aws_sigv4, bitpack, jsonschema,
regex and s3. Both are MIT notices. The closure also includes the MCP
SDK under [Apache 2.0](LICENSE-APACHE).
