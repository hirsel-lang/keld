# Vendored Lash harness

`lash-2.0.0.hpkg` is the published `hirsel.ai/lash` 2.0.0 release archive
(`https://github.com/hirsel-lang/lash/releases/download/v2.0.0/lash-2.0.0.hpkg`), packed from
the tagged Lash revision `d836328af92f909c3ac6e93b0c81e066f47e2718` for Hirsel `b36fdde8`.
Its package root is
`sha256:26f544d0b87c0ea7aca24ba71eb8d7530a1f4e6e041edbf01b4d352b1978a354` and the
file's sha256 is `dc0438f825b8c04f387ee39a0e8124f5a48cdfc16adff2a635ce11e495bf3fbe`,
matching the release's `SHA256SUMS`.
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

Use the Hirsel toolchain the release was packed for and pass the same `--package-store STORE`
to every command below. The store may start empty. The toolchain supplies the
Runner and Platform packages, and the first lock reads `analysis.hpkg` and `codebase.hpkg`
from this directory. Nothing else needs to be seeded. Then:

1. In [../hirsel.hcfg](../hirsel.hcfg) and [the composed manifest](../../distribution/workspace.hcfg),
   set the `lash` dependency's `major`, `root` and `Archive` path to the new release.
   The root comes from the release's pack output (or `update-lash.sh`). In
   [the Accounts manifest](../../accounts/hirsel.hcfg), set only `major` and `root`, because its `lash` binding uses
   `locator: Store`. `hirsel lock` refuses an archive whose root or major differs from the pin,
   for example `hirsel.ai/lash@1: sha256:26f5… is hirsel.ai/lash@2`. Lash 2 also builds
   without `Stdout`, so the 2.0.0 update removed it from the `lash` and `inference` authority
   lists. Locks and package roots are the same either way.
2. Delete the previous archive.
3. Run `hirsel lock` in the agent workspace. The lock still uses the old `inference.hpkg`,
   so it keeps the old Lash major `Via` that archive next to the new one. This lock puts the
   new Lash closure into the store. `accounts` can't be locked before this step: on an empty store,
   `hirsel lock` refuses with `is not in the package store and its binding names no source`.
4. Run `hirsel lock` in `accounts` to refresh [its lock](../../accounts/hirsel.lock).
5. Repack `inference.hpkg` (see [Accounts](#accounts)). Pin the printed `hirsel.ai/inference@1` root in [../hirsel.hcfg](../hirsel.hcfg)
   and run `hirsel lock` in the agent workspace again. This removes the old Lash major.
6. Regenerate [the composed workspace lock](../../distribution/workspace.lock). The composed
   workspace binds `inference` to `accounts/lib` by path, so it does not read `inference.hpkg`.
   From the repository root, stage the unlocked composition into a new directory `DIR`:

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

   Run `hirsel lock DIR --package-store STORE`, which creates `DIR/hirsel.lock`, and copy that file to
   `distribution/workspace.lock`. Run `hirsel test session`.
7. Record the new revision in the first paragraph of this file.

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
Its root is `sha256:40d0541f56abaa785d309a0af4ff3c1e1c4ab82c4e76d4f60b55cfbbb1f9905c`.
After `accounts` is locked, pack with `hirsel pack accounts/lib --frozen --package-store STORE --output PATH`.
Repack it whenever the Lash pin changes. With Hirsel `b36fdde8` the repack is byte-identical
(file sha256 `37593c6b04814fd87df6ee1fa2eb79b3c71c527f8765ff41df73805e83ce4e5e`).
Only the Accounts Place holds the TLS grant and the sealed provider key.
