# Vendored Lash harness

`lash-f571f30f934d.hpkg` is a private source pin of `hirsel.ai/lash@2`.
It was packed from the committed Lash tree `f571f30f934d417bfbaeb57a43f51d6e3c162cb4`
with Hirsel libraries at `e6744bd0295b07a58fd2e16add30988e0b7c2e75`.
The manifest still reports 2.0.0. The archive differs from the public v2.0.0
release because open-class publication now passes the release request ID and guard.
Use the vendored archive for a fresh installation. Rebuilding requires a Lash
checkout containing that commit.

- Package root `sha256:44fdcd2f0e5b6a13af1174503a5252f356f14d428ab9cec89a3a08c9a84c58b4`
- File SHA-256 `30425b800382cca6f561dab5acb08b4d5540e08796fe08e84ff7bc6f476681c7`

## Licenses

[LICENSE](LICENSE) is Lash's MIT license. It covers the harness and analytics,
h2, h3, http_wire, quic, search, unicode and MCP's router, bearer admission,
session registry and raw JSON-RPC helpers. Copyright (c) 2026 Samuel Galanakis.
The same MIT terms cover aws_sigv4, bitpack, jsonschema, regex and s3.
Copyright (c) 2026 Hirsel.

The MCP SDK in the closure is distributed under
[LICENSE-APACHE](LICENSE-APACHE) (Apache 2.0).

## Updating

Use the reviewed Lash commit with a compatible Hirsel installation. Pack its
library with `hirsel pack` and record the commit, package root and archive
SHA-256. Review dependency and license changes. Update the one Lash binding in
[the workspace](../../hirsel.hcfg), then run `hirsel lock` from the repository
root. Accounts and Agents inherit this binding. The local Inference, Codebase
and Analysis packages are used directly.

Verify a fresh store with the [frozen inputs](../../README.md#frozen-inputs)
sequence. The first fetch populates the store from the archive. A frozen check
cannot populate a missing store. Check both App definitions, build all pinned
recipes and run the caller laws before accepting the new pin.
