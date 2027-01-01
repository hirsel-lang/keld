# Frozen Keld packages

[keld.hpkg-set](keld.hpkg-set) is a Hirsel vendor archive for the
[workspace lock](../hirsel.lock). Import it into an empty package store
using the [frozen setup](../README.md#run-it). It includes the
Lash harness. Its embedded lock must match the workspace lock byte for byte. Keep all package frames out of web assets.
The archive SHA-256 is `01190bfcb76093fe9cb75dae4c6d8b271319ce3fbbc99492e6ad2e63708f4763`.

## Codebase

The [Codebase Place](../dev/codebase/place/hirsel.hdata) pins
`hirsel.ai/codebase@0` and `hirsel.ai/codebase_definitions@0` from `hirsel-lang/codebase` at
`0c3e2c215e3c297a00ca399882d79ac5a4860740` and its matching
`hirsel.ai/source_tree@1` from `hirsel-lang/git` at
`76d040208792bfe2336a5cd05fd3270ba7dc0472`.

## Lash

The workspace uses public Lash revision
`94e6a0e704bd956ec1d2796f3a26d349798b92b6` of `hirsel.ai/lash@2`, version
2.0.0. The expected package root is
`sha256:581b2dd5f24bc15c75d4f3146c7194d197d7c4073542d85e3b5e9b9321165d1a`.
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
hirsel vendor . --archive vendor/keld.hpkg-set --package-store "$STORE"
```

Run the installation fixture with the matching compiled engine.

## Licenses

[LICENSE](LICENSE) covers the Lash harness and analytics, assets, h2, h3,
http_wire, mime, multipath, path_keys, quic, search, unicode and MCP's router,
bearer admission, session registry and raw JSON-RPC helpers.
[LICENSE-HIRSEL](LICENSE-HIRSEL) covers aws_sigv4, bitpack, jsonschema,
regex and s3. Both are MIT notices. The closure also includes the MCP
SDK under [Apache 2.0](LICENSE-APACHE).
