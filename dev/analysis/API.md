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

The answer includes the compiler identity, revision, resolved target, test selection, coverage per member, diagnostics and omitted rows, resolution, source sites and authority evidence. An absent authority card for a private definition makes no claim about its permissions. A partial or unavailable member, a missing coverage row, or dropped diagnostics prevent a clean result. Diagnostics use one-based line and Unicode scalar column positions. The browser resolves these into UTF-8 byte ranges on the checked snapshot and offers only safe fixes whose complete ranges can be located.

## Using the workbench

Open a saved Hirsel file and choose **Compiler**. Select a name and use **Definition here**
to follow it, or use **References** to find uses inside that workspace. A typed name overrides
the selection for references, transitive dependents and authority. The authority view includes
capability operations and the supporting paths returned by the compiler. If a short name is
ambiguous, enter its full name. External library references cannot open an unrelated local file.

**Check Draft** uses the verified Codebase revision and the saved lock inventory.
Dev sends the affected workspaces to `main/analyze` with unsaved source edits
in `changes`. The engine derives an immutable snapshot in memory. Diagnostic
ranges and safe fixes refer to the edited bytes. Editing again clears the
result. Save any manifest or lock changes before checking a draft.

**Check saved tip** reads every frozen workspace on the revision. An unsaved buffer is excluded.
Save the buffer before following saved ranges in it. The compiler panel keeps partial results
visible and groups entries by workspace. If a check fails after reading the lock,
the report keeps the full inventory for that workspace and shows why it was unavailable.
If the lock itself is unreadable, a single warning identifies the workspace. A truncated
report cannot establish that the saved revision has no diagnostics.

## Installed service

The App assigns the compiler service a 4 GiB process limit. Within that
limit the single analysis worker has a 3 GiB budget for the loaded
toolchain and workspace diagnostics. The remaining 1 GiB covers the
Runner, Store and request handling. Queries share the same worker.

The Hub pins the [analysis Place](place/main.hirsel) in its own process. It accepts an issuer key specific to that service. The browser origin comes from the creation seed. The operator issuer is `keld`. The session issuer is `keld-agents` with a separate verifier. Both use the audience `compiler`.

- The `installer` role can only deposit canonical library contents. `main/deposit` takes the lowercase root without a prefix, a byte offset, the total length and a 64 KiB part. Only the final part may be shorter. The returned boolean confirms whether the whole package has been verified and atomically stored. The package limit is 8 MiB.
- The `installer` role also deposits the toolchain inputs. `main/deposit_toolchain` takes the input `id` (`std@1` for the raw standard library capture, otherwise `<package>@1` for a toolchain package archive), the lowercase SHA-256 of the whole input as `digest`, a byte offset, the total length and a 64 KiB part. An input is limited to 32 MiB and all inputs together to 96 MiB. The service checks the digest and decodes the input before atomically replacing the stored one. The next query loads the replaced set. Queries are refused until `std@1` is present.
- The browser role `dev` and a session with a 60-second `agent:` ticket naming its Store can inspect frozen locks and query workspaces. `main/inspect_lock` takes the lock bytes as `content` and returns the member directory and library root paired with each package identity. It neither compiles nor fetches dependencies. For `main/analyze`, each caller submits the library request with `roots` replacing `pins`. The service loads at most 16 MiB of verified dependencies. The service has no Compiler grant. A single task owns the loaded toolchain and serializes analysis. Sessions have no authority to name files on the machine. A missing root refuses the request.
- Coverage follows each frozen lock and includes test sources. App composition and undeclared files require their own gates. The browser reports unavailable workspaces when a request or result exceeds a wire limit. The workspace API supplies diagnostics. Executing tests and producing build artifacts from the same bytes require an upstream runner contract.

## Frozen input check

Dev requires saving edits to `hirsel.hdata`, `hirsel.lock` and
`hirsel.test.lock` before checking a draft. The current clients read the
member and library inventory from `hirsel.lock`. The [Keld inventory test](../../tests/analysis.test.mjs)
checks that the owner test dependency leaves those members and roots
unchanged. The installed clients still need the new Compiler operation
before they can check workspaces with additional test-only roots.

Check the source inventory and pinned bytes for the root, Desktop and Mosaic
without analysing a workspace. Use the same populated store as the build.

```sh
hirsel test --all dev/analysis/cli --frozen --exact local/analysis_cli@1/main/frozen_inputs \
  --package-store "$STORE" --rebind-dir "source=$PWD" --rebind-dir "packages=$STORE"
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

The [native tests](cli/dependencies_test.hirsel) use the Desktop assets
frame from the read-only package store. The workspaces under review are
created in memory. Use a matching worker and frozen Analysis workspace.

```sh
hirsel test --all dev/analysis/cli --frozen --rerun --exact local/analysis_cli@1/main/dependency_review \
  --rebind-dir "packages=$STORE"
hirsel test --all dev/analysis/cli --frozen --rerun --exact local/analysis_cli@1/main/app_preview_after_test_edit \
  --rebind-dir "packages=$STORE"
```

## Installed checks

The [semantic tests](cli/tests.hirsel) exercise edits, byte ranges, diagnostics,
refusals and row limits. The [workspace test](cli/inputs_test.hirsel) checks
34 rows in the root workspace, including standalone Codebase and source_tree, and three in Mosaic, including its pinned invitations library.
The CLI and this test allow up to 16 GiB for the in-memory workspace,
which retains checked syntax trees for all members.

```sh
hirsel test --all dev/analysis/cli --frozen --rerun --exact local/analysis_cli@1/main/semantic_edits
hirsel test --all dev/analysis/cli --frozen --rerun --exact local/analysis_cli@1/main/independent_reviews
hirsel test --all dev/analysis/cli --release --frozen --exact local/analysis_cli@1/main/frozen_workspaces \
  --package-store "$STORE" --grant Compiler --grant Fs --grant Stdout \
  --rebind-dir "source=$PWD" --rebind-dir "packages=$(realpath "$STORE")" --rebind-dir "toolchain=$KIT"
```

These checks require the installed worker. A missing worker is a failed check.
The browser and agent allow 768 KiB of source data per workspace request.
Use the local CLI for larger inputs.
