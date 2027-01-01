# Keld Dev analysis

The [engine](engine/engine.hirsel) is a grant-free library over Hirsel's `workspace_analysis@1` toolchain package. It takes explicit toolchain inputs and workspace bytes and holds no capability. The [data types](lib/analysis.hirsel) form a separate library that reaches no capability. A batch answers up to sixteen questions on one immutable snapshot. The library opens the base, applies any whole-file puts and deletes together, and queries the resulting snapshot. Callers that need to retain both revisions can call `open`, `edit` and `ask` directly. A refused edit never falls back to querying the base.

## Run locally

The [native CLI](cli/main.hirsel) reads a JSON list of one to sixteen questions
(up to 64 KiB) on stdin. Grant the source workspace, package store and Hirsel
toolchain separately. Set `KIT` to the rolling kit root containing `toolchain/std@1.capture`
with its `std@1.sha256` digest and `core-packages/<name>-1.hpkg` for each other
toolchain package in the active lock, including transitive dependencies.
The CLI refuses a capture that does
not match its digest.
The [collector](cli/inputs.hirsel) selects the deepest declared member for
each source and loads exact non-toolchain pins. Frozen analysis uses the
workspace's `hirsel.lock` and, when present, `hirsel.test.lock`. The compiler
requires the test lock when members declare test dependencies. The CLI recomputes each library root from the bytes they read before
analysing them. The analysis checks the dependency closure.
The combined input limit is 32 MiB. A query cannot choose another directory.

```sh
printf '%s\n' '["Diagnostics",{"References":"definitions"}]' | \
  hirsel run dev/analysis/cli --frozen --package-store "$STORE" \
    --rebind-dir "source=$PWD" --rebind-dir "packages=$STORE" --rebind-dir "toolchain=$KIT"
```

Exit zero requires complete coverage with no diagnostics or dropped rows.
Exit 1 retains the report for a partial or diagnostic result. Exit 2 indicates
a refused workspace or query. Invalid stdin exits 65. In JSON, byte strings use padded base64, 64-bit integers are decimal strings, and sums follow the standard Hirsel JSON representation. The root directory is `ws`. A workspace manifest occupies its own row, with the original relative member directories under it. A single package at the root uses `ws` directly. A workspace-only row has an empty package identity. Supplied libraries each get a coverage row named `@` followed by the root hash. An omitted library row makes the report incomplete. A definition position is a zero-based byte offset into the named file. The offset may differ from a displayed column.

| Question | Example JSON |
| --- | --- |
| Diagnostics | `"Diagnostics"` |
| Definition | `{"Definition":["ws/engine/main.hirsel","90"]}` |
| References | `{"References":"definitions"}` |
| Dependents | `{"Dependents":["definitions",true]}` |
| Authority | `{"Authority":"definitions"}` |

The answer includes the compiler identity, revision, resolved target, test selection, coverage per member, diagnostics and omitted rows, resolution, source sites and authority evidence. An absent authority card for a private definition makes no claim about its permissions. A partial or unavailable member, a missing coverage row, or dropped diagnostics prevent a clean result. Diagnostics use one-based line and Unicode scalar column positions.
