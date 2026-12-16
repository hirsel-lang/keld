# Vendored Lash harness

`lash-aef32201474b.hpkg` is the packed `hirsel.ai/lash` 1.0 harness and its exact
dependency closure, packed unchanged from the committed Lash revision
`aef32201474b20fc9d8aa00a8ba12f459c18da97`. Its package root is
`sha256:afc2171d0228705d2dcffc9c8da41808f6aad88606bb0c442985a3d18b749370` and the
file's sha256 is `545c6ac98cdab7439bbd2065a10187bf9a8acbd038f8f564625932e8fcf1c543`.
`update-lash.sh` rebuilds the package with a matching toolchain from
`git archive` of that revision. The workspace manifest pins the archive by its package
root. The compiler refuses the archive if its contents differ from that root.

The archive supplies the ten source pins reachable from Lash without crossing
a toolchain dependency. `hirsel lock` reads them from the archive into an empty
package store. Dependencies reached through Runner and Platform come from
the matching Hirsel toolchain. This pin is for offline use with a fresh Store.
`--offline` does not read `Archive` sources, so the first lock after an update runs
without it. Nothing else from the Lash repository is copied here.

## Licenses

[LICENSE](LICENSE) is Lash's MIT license. It covers the harness and analytics,
h2, h3, http_wire, quic, search, unicode and MCP's router, bearer admission,
session registry and raw JSON-RPC helpers. Copyright (c) 2026 Samuel Galanakis.
The same MIT terms cover aws_sigv4, bitpack, jsonschema, regex and s3.
Copyright (c) 2026 Hirsel.

The MCP SDK in the closure is distributed under
[LICENSE-APACHE](LICENSE-APACHE) (Apache 2.0).

## Updating

Run `./update-lash.sh LASH_REPO REVISION` with the matching toolchain on `PATH`.
It works from `git archive` of the committed revision, so uncommitted changes
in the Lash checkout never enter the archive. It packs `harness/` and refreshes
both license files. Afterwards:

1. Replace `root` and the `Archive` path of the `lash` dependency in
   [../hirsel.hcfg](../hirsel.hcfg) and [the composed manifest](../../distribution/workspace.hcfg) with the printed values.
2. Delete the previous archive.
3. Run `hirsel lock` in the agent workspace and regenerate the composed workspace lock from the same package store. Run `hirsel test session`.
4. Record the new revision in the first paragraph of this file.

## Codebase

The archive `codebase.hpkg` is the [Codebase library](../../dev/codebase/lib)
from this repository, packed with `hirsel pack dev/codebase/lib --frozen --output PATH`.
The package root is pinned in the agent workspace. Refresh both the archive and
the root after editing the library, then run its session tool law. The browser
loads generated clients directly from the service packages.

## Compiler interface

`analysis.hpkg` contains the [analysis types and call interface](../../dev/analysis/lib).
Its package root is `sha256:80cb8fccabb74a8e2a19ddf3944a8abc4942367c389e3f5749c5ecbad7f255ac`.
The engine that holds the Compiler capability is a separate package.
Use `hirsel pack dev/analysis/lib --frozen --output PATH` to reproduce the archive.
The composed App uses the same sources through a workspace binding.

## Accounts

`inference.hpkg` is the [Accounts request protocol](../../accounts/lib) from this repository.
Its root is `sha256:00923484074cc483af31e5ceaaf966395c4f49828f0ddd51fdbd0f79cee2a9df`.
Pack with `hirsel pack accounts/lib --frozen --output PATH` against the same Lash graph.
Only the Accounts Place holds the TLS grant and the sealed provider key.
