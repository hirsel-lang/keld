# HirselOS

HirselOS runs an owner-controlled Hub. The Hub supervises isolated applications.
Agents can propose changes to projects stored in Codebase. The owner reviews
and lands proposals. Accounts controls permission to spend on model requests.

Use the Hirsel CLI from the repository root. The [workspace](hirsel.hcfg)
owns the Hub, Agents, Accounts, compiler, Codebase and operator programs.
Desktop and Mosaic each have an independent workspace and lock. Each program
declares its own grants. Only the browser views and their tests use JavaScript.

| Task | Native entry point |
| --- | --- |
| Review the Hub without pinned services | [Headless App](headless.hirsel) |
| Review the Hub with Agents, Accounts and Analysis | [Composed App](app.hirsel) |
| Read inventory, publish or recover a change | [Hub operations](os/API.md) |
| Issue verifier keys, credentials and connection files | [Owner](owner/README.md) |
| Manage an agent and its tools | [Agents](agents/API.md), [external MCP](docs/agent-mcp.md), [app permissions](docs/app-tools.md) |
| Review model allowances | [Accounts](accounts/README.md) |
| Work on a project | [Codebase CLI](dev/codebase/API.md#native-codebase-cli), [Analysis](dev/analysis/API.md), [Dev UI](dev/web/README.md) |
| Assemble a browser view | [Bundle](bundle/README.md), [Desktop](dev/desktop/place) |

## From agent edits to owner review

On a configured project, issue separate [owner profiles](owner/README.md)
for Agents and Dev. Set the same project label, use `--dev` on Agents and
`--agents` on Dev. Use `dev` to read or `dev-owner` to edit and approve.
Each view authenticates separately.

1. In Dev, edit in memory. With a compiler attached, choose **Check Draft**
   to check unsaved Hirsel source. Save your work and choose **Ask an agent**.
   Choose **Propose changes** in Agents when you want it to write a draft.
   Sending needs a working model.
2. In **Project work**, choose **Review in Dev**. Existing proposals are also
   available in Dev under **Pending review**, even with the model offline.
3. Inspect the diff and select **Check this tip** with a compiler attached.
   The dialog distinguishes diagnostics from execution of the tests.
4. Confirm **Land** to advance the Codebase target. If the target or proposal
   changed, review again. Deployment and Hub activation are separate operations.

## Frozen inputs

Use a compatible toolchain with the Runner checked startup and four-argument
Places publication APIs. The frozen source checks use Hirsel libraries at
`2961e6b097e47bef8e12b578076b1481f9d1eab3` with the `b53e4c84` driver.
Installed qualification requires a matching kit. [Lash](agents/vendor/ORIGIN.md)
is pinned to a private revision. The other OS libraries are workspace members.

Set STORE to a fresh absolute package store. Import the Desktop closure first.
The fetch reads the vendored Lash archive. Subsequent frozen commands use
the same store. No command below opens a provider connection.

```sh
hirsel vendor import dev/desktop --archive dev/desktop/vendor/desktop.hpkg-set --package-store "$STORE"
hirsel fetch --locked --package-store "$STORE"
hirsel check --workspace --frozen --package-store "$STORE"
hirsel check dev/desktop/place --frozen --package-store "$STORE"
hirsel check mosaic/place --frozen --package-store "$STORE"
hirsel inspect headless.hirsel --frozen --package-store "$STORE" --json
hirsel inspect app.hirsel --frozen --package-store "$STORE" --json
```

Examples elsewhere assume the populated default store. Add
`--package-store "$STORE"` before any program argument separator when using
an explicit store.

## Install Agents

The repository contains no active signing keys or usable public trust sets.
Use a private deployment checkout. Pin the [owner's public JWKS](owner/README.md)
in [Hub trust](os/hub/trust.hirsel), [manager trust](agents/manager/trust.hirsel),
[Accounts](accounts/place/trust.hirsel) and [Analysis](dev/analysis/place/trust.hirsel).
Keep service keys distinct. Use the public session verifier for the separate
session issuer. Keep the two host secrets `agents_manager_key` and
`agents_session_seed` in host custody. Review the intended browser origins
and the child seed before provisioning. Never commit deployment pins or secrets.

The full App uses the offline Accounts entry. It has no provider network or
secret grant. This build cannot sign in to ChatGPT or run a live model.
The headless App selects a separate checked Hub entry with only the apps class.
A successful inspection still lists unresolved recipes and effective grants.
Review the exact source and grants before preparing any installation.

For the full App, build immutable recipes with the same compiler, package
store and code store. Set CODE to an absolute private code store.

```sh
hirsel build agents/manager --backend cranelift --emit recipe --frozen --code-store "$CODE" --package-store "$STORE"
hirsel build agents/session --backend cranelift --emit recipe --frozen --code-store "$CODE" --package-store "$STORE"
hirsel build accounts/place --backend cranelift --emit recipe --frozen --code-store "$CODE" --package-store "$STORE"
hirsel build dev/analysis/place --backend cranelift --emit recipe --frozen --code-store "$CODE" --package-store "$STORE"
```

Use the populated default store for the installed dev command. Supply the four hashes by template key
to prepare the Hub. Preparation does not start the App.

```sh
hirsel dev app.hirsel --prepare --backend cranelift --code-store "$CODE" \
  --recipe "agent=$AGENT" --recipe "session=$SESSION" \
  --recipe "accounts=$ACCOUNTS" --recipe "analysis=$ANALYSIS"
```

Review the reported classes and limits. Use the same App, bindings, context
and reviewed digest with `--approve-classes DIGEST` for the intended host.
Do not reset existing state to recover an uncertain operation. Use the
[Hub protocol](os/API.md) for staging, publication, readback and recovery.

## Native checks

Use the [verification guide](proofs/README.md) to select the matching
simulations, proof checks and end-to-end exercises for a change.

```sh
hirsel test owner --frozen --rerun
hirsel test bundle --frozen --rerun
hirsel test os/hub --frozen --rerun
hirsel test agents/manager --frozen --rerun
hirsel test accounts/place --frozen --rerun
hirsel test dev/codebase/lib --frozen --rerun
hirsel test dev/codebase/cli --frozen --rerun
hirsel test dev/desktop/place --frozen --rerun
```

The served Codebase, session and Mosaic integration laws need the installed
Places harness. The [workspace law](dev/analysis/cli/inputs_test.hirsel)
needs the registered Compiler worker, checked images and read-only input grants.
[Agents](agents/API.md#tests) describes the isolated authoring fixture.
Run `npm ci` and `npm test` only for browser tests. Local browser doubles
exercise UI behavior without an installed Hub.

## Installation limits

The shared installed kit still needs end-to-end qualification. Automatic
host setup, local workspace upload, Home catalog refresh and personal session
renewal require host integration. [Home](home) and [Canvas](home/canvas)
consume a display catalog. Never distribute a Hub credential to them.
Dev works directly on verified Codebase bytes without a filesystem checkout.
Compiler diagnostics include test sources. Project builds and test execution
from those bytes still need upstream Hirsel support. A successful recipe
build or SDK export does not establish an installed service, a working
provider or a deployment.
