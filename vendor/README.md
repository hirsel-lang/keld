# Frozen Keld packages

[keld.hpkg-set](keld.hpkg-set) is a private Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#frozen-inputs). It includes the
Desktop assets library and the Lash harness. Its embedded lock must match
the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `f438076bed366b84b9c075cf624904d1eab7401f140aa8e11f3b5617d97eceec`.

## Lash

The workspace uses public Lash revision
`a0c976f484830af8db676cd1b353d7401d4f884d` of `hirsel.ai/lash@2`, version
2.0.0. The expected package root is
`sha256:1e551fdd5091e619a010a8cb8a3f3538584992d22e3716ee2be26abc7cbb46ac`.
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
