# Keld

**Essentials** is the default Keld desktop. Its three applications use
ordinary hosted Places. Each serves a web view on its own origin using
the same [Desktop program](dev/desktop/place/main.hirsel) with a different
read-only asset directory. Each can be selected independently by member key.

| App | Member | What you can do |
| --- | --- | --- |
| [Conversation](conversation/web) | `conversation` | Direct an agent, fork a conversation and send a saved change to Surface. |
| [Inbox](inbox/web) | `inbox` | See pending proposals for the connected project, including targets that moved. |
| [Surface](surface/web) | `surface` | Compare saved versions, inspect verified content, discuss it or confirm an exact landing as owner. |

The editor and compiler panels are an optional [Dev workbench](dev/web/README.md).
Accounts, Mosaic and Loops also have separate bundles. The Hub, Agents,
Accounts and Analysis services retain their own grants. Home, Mosaic, invitations,
Essentials and the [journey viewer](journey-viewer/README.md) use Hirsel UI. Browser adapters
and automation use JavaScript. The [root workspace](hirsel.hdata) owns Desktop
and those services. [Mosaic](mosaic/place/SHARING.md) and [Calendar](calendar/app.hirsel) are optional
examples with independent workspaces. The [installation test](tests/journey-hosts/README.md)
adds them separately to disposable homes. Neither ships with Essentials.
The Hub creates Mosaic from its Place package and [web bundle](bundle/README.md#mosaic).
Owners and guests draw through a [board port](mosaic/web/README.md) backed by
host permission offers. Agents use those same offers through their own grants.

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
| Follow one journey through the installed product | [Showcase](docs/showcase.md) |

## From a request to a decision

Use the [Essentials package](bundle/README.md) to prepare the three sites.
Issue separate [connection profiles](owner/README.md#browser-connections) for
their origins and the same configured project. Use `--surface` for Conversation
and Inbox, and `--conversation` for Surface. Each app opens its own profile.
These links carry a saved selection without source text, credentials or grants.

1. Choose **Propose changes** in Conversation. Sending needs a working model.
2. Open **Inbox** to review pending proposals, even with the model offline.
   Inbox subscribes to Codebase. It has no agent credentials and cannot land changes.
3. Choose **Review** or open the change from Conversation. Surface reads the tip
   and proposal from Codebase. Compare another change, expand a document or
   choose **Discuss** to attach the saved selection to a draft.
4. To land, compare against the original version with an explicit `surface-owner`
   profile. Confirm the target and proposal. A moved selection requires a new
   review. An unconfirmed write is never resent automatically.

Surface presents verified saved bytes. Running untrusted previews, obtaining
test receipts, deploying and activating a revision require separate support.
Inbox currently handles proposal decisions for one project. Agent questions
remain in Conversation.

## Frozen inputs

Use the shared Hirsel kit with its matching libraries, worker and runtime.
For the [two-host journey](docs/showcase.md), use the same kit revision on
both hosts. Record that revision alongside the Keld commit.

Mosaic needs Runner’s live grant binding (`2d0f5f3ea2c`) and guest recovery
(`1736e36f1f6`). See [Check the created App](mosaic/place/SHARING.md#check-the-created-app)
for the offline package and recipe commands. Serving the headless Hub through
`hirsel dev` needs entry selection (`5d44079b39d`).

The [vendor archive](vendor/README.md) contains the pinned Lash revision,
Desktop assets and dependencies selected by the workspace lock.

Set STORE to a fresh package store beneath the checkout, such as the ignored
`.hirsel/keld-store`, and run the commands from the repository root. Archive
import accepts only paths relative to the working directory. Import the whole
archive once and use this store for every frozen command. No provider
connection is required.

```sh
STORE=.hirsel/keld-store
hirsel vendor import . --archive vendor/keld.hpkg-set --package-store "$STORE"
hirsel fetch mosaic/place --locked --package-store "$STORE"
hirsel check mosaic/place --frozen --package-store "$STORE"
hirsel inspect headless.hirsel --frozen --package-store "$STORE" --json

# After assembling the Essentials assets under out/essentials
hirsel inspect app.hirsel --frozen --package-store "$STORE" --json
```

Examples elsewhere assume the populated default store. Add
`--package-store "$STORE"` before any program argument separator when using
an explicit store.

## Provision the supporting services

The repository contains no active signing keys or usable public trust sets.
Pass the [owner's public JWKS](owner/README.md) to either Hub entry at launch
with [`--admin-jwks`](os/API.md#install-owner-trust). Set the other service
pins in a deployment checkout in [manager trust](agents/manager/trust.hirsel),
[Accounts](accounts/place/trust.hirsel) and [Analysis](dev/analysis/place/trust.hirsel).
Keep service keys distinct. Sessions sign with their own key: pin its public
JWKS as `SESSION_JWKS` in the trust file of every service that admits agents.
Keep the two host secrets `agents_manager_key` and `agents_session_seed` in
host custody. Review the intended browser origins and the session seed before
provisioning. Never commit deployment pins or secrets.

The full App uses the offline Accounts entry. It has no provider network or
secret grant. This build cannot sign in to ChatGPT or run a live model.
The headless App selects a separate checked Hub entry that can create only
the `apps` configuration. A successful inspection still lists unresolved
recipes and effective grants. Review the exact source and grants before
preparing any installation.

For the full App, build immutable recipes with the same compiler, package
store and code store. Set CODE to a relative path beneath the
checkout, such as the ignored `.hirsel/code`.

```sh
hirsel build agents/manager --emit recipe --frozen --compile-timeout 30m --code-store "$CODE" --package-store "$STORE"
hirsel build agents/session --emit recipe --frozen --compile-timeout 30m --code-store "$CODE" --package-store "$STORE"
hirsel build accounts/place --emit recipe --frozen --compile-timeout 30m --code-store "$CODE" --package-store "$STORE"
hirsel build dev/analysis/place --emit recipe --frozen --compile-timeout 30m --code-store "$CODE" --package-store "$STORE"
```

Review the hosted release with the four hashes, each under its member name.
Use the same package and code stores so the planner can verify the recipes.
An offline plan starts no services.

```sh
hirsel deploy app.hirsel --plan --offline --package-store "$STORE" --code-store "$CODE" \
  --recipe "agents=$AGENTS" --recipe "sessions=$SESSIONS" \
  --recipe "accounts=$ACCOUNTS" --recipe "compilers=$COMPILERS"
```

Inspect any remaining unchecked entries before relying on the plan. The
agent manager creates its own sessions during operation.

Do not reset existing state to recover an uncertain operation. Use the
[Hub protocol](os/API.md) for staging, publication, readback and recovery.

## Native checks

Choose the command for the changed package. The [verification guide](proofs/README.md)
lists matching simulations and end-to-end exercises.

Each test run must approve every grant kind its package's tests declare with
`--grant KIND`. A run that lacks one stops before building and names it.

```sh
hirsel test --all owner --frozen
hirsel test --all mosaic/place --frozen --grant Clock --grant Random --grant Tasks
hirsel test --all bundle --frozen --grant Fs
hirsel test --all os/hub --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all agents/manager --frozen --grant Clock --grant Random --grant Net
hirsel test --all accounts/place --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all dev/codebase/lib --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all dev/codebase/cli --frozen --grant Fs
hirsel test --all dev/desktop/place --frozen
```

The served Codebase and session integration laws need the installed
Places harness. The [workspace law](dev/analysis/cli/inputs_test.hirsel)
needs the registered Compiler worker, checked images and read-only input grants.
[Agents](agents/API.md#tests) describes the isolated authoring fixture.
Run `npm ci` and `npm test` only for browser tests. Local browser doubles
exercise UI behavior without an installed Hub.

## Installation limits

The [two-host adapter](tests/journey-hosts/README.md) probes installation.
It still needs owner pairing and live App installation to complete Install. Automatic
host setup, local workspace upload, Home catalog refresh and personal session
renewal require host integration. [Home](home) and [Canvas](home/canvas)
consume a display catalog. Never distribute a Hub credential to them.
Dev works directly on verified Codebase bytes without a filesystem checkout.
Compiler diagnostics include test sources. Keld still needs to demonstrate a
build and test of the frozen proposal through the installed service. A successful recipe
build or SDK export does not establish an installed service, a working
provider or a deployment.
