# Frozen OS packages

[os.hpkg-set](os.hpkg-set) is a private Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#frozen-inputs). It includes the
Desktop assets library and the Lash harness. Its embedded lock must match
the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `f3e24d352ffff524dd78677eb8e2de85523c83f852a88ec6b5507aa0ae9a1232`.

## Lash

The workspace uses the source revision
`f571f30f934d417bfbaeb57a43f51d6e3c162cb4` of `hirsel.ai/lash@2`.
It includes public main `d836328af92f909c3ac6e93b0c81e066f47e2718` and
the local change that binds publication and upgrade to the same request.
Both report version 2.0.0. The expected package root is
`sha256:44fdcd2f0e5b6a13af1174503a5252f356f14d428ab9cec89a3a08c9a84c58b4`.
The frame must match the canonical export from the reviewed checkout.

## Updating

Start with the previous lock and import its matching archive before
changing dependencies. Use the reviewed Hirsel toolchain and canonical
frames for any new packages. For Lash, pack the reviewed harness revision
with Hirsel and update its root in the workspace manifest. Check dependency
and license changes. Refresh both workspaces and the test selection with
the same toolchain, then export at the workspace root.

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
http_wire, multipath, path_keys, quic, search, unicode and MCP's router,
bearer admission, session registry and raw JSON-RPC helpers.
[LICENSE-HIRSEL](LICENSE-HIRSEL) covers aws_sigv4, bitpack, jsonschema,
regex and s3. Both are MIT notices. The closure also includes the MCP
SDK under [Apache 2.0](LICENSE-APACHE).
