# Frozen Keld packages

[keld.hpkg-set](keld.hpkg-set) is a private Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#run-it). It includes the
Lash harness. Its embedded lock must match the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `12b7f054841e4fc9695de5a3c4c10cc0c90b10b92de54247e8ef0e53b2c3f742`.

## Codebase

The [Place library](../dev/codebase/lib/hirsel.hdata) pins standalone
`hirsel.ai/codebase@0` from `hirsel-lang/codebase` at
`30f9264a653f0be2ec2db0dea53189267d8240d3` and its matching
`hirsel.ai/source_tree@1` from `hirsel-lang/git` at
`76d040208792bfe2336a5cd05fd3270ba7dc0472`.

## Lash

The workspace uses public Lash revision
`a234d6bb4917c5ff86c36b37bc318dad4e2c061a` of `hirsel.ai/lash@2`, version
2.0.0. The expected package root is
`sha256:68e83ec500d8e1b1fd2af5f7c752e4f1dde9331977b0813cb319fce24c4360ab`.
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
