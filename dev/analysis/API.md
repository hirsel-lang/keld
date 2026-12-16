# Hirsel Dev analysis

The [engine](engine/engine.hirsel) takes a Compiler capability and explicit workspace bytes. The [data types](lib/analysis.hirsel) and [typed calls](lib/service.hirsel) form a separate library that reaches no capability. A batch answers up to sixteen questions on one immutable snapshot. The library opens the base, applies any whole-file puts and deletes together, and queries the resulting snapshot. Callers that need to retain both revisions can call `open`, `edit` and `ask` directly. A refused edit never falls back to querying the base.

## Run locally

Use a matching installation with its registered compiler worker, standard library, toolchain packages and checked images. Fetch pinned dependencies into the selected package store first. The program itself reads one typed JSON request on stdin. The helper supplies original source files, workspace declarations, tests and verified non-toolchain package contents from the frozen lock.

```sh
python3 tools/analysis.py os --references administrator --dependents administrator --transitive
python3 tools/analysis.py dev/codebase --authority read_tree
python3 tools/analysis.py dev/analysis --definition lib/analysis.hirsel 100
python3 tools/analysis.py dev/agent --emit | hirsel run dev/analysis/cli --frozen
```

The Python command exits 0 for complete coverage without diagnostics, 1 for an incomplete or diagnostic result and 2 for a refusal or a bad request. The raw program returns a typed result. Inspect the result even when the process exits successfully. The command accepts no more than 32 MiB of JSON. An unset target resolves to the current host triple.

In JSON, byte strings use padded base64, 64-bit integers are decimal strings, and sums follow the standard Hirsel JSON representation. The root directory is `ws`. A workspace manifest occupies its own row, with the original relative member directories under it. A single package at the root uses `ws` directly. A workspace-only row has an empty package identity. Supplied libraries each get a coverage row named `@` followed by the root hash. An omitted library row makes the report incomplete. A definition position is a zero-based byte offset into the named file. The offset may differ from a displayed column.

| Question | Example JSON |
| --- | --- |
| Diagnostics | `"Diagnostics"` |
| Definition | `{"Definition":["ws/hub/main.hirsel","90"]}` |
| References | `{"References":"administrator"}` |
| Dependents | `{"Dependents":["administrator",true]}` |
| Authority | `{"Authority":"administrator"}` |

The answer includes the compiler identity, revision, resolved target, test selection, coverage per member, diagnostics and omitted rows, resolution, source sites and authority evidence. An absent authority card for a private definition makes no claim about its permissions. A partial or unavailable member, a missing coverage row, or dropped diagnostics prevent a clean result. Diagnostics use one-based line and Unicode scalar column positions. The browser resolves these into UTF-8 byte ranges on the saved tree and offers only safe fixes whose complete ranges can be located.

## Using the workbench

Open a saved Hirsel file and choose **Compiler**. Select a name and use **Definition here**
to follow it, or use **References** to find uses inside that workspace. A typed name overrides
the selection for references, transitive dependents and authority. The authority view includes
capability operations and the supporting paths returned by the compiler. If a short name is
ambiguous, enter its full name. External library references cannot open an unrelated local file.

**Check saved tip** reads every frozen workspace on the revision. An unsaved buffer is excluded.
Save the buffer before navigating to a byte range in it. The compiler panel keeps partial results
visible and groups entries by workspace. If a check fails after reading the lock,
the report keeps the full inventory for that workspace and shows why it was unavailable.
If the lock itself is unreadable, a single warning identifies the workspace. A truncated
report cannot establish that the saved revision has no diagnostics.

## Installed service

The Hub pins the [analysis Place](place/main.hirsel) in its own process. It accepts an issuer key specific to that service. The browser origin comes from the creation seed. All roles authenticate with issuer `hirsel-os` and audience `compiler`.

- The `installer` role can only deposit canonical library contents. `main/deposit` takes the lowercase root without a prefix, a byte offset, the total length and a 64 KiB part. Only the final part may be shorter. The returned boolean confirms whether the whole package has been verified and atomically stored. The package limit is 8 MiB.
- The browser role `dev` and the session role `agent:dev` can only call `main/analyze`. Each submits the library request with `roots` replacing `pins`. The service loads at most 16 MiB of verified dependencies. A single worker owns the compiler and serializes access. Sessions have no authority to name files on the machine. A missing root refuses the request.
- The browser checks each frozen workspace found at a saved Codebase revision. The check covers the members in each lock, including test sources. The App composition and undeclared files require their own gates. The browser reports unavailable workspaces when a request or result exceeds a wire limit. Use the local program for a larger report.

Run `python3 tests/compiler.py` for direct native calls against a two-package fixture and `hirsel test dev/analysis/place --frozen` for registration and package integrity. To check an installed worker against a real project, pass the workspace directories and `--store PATH` to the Python test.

The [wire check](../../tests/analysis_wire.py) runs after Dev setup with
`OS_STATE` set to the private deployment directory and `HIRSEL_CACHE_DIR` set to
the installation cache. It submits the Hub, desktop, analysis, Codebase and agent
workspaces including tests. Each request records elapsed time and the returned
snapshot or refusal. The test sets the MCP deadline to 10 seconds and checks
the elapsed time independently. The CPU measurement, when available, covers the
client cgroup. The test verifies complete coverage, checks the Hub symbol's byte
ranges and confirms that query subjects cannot deposit libraries and the
installer cannot query.
The browser's self-hosting check follows the same Hub symbol from its use to its
definition and then opens one of the callers in another source file.
