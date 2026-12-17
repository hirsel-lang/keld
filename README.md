# HirselOS

HirselOS starts as one headless Hub. An owner uses Hirsel's MCP bridge to publish a
Place, create an instance, inspect it, upgrade it or remove it. Each web application
gets a separate origin. The Hub has no desktop dependency.

Home opens independent apps. Canvas lays the same apps out spatially. Open Agents to
name an agent and give it instructions. A host with confirmed fork support can
branch an existing conversation. Accounts controls permission to use a model.
Hirsel Dev edits projects held by Codebase and checks saved revisions with the compiler.
It can send a saved revision and selection to Agents for review. The project owner
decides what lands. Loops and Mosaic demonstrate branching and shared editing.

| Component | Source and contract |
| --- | --- |
| Hub and application lifecycle | [Hosted Hub](os/hub), [MCP operations](os/API.md) |
| Home and Canvas | [App catalog](home), [spatial view](home/canvas) |
| Accounts | [Model access and request limits](accounts/README.md) |
| Demos | [Loops](loops/web), [Mosaic](mosaic/web) |
| Installation policy | [Base classes](os/app.hirsel), [Agents composition](distribution/app.hirsel) |
| Project storage and review | [Codebase](dev/codebase/API.md) |
| Compiler queries | [Analysis](dev/analysis/API.md) |
| Manager, sessions and tools | [Lash integration](agents/API.md) |
| Workbench | [Browser UI](dev/web/README.md), [client API](dev/web/API.md) |
| Design history | [Decisions](docs/decisions.md) |

## Local prerequisites

Use a matched Hirsel installation with the CLI, platform host, compiler worker,
standard library, checked toolchain packages and images. The Hub needs typed
class policy, frozen Runner startup plans, recovered transactions and
`places.publish` with a request ID and publication guard. The frozen libraries
use QUIC 1.4.0 and H3 1.0.8. Agents also requires workspace
queries, `std.lock.inventory`, `hirsel lock inspect --stdin --json`,
`hirsel dev --prepare-class`, worker limits for pinned children and Compiler
tests, and `hirsel secret init --app`.
The Hub, Codebase, compiler, Accounts, Mosaic and Lash sessions run in Hirsel. The local operator
and its end-to-end harness use Python 3.10 or later with `cryptography`.
OpenAI sign-in and its tests also use `PyJWT[crypto]>=2.7,<3`.
The [native checks](#native-checks) only need Hirsel and the fetched packages.
The browser tests use Node.

Run the commands from this repository. Put the installed CLI on `PATH`, or set
`HIRSEL` to its absolute path. If the matching `platform_main` is separate, set
`HIRSEL_PLACE_TEST_HOST` to the directory containing it. Keep state outside the
source tree and restrict it to your user.

Use a separate cache for this installation. The Hub can start with an empty
cache. Keep the same state and cache between launches.

~~~sh
umask 077
export HIRSEL="${HIRSEL:-hirsel}"
export HIRSEL_CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/hirsel-os"
export STORE="$HIRSEL_CACHE_DIR/packages"
export STATE="$HOME/.local/state/hirsel-os"
mkdir -p "$STATE" "$HIRSEL_CACHE_DIR"
~~~

## Run the headless Hub

The headless Hub needs no Dev checkout, desktop import or agent packages.
Use the full repository or export just these files to a new directory.

~~~sh
mkdir "$HIRSEL_CACHE_DIR/headless-source"
git archive HEAD run os tools/owner.py tools/hub.py tools/drive.py tools/bundle.py |
  tar -x -C "$HIRSEL_CACHE_DIR/headless-source"
~~~

Run the following commands from the checkout or the exported directory.
The exported operator offers `start`, `prepare`, `apps` and `mcp`.

~~~sh
./run --state "$STATE" start --port 31249
~~~

Review the requested class, its code and its limits. The operator sets a 64 MiB
image limit and a 1 GiB publisher memory limit on each launch. On a new deployment the
first command stops and prints a review digest. Once you approve that exact
policy, use the displayed digest in the next command.

~~~sh
./run --state "$STATE" start --port 31249 --approve-classes "$DIGEST"
~~~

Keep that process running. In another terminal with the same environment, set
the Hub address. The first example lists the applications. The second runs an
MCP server over stdio with a single operation exposed.

~~~sh
export HUB_URL=ws://127.0.0.1:31249/hirsel
./run --state "$STATE" apps list
./run --state "$STATE" mcp --allow main/list_apps
~~~

Use `./run` as the MCP server executable with those arguments. Add one
`--allow main/OPERATION` per required operation. The operator issues a temporary
owner credential for the bridge. Do not copy the signing key into a program,
a connection file or an MCP configuration.

### Browse apps in Home

The optional [Home view](home) lists installed apps, linked views supplied by the
operator and pinned services. Inspect installed endpoints and activations in
**Details**. Only independently configured links open browser views.
Press `/` to search by name, address or key.
**Refresh** reads the Hub again. An unavailable Hub leaves a warning and hides
old instances. Independently configured links can still be opened.

Home and Canvas refresh the catalog every 30 seconds while visible and when you
return to the tab. Serve the full `home/` directory, including `canvas/`, on a
private origin separate from all children. The operator on that origin handles
`GET /catalog.json` using this fixed command with a trusted state and Hub URL.

~~~sh
./run --state "$STATE" apps catalog
~~~

Return its parsed result as `hub` alongside a `links` array. Use `hub: null`
if the read fails. For example, an empty Hub with one independently hosted view
has this response.

~~~json
{
  "hub": {"apps": [], "services": []},
  "links": [{"name": "Hirsel Dev", "view": "https://dev.example.org/", "icon": "dev"}]
}
~~~

Keep the handler private, require the same origin, disable caching, and accept
no arguments from a browser. Keep the signing key, bridge credential and
operator state outside the web root. The [catalog contract](os/API.md#home-inventory)
explains the difference between an app endpoint and a browser view.

### Publish and upgrade a Place

Choose a frozen workspace and a member directory relative to it. For a single
package use `.`. A web release maps a local directory to the approved read-only
`web` root. Omit the assets option for a headless Place.

The operator runs `hirsel vendor` on a private copy of the captured source.
This includes libraries supplied through the installed toolchain even when
they have no file in the local package store. Pass `--store DIR` to select
another frozen package store. A stale lock or missing package stops the
operation before the first upload.

Publication can take longer than a single MCP call. The operator prints the
16-byte ticket in hex on stderr before submitting the tree. Save it. If the
reply is lost, use `apps publication "$TICKET"` with the same Hub state, even
after restart. Stop on `InDoubt`. Running `apps publish` again creates a new
operation. Successful admission returns a JSON object with the template hash.

~~~sh
./run --state "$STATE" apps publish "$WORKSPACE" --package "$MEMBER" --assets "web=$PUBLIC"
./run --state "$STATE" apps install sample --template "$HASH" > "$STATE/sample.json"
./run --state "$STATE" apps inspect sample --template "$HASH"
~~~

The install receipt's `child.value.reach.base` describes the service endpoint.
It does not establish a browser site. Private classes and Wire-only publication
provide no site. Open a private web app only through an authenticated Hub
handoff to its explicitly approved, distinct per-birth HTTPS hostname. Without
that handoff the browser view is unavailable. Ordinary development routes are
unchanged.

Keep the issued hostname and port. Restart the Hub with the same state and fixed
port to retain each child's address. To upgrade, publish the next workspace,
review the saved instance and select an explicit fate for pending work.
This example cancels pending work. Use `Release` only if that is the intended policy.

~~~sh
./run --state "$STATE" apps upgrade sample --template "$NEXT_HASH" \
  --observation "$STATE/sample.json" --held Cancel > "$STATE/updated.json"
~~~

A retry uses the same observation, target and fate. After an uncertain reply,
inspect the instance before sending another write. Keep observations in separate files.
Removing an instance requires an observation of that birth. See the [Hub
contract](os/API.md) for staging, limits and recovery.

## Install Agents

The Agents composition runs Agents, sessions and Accounts on one Hub. It installs no
project, compiler or workbench. Hirsel Dev and app access are separate choices.

App offers are selected at preparation time. Changing the offers requires
rebuilding and reviewing the affected classes. Component tests use a scripted
model. Dynamic app installation and the complete installed grant, call,
revocation and restart flow are still awaiting verification.

From the full checkout, import the desktop libraries once into a new package
store. Fetch the agent dependencies and verify each frozen workspace before
building the applications.

~~~sh
if [ ! -d "$STORE" ]; then
  "$HIRSEL" vendor import dev/desktop --archive dev/desktop/vendor/desktop.hpkg-set --package-store "$STORE" || exit 1
fi
"$HIRSEL" fetch agents --locked --package-store "$STORE" || exit 1
for project in os dev/desktop agents accounts mosaic dev/analysis dev/codebase
do
  "$HIRSEL" fetch "$project" --frozen --package-store "$STORE" || exit 1
done
~~~

The first fetch reads the [local agent archives](agents/vendor/ORIGIN.md).
The [desktop package set](dev/desktop/vendor/ORIGIN.md) supplies the frozen
libraries used by the application class. Preserve the package store between runs.

Use a separate state directory and port for this installation. The preparation
command writes public verification keys into a private deployment copy. The
checked-in keys authorize nobody. It records three choices, and each one stays off
until you select it:

- `--dev` adds the compiler, Codebase and the workbench for one project.
- `--openrouter` gives Accounts its OpenRouter network grant.
- `--apps <app>...` lets agents ask to use each selected opt-in app declaring
  `<app>/agent-tools.json` (for example `--apps mosaic`, which stages the
  reviewed tools from [`mosaic/agent-tools.json`](mosaic/agent-tools.json) into
  the manager). Agents still asks the owner before each grant.

A choice persists until you change it. `--no-dev`, `--no-openrouter` and
`--apps` with no names remove them. Changing a choice or an app's tools changes
the classes, so rebuild and review them again.

~~~sh
export AGENTS="$HOME/.local/state/hirsel-agents"
AGENTS_APP=$(./run --state "$AGENTS" prepare --agents --apps mosaic)
~~~

Initialize the local seal once, before the first launch. Keep a random 32-byte recovery key in private
storage separate from the deployment. Set `RECOVERY_KEY` to that file's path.
Record the public recipient printed by the initialization command. The manager
requires a fresh 32-byte MAC key. The session seed must match the public verifier
written into Accounts, each app and, with Dev, the compiler and Codebase. These
commands keep the bytes out of arguments and the source tree.

~~~sh
recipient=$("$HIRSEL" secret recovery-public < "$RECOVERY_KEY")
"$HIRSEL" secret init --app "$AGENTS_APP" --recovery-recipient "$recipient"
head -c 32 /dev/urandom | "$HIRSEL" secret set agents_manager_key --app "$AGENTS_APP"
"$HIRSEL" secret set agents_session_seed --app "$AGENTS_APP" < "$AGENTS/session.key"
"$HIRSEL" secret status --app "$AGENTS_APP" --manifest "$AGENTS_APP"
~~~

By default Accounts has no external network access or provider key. For a paid
OpenRouter installation, select `prepare --agents --openrouter` before building
the recipes. Set the key through `hirsel secret set accounts_openrouter --app "$AGENTS_APP"`
and review a model and request limit in Accounts before sending.

For [Sign in with ChatGPT](accounts/README.md#chatgpt), run `./run openai login`
or `./run openai login --remote` when the browser is on a different computer.
Review plan access with OpenAI and use `./run openai models` to check the
available models. The session belongs to the local operator. Agents still need
an OpenRouter allowance to send messages.

Stop the App before inspecting or rotating its secrets. Reuse the same deployment
directory. `hirsel dev --fresh` discards its Catalog, including sealed values.

Build each pinned template in the prepared workspace: `agent`, `session` and
`accounts`, plus `analysis` with Dev. Keep the same installed compiler, cache and
state for the builds, class review and launch. Each build prints its recipe hash.
After changing the deployment sources, choices, public verifiers, locked libraries
or toolchain, rebuild all of them.

~~~sh
for template in agent session accounts
do
  ./run --state "$AGENTS" recipe "$template" --store "$STORE" || exit 1
done
./run --state "$AGENTS" start --agents --port 31247 --json </dev/null
~~~

On the first run the command stops for class approval. Check the recipe hashes
against the build output. Review the classes and their grants. The manager can
ensure, list, fork and remove sessions. Only Accounts can have a provider binding.
With Dev, the compiler receives its own process. Set `AGENTS_DIGEST` to the
digest from the reviewed `class-approval` event.

On a cold installation, prepare one pinned class per invocation. Each command
uses the full review and all recipes, then exits without starting the Hub. Use
the same state and port throughout. Add `hub/compilers` with Dev. The final
command runs the Hub.

~~~sh
for class in hub/agents hub/sessions hub/accounts
do
  ./run --state "$AGENTS" start --agents --port 31247 --approve-classes "$AGENTS_DIGEST" \
    --prepare-class "$class" || exit 1
done
./run --state "$AGENTS" start --agents --port 31247 --approve-classes "$AGENTS_DIGEST"
~~~

From the second terminal, generate each browser client once into a new private
directory. `bundle` checks the compiler, workspace and exact module bytes against
each generation receipt. If any of those have changed, use a fresh directory.
Review each bundle and keep its printed SHA-256 digest for its setup stage.

~~~sh
export HUB_URL=ws://127.0.0.1:31247/hirsel
for client in agent accounts mosaic
do
  ./run sdk "$client" --out "$AGENTS/clients" --store "$STORE" || exit 1
done
./run bundle --view accounts --sdk "$AGENTS/clients" --out "$AGENTS/accounts"
./run bundle --view agents --sdk "$AGENTS/clients" --out "$AGENTS/agents"
./run bundle --view mosaic --sdk "$AGENTS/clients" --out "$AGENTS/mosaic"
# Review the digests and set ACCOUNTS_SHA, AGENTS_SHA and MOSAIC_SHA.
./run --state "$AGENTS" setup --accounts-bundle "$AGENTS/accounts" "$ACCOUNTS_SHA" --through accounts
./run --state "$AGENTS" setup --agents-bundle "$AGENTS/agents" "$AGENTS_SHA" --through agents
./run --state "$AGENTS" setup --app-bundle mosaic "$AGENTS/mosaic" "$MOSAIC_SHA" --through mosaic
./run --state "$AGENTS" setup
./run --state "$AGENTS" connect --view agents
./run --state "$AGENTS" connect --view accounts
./run --state "$AGENTS" connect --view mosaic
~~~

Each completed stage saves an installation receipt. Continue with the next
stage using the same Hub address and state. A changed birth, endpoint or activation
needs explicit review, even when the template matches. Setup refuses a Hub whose
services differ from the prepared choices, and app tools that changed after
preparation. The final setup provisions the services. The manager learns each
selected app's birth and address from the Hub's own install record. The browser
never chooses them.

Each connection file is for one view and expires 15 minutes after issue. Open its
printed URL and choose that file. Keep it private and delete it when done.
`connect --view accounts --reader` grants status access. Agents has its own
personal identity and read-only access to account status. An agent can call
Mosaic only through a tool the owner granted to that session. Sending a Lash
message uses the configured provider and can incur charges. On an idle thread,
**Fork** copies the conversation at the displayed version. **Remove** retires
only that instance. Neither command sends a model request.

To use a session's tools from a local MCP client, run
`./run --state "$AGENTS" agent-mcp --session NAME --birth BIRTH` with the name
and birth shown in Agents. It reads the installation from the state directory
and keeps its credential out of arguments.

### Add Hirsel Dev

Hirsel Dev edits a project held by Codebase and checks saved revisions with the
compiler. It can send a saved revision and selection to Agents for review. The
project owner decides what lands. Select it with `prepare --agents --dev`, build
the `analysis` template as well, approve `hub/compilers` with the other classes
and generate the `codebase` and `compiler` clients. Install the workbench and
Codebase before the final setup.

~~~sh
./run sdk codebase --out "$AGENTS/clients" --store "$STORE"
./run sdk compiler --out "$AGENTS/clients" --store "$STORE"
./run bundle --dev --sdk "$AGENTS/clients" --out "$AGENTS/release"
# Review the digest and set BUNDLE_SHA.
./run --state "$AGENTS" setup --bundle "$AGENTS/release" "$BUNDLE_SHA" --through desktop
./run --state "$AGENTS" setup --through codebase --project Hirsel
./run --state "$AGENTS" setup
./run --state "$AGENTS" connect --view dev
~~~

With Dev, the final setup also loads the compiler's library inputs and creates the
project target `main`. `connect --view dev --reader` grants read-only project access. Dev
credentials never pass to Agents. **Ask an agent** opens a draft with the saved
revision. Check the context and select Chat, Read project or Propose changes
before sending. Saving or removing a conversation keeps the project's changes intact.

To install Hirsel Dev and Codebase alone on a plain Hub with no Agents, Accounts,
compiler or model, start the Hub with `./run --state "$STATE" start --port 31249`
(without `--agents`), generate only the `codebase` client, bundle without `--dev`
and run `setup` against that state directory:

~~~sh
./run sdk codebase --out "$STATE/clients" --store "$STORE"
./run bundle --sdk "$STATE/clients" --out "$STATE/release"
# Review the digest and set BUNDLE_SHA.
./run --state "$STATE" setup --bundle "$STATE/release" "$BUNDLE_SHA" --through desktop
./run --state "$STATE" setup --through codebase --project Hirsel
./run --state "$STATE" setup
./run --state "$STATE" connect --view dev
~~~

## Work on a project

Use a directory containing exactly the project you intend to import. Capture
replaces a change's entire tree, including dotfiles. Keep keys, local deployment
state and build caches out of it. To try the workbench on its own code, use
a clean export of this repository and an empty `main` target.

~~~sh
WORK=$(mktemp -d)
mkdir "$WORK/source"
git archive HEAD | tar -x -C "$WORK/source"
BASE=$(./run --state "$AGENTS" codebase open first-import --target main)
TIP=$(./run --state "$AGENTS" codebase capture "$WORK/source" --change first-import --expect "$BASE")
./run --state "$AGENTS" codebase export "${TIP%:*}" "$WORK/readback"
diff -r --no-dereference "$WORK/source" "$WORK/readback"
~~~

The operator obtains a short-lived credential for each command. It uses reader
access for lookups and exports. The export verifies each file and the whole
tree digest, including executable modes and symlink targets.

Open `first-import` in the workbench, review the diff, propose it and land
the reviewed proposal. Create another change against `main` to edit the
project. If another writer moved the tip, recovery leaves the merged edits
unsaved. The [Codebase commands](dev/codebase/API.md#using-it-from-a-script)
also support guarded proposals, landing and conflict inspection.

In a saved Hirsel file, choose **Compiler** and select a name. Follow the
definition, references or transitive callers, or inspect its authority. A missing
member or a truncated answer stays visible. To use the compiler directly, run

~~~sh
python3 tools/analysis.py os --references inventory --dependents inventory --transitive
~~~

## Native checks

After fetching the frozen packages above, run a single suite directly or loop
over the service and compiler suites. These tests run without Python, Node or a provider key.

~~~sh
"$HIRSEL" test dev/codebase/served --frozen --package-store "$STORE"
~~~

~~~sh
check_compiler() {
  "$HIRSEL" test "$@" --frozen --package-store "$STORE" \
    --set host.registry.check.cpu_seconds=20 \
    --set host.registry.check.wall_ms=20000 \
    --set host.registry.check.memory_bytes=536870912
}
for package in os/hub dev/desktop dev/codebase/lib dev/codebase/place \
               dev/codebase/served dev/analysis/place dev/analysis/cli agents/manager agents/session accounts/place mosaic/place
do
  check_compiler "$package" || exit 1
done
~~~

Use two read-only grants to check every frozen project, including its tests,
in the installed worker. The [project test](dev/analysis/reader/inputs_test.hirsel) checks
each member and library identity, coverage, diagnostics and omitted rows.

~~~sh
check_compiler dev/analysis/reader \
  --exact local/inventory@1/inventory/frozen_workspaces \
  --rebind-dir "source=$PWD" --rebind-dir "packages=$STORE"
~~~

The [served Codebase test](dev/codebase/served/laws.hirsel) starts a loopback
Place and checks what an owner, an agent and a reader can do. The [session
tests](agents/session/tests.hirsel) exercise real project tools with a scripted
model. The separate [authoring test](tests/author.hirsel) runs as part of the
self-hosting exercise against already running services.

## Operator and browser checks

These cover the operator CLI, the compiler adapter and browser interactions.

~~~sh
python3 -B -m unittest discover -s tests -p 'test_*.py'
npm ci
npm test
python3 -B tools/analysis.py os --references inventory --store "$STORE"
~~~

Offline tests read the frozen project with `hirsel lock inspect --stdin --json`.
The browser sends the same bytes to the [compiler service](dev/analysis/reader/inventory.hirsel)
through `main/inspect_lock`. Neither path follows a package locator.

The [installed tests](tests/installed.py) run against local private state.
[The self-hosting test](tests/roundtrip.py) uses a clean source export, a
real browser and independent byte and file-mode checks. Its `contested` action
discards a write reply, verifies the saved bytes on a separate connection and
checks that replacing a proposal invalidates an open confirmation in another
browser. [The site test](tests/published.py) compares the running Place’s title
with its HTML and JavaScript after publication, restart, upgrade and rebirth.
The provider smoke requires an explicit live invocation and is excluded from the test commands above.
