# Keld Dev analysis

The [engine](engine/engine.hirsel) is a grant-free library over Hirsel's `workspace_analysis@1` toolchain package. It takes explicit toolchain inputs and workspace bytes and holds no capability. The [data types](lib/analysis.hirsel) and [typed calls](lib/service.hirsel) form a separate library that reaches no capability. A batch answers up to sixteen questions on one immutable snapshot. The library opens the base, applies any whole-file puts and deletes together, and queries the resulting snapshot. Callers that need to retain both revisions can call `open`, `edit` and `ask` directly. A refused edit never falls back to querying the base.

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
requires the test lock when members declare test dependencies. Both the CLI and
the service recompute each library root from the bytes they read before
analysing them. The analysis checks the dependency closure.
The combined input limit is 32 MiB. A query cannot choose another directory.

```sh
printf '%s\n' '["Diagnostics",{"References":"administrator"}]' | \
  hirsel run dev/analysis/cli --frozen --package-store "$STORE" \
    --rebind-dir "source=$PWD" --rebind-dir "packages=$STORE" --rebind-dir "toolchain=$KIT"
```

Exit zero requires complete coverage with no diagnostics or dropped rows.
Exit 1 retains the report for a partial or diagnostic result. Exit 2 indicates
a refused workspace or query. Invalid stdin exits 65. In JSON, byte strings use padded base64, 64-bit integers are decimal strings, and sums follow the standard Hirsel JSON representation. The root directory is `ws`. A workspace manifest occupies its own row, with the original relative member directories under it. A single package at the root uses `ws` directly. A workspace-only row has an empty package identity. Supplied libraries each get a coverage row named `@` followed by the root hash. An omitted library row makes the report incomplete. A definition position is a zero-based byte offset into the named file. The offset may differ from a displayed column.

| Question | Example JSON |
| --- | --- |
| Diagnostics | `"Diagnostics"` |
| Definition | `{"Definition":["ws/os/hub/main.hirsel","90"]}` |
| References | `{"References":"administrator"}` |
| Dependents | `{"Dependents":["administrator",true]}` |
| Authority | `{"Authority":"administrator"}` |

The answer includes the compiler identity, revision, resolved target, test selection, coverage per member, diagnostics and omitted rows, resolution, source sites and authority evidence. An absent authority card for a private definition makes no claim about its permissions. A partial or unavailable member, a missing coverage row, or dropped diagnostics prevent a clean result. Diagnostics use one-based line and Unicode scalar column positions.

## Standalone service

The [analysis Place](place/main.hirsel) receives workspace bytes and verified
library roots. It serves one analysis request at a time. The
[program manifest](place/hirsel.hdata) sets a 4 GiB memory limit. The worker
uses up to 3 GiB for its toolchain and diagnostics.

The Keld App does not launch Analysis. A standalone deployment supplies its
own verifier keys and a seed containing the allowed browser origin. Leave the
seed empty for native clients only. The operator issuer is `keld`. The session
issuer is `keld-agents` with a separate verifier. Both use the audience
`compiler`. The [owner program](../../owner/README.md#issue-one-credential)
issues operator credentials.

- The `installer` role can only deposit canonical library contents. `main/deposit` takes the lowercase root without a prefix, a byte offset, the total length and a 64 KiB part. Only the final part may be shorter. The returned boolean confirms whether the whole package has been verified and atomically stored. The package limit is 8 MiB.
- The `installer` role also deposits the toolchain inputs. `main/deposit_toolchain` takes the input `id` (`std@1` for the raw standard library capture, otherwise `<package>@1` for a toolchain package archive), the lowercase SHA-256 of the whole input as `digest`, a byte offset, the total length and a 64 KiB part. An input is limited to 32 MiB and all inputs together to 96 MiB. The service checks the digest and decodes the input before atomically replacing the stored one. The next query loads the replaced set. Queries are refused until `std@1` is present.
- The operator role `dev` and a session with a 60-second `agent:` ticket naming its Store can inspect frozen locks and query workspaces. `main/inspect_lock` takes the lock bytes as `content` and returns the member directory and library root paired with each package identity. It neither compiles nor fetches dependencies. For `main/analyze`, each caller submits the library request with `roots` replacing `pins`. The service loads at most 16 MiB of verified dependencies. The service has no Compiler grant. A single task owns the loaded toolchain and serializes analysis. Sessions have no authority to name files on the machine. A missing root refuses the request.
- A request may include whole-file puts and deletes in `changes`. Analysis applies them in memory. Reported ranges refer to those edited bytes. The service returns diagnostics and symbol information. It does not execute tests or produce build artifacts.

## Frozen input check

Save edits to `hirsel.hdata`, `hirsel.lock` and `hirsel.test.lock` before
checking a draft. The current CLI and agent derive member and library rows
from `hirsel.lock`. Test-only library roots outside that inventory require
the effective-lock operation used by the in-memory dependency review below.

Check the source inventory and pinned bytes for the root workspace
without analysing it. Use the same populated store as the build.

```sh
hirsel test dev/analysis/cli --frozen --exact local/analysis_cli@1/main/frozen_inputs \
  --package-store "$STORE" --rebind-dir "root=$PWD" --rebind-dir "packages=$STORE"
```

## In-memory dependency review

The [source consumer](cli/dependencies.hirsel) is compiled with the native
tests. It has no installed entry, write operation or approval authority.

- A review passes an exact `compiler.DependencyRequest` to
  `compiler.plan_dependencies`. Dev retains both lock proposals, manifest
  edits and authority changes. It checks the proposed files in a private
  copy. A request for additional permissions goes back to the reviewer.
- A saved read calls `compiler.effective_lock` with no edits and tests enabled.
  The compiler selects the required lock from the manifests. Missing or
  stale required bytes stop the read. After the last test dependency goes
  away, a leftover test lock is ignored. Dev builds the Analysis workspace
  from the selected inventory and supplied library frames.
- App preview passes the production inputs to `compiler.prepare_app` and
  reopens the unsigned bytes with `compiler.check_app`. It compares the
  root, declarations, requirements and library list. Review pins only
  the App root. No signing, staging or publication takes place.

The [native tests](cli/dependencies_test.hirsel) use the assets and MIME
frames in the read-only package store. The workspaces under review are created
in memory. On Linux the compiler worker needs a control group with memory and
PID delegation. In a systemd user session, the following commands provide one.

```sh
systemd-run --user --scope --property=Delegate=yes -- \
  hirsel test dev/analysis/cli --frozen --exact local/analysis_cli@1/main/dependency_review \
  --package-store "$STORE" --rebind-dir "_source=$PWD" --rebind-dir "packages=$STORE" \
  --rebind-dir "toolchain=$KIT"
systemd-run --user --scope --property=Delegate=yes -- \
  hirsel test dev/analysis/cli --frozen --exact local/analysis_cli@1/main/app_preview_after_test_edit \
  --package-store "$STORE" --rebind-dir "_source=$PWD" --rebind-dir "packages=$STORE"
```

## Local checks

The [semantic tests](cli/tests.hirsel) exercise edits, byte ranges, diagnostics,
refusals and row limits. The [workspace test](cli/inputs_test.hirsel) checks
one row for every member and pinned library in the root workspace lock.
The CLI and this test allow up to 16 GiB for the in-memory workspace,
which retains checked syntax trees for all members.

```sh
for law in semantic_edits independent_reviews; do
  hirsel test dev/analysis/cli --frozen --exact "local/analysis_cli@1/main/$law" \
    --package-store "$STORE" --rebind-dir "_source=$PWD" --rebind-dir "_packages=$STORE" \
    --rebind-dir "toolchain=$KIT"
done
hirsel test dev/analysis/cli --release --frozen --exact local/analysis_cli@1/main/frozen_workspaces \
  --package-store "$STORE" --rebind-dir "source=$PWD" --rebind-dir "packages=$STORE" \
  --rebind-dir "toolchain=$KIT"
```

An agent can send up to 1.5 MiB of source data per workspace request.
Use the local CLI for larger inputs.
