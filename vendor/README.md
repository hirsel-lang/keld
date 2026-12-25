# Frozen OS packages

[os.hpkg-set](os.hpkg-set) is a private Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#frozen-inputs). It includes the
Desktop assets library and the Lash harness. Its embedded lock must match
the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `a0b53b82bae66c6bb3ddc91beefe469074a26dda6e757e90f4ff30bca8d477a6`.

## Lash

The workspace uses public Lash revision
`a7f3c3c4f87dd433749d80a8b6895bb4e110295c` of `hirsel.ai/lash@2`, version
2.0.0. The expected package root is
`sha256:dc1e66a358af139646cff81629583b67c06bb39baabf7b24c2bbbcbf6bcb4cb1`.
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
hirsel vendor . --archive vendor/os.hpkg-set --package-store "$STORE"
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
