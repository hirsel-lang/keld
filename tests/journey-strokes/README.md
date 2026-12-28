# Live Mosaic stroke check

Build from the Keld root with the rolling kit.

```sh
mkdir -p out
(cd tests/journey-strokes && "$HIRSEL" build . --grant Exec=host -o "$OLDPWD/out/journey-strokes")
export PATH="$(dirname "$HIRSEL"):$PATH"
```

During draw, run `out/journey-strokes` once **inside Ada's scratch host** after
the browser writers have settled. Keep other writers idle until it exits.
Pipe a single JSON line on stdin from the installer. Never log the input,
save a copy, or put credentials on the command line.

| Field | Required value |
| --- | --- |
| `synthetic` | Boolean true, set only by the synthetic installer |
| `next_id` | Next positive run-wide operation number. Count prior refusals and earlier clients in this checkpoint too. |
| `agents` | Agents Wire URL |
| `owner` | Agents personal owner credential in hex |
| `mcp` | Agents agent-mcp credential in hex for `journey-mcp` |
| `tenant`, `instance`, `birth` | Mosaic tenant, installed alias and pinned birth |
| `board_read`, `history_read` | Exact owner selections for the two queries on this birth |
| `account` | Object with Accounts Wire URL in `url` and viewer credential in hex in `viewer` |

Obtain the two query selections with `hirsel call --context local --tenant TENANT
--instance INSTANCE --member mosaic --list --json`. Review the serving birth,
generation and offer identities. The driver opens an installed MCP session
with those selections on the owner's local operator context.

Use installation-local `ws://<birth>.localhost:<port>/hirsel` routes for Agents
and Accounts with the stock manifest endpoint. Start fresh agents `journey-lash` and
`journey-mcp` with no app grants. Install the checked Mosaic drawing
offer `sketch_small`, including its typed Paint argument and recovered
transaction. The manager must be able to dispatch the approved offer.
An older paint action taking opaque text cannot exercise this interface.

Install only the isolated Accounts provider for `local/keld-edit`, with no
network or provider secret. Allow four model calls starting at zero used.
Each `Call TOOL once with JSON` message must generate one call using that
object verbatim, then finish after seeing its result. The driver checks
Accounts use and the matching Lash transcript entries. The MCP client gets
its own consent after the driver verifies that granting Lash left MCP empty.
Each principal uses its own stock `hirsel mcp` process. Only `main/app_tools`
and `main/app_call` are allowed on the external client's connection.

The driver reads the owner's board and paged history, attempts 17 then 16 cells
on row 16 for Lash and row 17 for MCP, and resubmits each settled
request unchanged. It requires the typed 17-cell application refusal, one
receipt and matching history row per accepted request, and the expected
version and all 432 colours after each step. An unknown outcome stops the
run. Reconcile against Mosaic before taking further action.

On success the process exits 0 and prints one line, `limits-checked JSON`.
JSON is an array of four [Change records](../../journey/README.md#independent-drawing-record)
in submission order. Lash refuses 17 cells and applies 16, then MCP does the
same. Each actor uses its run-local label (`lash` or `mcp`). IDs start at
`next_id` and advance once per request, including refusals. Retries reuse
the original ID and add no record. Each record includes the submitted pixels,
the observed outcome (`refused` or `applied`), the board version after the
operation and `undo` set to 0. No request bytes or caller subjects leave the
consumer.

The host appends the array to the earlier clients' changes for
`limits-checked` and supplies its independent authorized and durable cuts.
Require both the complete array and exit 0. Missing installation or MCP
startup prints `unavailable` and exits 2. A failed assertion prints `failed`
and exits 1. Treat any other termination as failure. The parent still owns
browser observations, restart, undo, and Store cleanup.

The isolated oracle law can run without any host. It cannot satisfy draw.

```sh
cd tests/journey-strokes
"$HIRSEL" test --all . --exact local/journey_strokes@1/main/guarded_boundary_and_readback -j 4 --test-timeout 300 --json
```
