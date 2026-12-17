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

`update-lash.sh` rebuilds the package with a matching toolchain from
`git archive` of that revision. The workspace manifest pins the archive by its package
root. The compiler refuses the archive if its contents differ from that root.

The archive supplies the ten source pins reachable from Lash without crossing
a toolchain dependency. `hirsel lock` reads them from the archive into an empty
package store. Dependencies reached through Runner and Platform come from
the matching Hirsel toolchain. `--offline` and `--frozen` do not read `Archive` sources.
They need a package store that already holds every pin. To fill a fresh store, run
`hirsel fetch --locked --package-store STORE` in the agent workspace. It reads only
the vendored archives. Then `hirsel lock --frozen` passes for the agent workspace,
`accounts` and the composed workspace. The first lock after an update also runs
without `--offline`. Nothing else from the Lash repository is copied here.

## Licenses

[LICENSE](LICENSE) is Lash's MIT license. It covers the harness and analytics,
h2, h3, http_wire, quic, search, unicode and MCP's router, bearer admission,
session registry and raw JSON-RPC helpers. Copyright (c) 2026 Samuel Galanakis.
The same MIT terms cover aws_sigv4, bitpack, jsonschema, regex and s3.
Copyright (c) 2026 Hirsel.

The MCP SDK in the closure is distributed under
[LICENSE-APACHE](LICENSE-APACHE) (Apache 2.0).

## Updating

Prefer the published release archive and check it against the release `SHA256SUMS`.
To rebuild, run `./update-lash.sh LASH_REPO REVISION [LABEL]` with the matching toolchain on `PATH`.
It works from `git archive` of the committed revision, so uncommitted changes
in the Lash checkout never enter the archive. It packs `harness/` and refreshes
both license files.

Use matching toolchain packages and the same `--package-store STORE` throughout.
The store can start empty. This order also works when the new Lash archive
has the same major and version as the previous one.

1. Update the Lash `major`, `root` and `Archive` path in [Agents](../hirsel.hcfg)
   and [the composition](../../distribution/workspace.hcfg). Update only `major`
   and `root` in [Accounts](../../accounts/hirsel.hcfg), which uses `Store`.
2. From the repository root, stage the unlocked composition in a new directory
   `DIR`. It binds Inference to `accounts/lib` by path, avoiding the previous
   archive's Lash dependency.

   ```
   python3 - DIR <<'PY'
   import pathlib, sys
   sys.path.insert(0, "tools")
   import distribution
   out = pathlib.Path(sys.argv[1])
   out.mkdir(mode=0o700)
   for rel, data in distribution.distribution(locked=False).items():
       (out / rel).parent.mkdir(parents=True, exist_ok=True)
       (out / rel).write_bytes(data)
   PY
   ```

3. Run `hirsel lock DIR --package-store STORE`. This reads the Lash archive
   into the store. Copy `DIR/hirsel.lock` to [the composed lock](../../distribution/workspace.lock).
4. Run `hirsel lock accounts --offline --package-store STORE` to refresh
   [the Accounts lock](../../accounts/hirsel.lock).
5. Repack [Inference](#accounts) and update its root in [Agents](../hirsel.hcfg).
   Run `hirsel lock agents --package-store STORE` with the vendored Analysis
   and Codebase archives present. Remove the superseded Lash archive.
6. Verify all three locks with `--frozen`, check the composed workspace, and run
   `hirsel test agents/session --frozen --package-store STORE`. Record the
   revision, roots and file digests here.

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
Its root is `sha256:4ad17f8f1e1e104f4da7e0fe322246502d5c90747ea1dea1f79d2f247cee536a`.
After `accounts` is locked, pack with `hirsel pack accounts/lib --frozen --package-store STORE --output PATH`.
Repack it whenever the Lash pin changes. With the Hirsel libraries at `e6744bd0` the repack is byte-identical
(file sha256 `643cb194cc61e3f9150ff4ddf6ee5eb4fd5e89bcdeb5f3178de9fb6d237e0460`).
Only the Accounts Place holds the TLS grant and the sealed provider key.
