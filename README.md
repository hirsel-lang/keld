# HirselOS

HirselOS starts as one headless Hub. An owner uses Hirsel's MCP bridge to publish a
Place, create an instance, inspect it, upgrade it or remove it. Each web application
gets a separate origin. The Hub has no desktop dependency.

Hirsel Dev is an optional installation. The workbench edits projects held by Codebase,
asks a separate compiler service about saved revisions and sends work to Lash sessions.
A session can open and propose a change. The project owner decides what lands.

| Component | Source and contract |
| --- | --- |
| Hub and application lifecycle | [Hosted Hub](os/hub), [MCP operations](os/API.md) |
| Home | [Read-only application browser](home) |
| Installation policy | [Base classes](os/app.hirsel), [Dev composition](dev/distribution/app.hirsel) |
| Project storage and review | [Codebase](dev/codebase/API.md) |
| Compiler queries | [Analysis](dev/analysis/API.md) |
| Manager, sessions and tools | [Lash integration](dev/agent/API.md) |
| Workbench | [Browser UI](dev/web/README.md), [client API](dev/web/API.md) |
| Design history | [Decisions](docs/decisions.md) |

## Local prerequisites

The pinned Linux kit for these checks is `8893a4a1b18b4d04e0f04ed1d830dfa5b9fecbba`.
Use a matched Hirsel installation with the CLI, platform host, compiler worker,
standard library, checked toolchain packages and images. The Hub needs typed
class policy and guarded lifecycle operations. Dev also requires workspace
queries, `std.lock.inventory`, `hirsel dev --prepare-class` and
`hirsel secret init --app`.
The Hub, Codebase, compiler and Lash sessions run in Hirsel. The local operator
and its end-to-end harness use Python 3.10 or later with `cryptography`.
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
operator and pinned services. Choose an entry to see its details. Use **Open**
to visit a view on its own origin. Press `/` to search by name, address or key.
**Refresh** reads the Hub again. An unavailable Hub leaves a warning and hides
old instances. Independently configured links can still be opened.

The headless Hub has no web root for Home. Serve the six files in `home/` on a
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
ticket on stderr and returns a JSON object with the admitted template's hash.

~~~sh
./run --state "$STATE" apps publish "$WORKSPACE" --package "$MEMBER" --assets "web=$PUBLIC"
./run --state "$STATE" apps install sample --template "$HASH" > "$STATE/sample.json"
./run --state "$STATE" apps inspect sample --template "$HASH"
~~~

For a web Place, open the origin of `child.value.reach.base` in the install receipt.
The `/hirsel` path is the service endpoint. Local children use a separate listener.
Keep the issued hostname and port. Restart the Hub with the same state and fixed
port to retain each child's address. To upgrade, publish the next workspace,
review the saved instance and select an explicit fate for pending work.
This example cancels pending work. Use `Release` only if that is the intended policy.

~~~sh
./run --state "$STATE" apps upgrade sample --template "$NEXT_HASH" \
  --observation "$STATE/sample.json" --held Cancel > "$STATE/updated.json"
~~~

A retry uses the same observation, target and fate. After an uncertain reply,
inspect the instance before sending another write. A pending build can be
queried with `apps publication "$TICKET"`. Keep observations in separate files.
Removing an instance requires an observation of that birth. See the [Hub
contract](os/API.md) for staging, limits and recovery.

## Install Hirsel Dev

From the full checkout, import the desktop libraries once into a new package
store. Fetch the agent dependencies and verify each frozen workspace before
building the Dev applications.

~~~sh
if [ ! -d "$STORE" ]; then
  "$HIRSEL" vendor import dev/desktop --archive dev/desktop/vendor/desktop.hpkg-set --package-store "$STORE" || exit 1
fi
"$HIRSEL" fetch dev/agent --locked --package-store "$STORE" || exit 1
for project in os dev/desktop dev/agent dev/analysis dev/codebase
do
  "$HIRSEL" fetch "$project" --frozen --package-store "$STORE" || exit 1
done
~~~

The first fetch reads the [local agent archives](dev/agent/vendor/ORIGIN.md).
The [desktop package set](dev/desktop/vendor/ORIGIN.md) supplies the frozen
libraries used by the application class. Preserve the package store between runs.

Use a separate state directory and port for the Dev composition. It contains
the same application class plus a pinned manager, session class and compiler.
The preparation command writes public verification keys into a private
deployment copy. The checked-in keys authorize nobody.

~~~sh
export DEV="$HOME/.local/state/hirsel-dev"
DEV_APP=$(./run --state "$DEV" prepare --dev)
~~~

Initialize the local seal once, before the first launch. Keep a random 32-byte recovery key in private
storage separate from the deployment. Set `RECOVERY_KEY` to that file's path.
Record the public recipient printed by the initialization command. The manager
key is random. The provider command prompts for a value with terminal echo off.

~~~sh
recipient=$("$HIRSEL" secret recovery-public < "$RECOVERY_KEY")
"$HIRSEL" secret init --app "$DEV_APP" --recovery-recipient "$recipient"
python3 -c 'import secrets,sys; sys.stdout.buffer.write(secrets.token_bytes(32))' |
  "$HIRSEL" secret set dev_agent_manager_key --app "$DEV_APP"
"$HIRSEL" secret set dev_agent_openrouter_key --app "$DEV_APP"
"$HIRSEL" secret status --app "$DEV_APP" --manifest "$DEV_APP"
~~~

Stop the App before inspecting or rotating its secrets. Reuse the same deployment
directory. `hirsel dev --fresh` discards its Catalog, including sealed values.

Build each pinned template in the prepared workspace. Keep the same installed
compiler, cache and state for the three builds, class review and launch.
Each build prints its recipe hash. After changing the deployment sources,
public verifiers, locked libraries or toolchain, rebuild all three.

~~~sh
for template in agent session analysis
do
  ./run --state "$DEV" recipe "$template" --store "$STORE" || exit 1
done
./run --state "$DEV" start --dev --port 31247 --json </dev/null
~~~

On the first run the command stops for class approval. Check the three recipe
hashes against the build output. Review all four classes
and their grants. The manager can ensure, list, fork and remove sessions.
Only a session has the provider binding. The compiler receives its own process.
Set `DEV_DIGEST` to the digest from the reviewed `class-approval` event.

On a cold installation, prepare one pinned class per invocation. Each command
uses the full review and all three recipes, then exits without starting the Hub.
Use the same state and port throughout. The final command runs the Hub.

~~~sh
for class in hub/agents hub/compilers hub/sessions
do
  ./run --state "$DEV" start --dev --port 31247 --approve-classes "$DEV_DIGEST" \
    --prepare-class "$class" || exit 1
done
./run --state "$DEV" start --dev --port 31247 --approve-classes "$DEV_DIGEST"
~~~

From the second terminal, generate each browser client once into a new private
directory. `bundle` checks the compiler, workspace and exact module bytes against
each generation receipt. If any of those have changed, use a fresh directory.
Review the bundle, keep the printed SHA-256 digest and use it in the first
setup stage.

~~~sh
export HUB_URL=ws://127.0.0.1:31247/hirsel
for client in codebase agent compiler
do
  ./run sdk "$client" --out "$DEV/clients" --store "$STORE" || exit 1
done
./run bundle --dev --sdk "$DEV/clients" --out "$DEV/release"
./run --state "$DEV" setup --dev --bundle "$DEV/release" "$BUNDLE_SHA" --through desktop
./run --state "$DEV" setup --dev --through codebase
./run --state "$DEV" setup --dev
./run --state "$DEV" connect
~~~

Each completed stage saves an installation receipt. Continue with the next
stage using the same Hub address and state. A changed birth, endpoint or activation
needs explicit review, even when the template matches. The final setup provisions
the services, loads the compiler's library inputs and creates the project target
`main`.

Open the URL printed by `connect` and select the generated file. It expires
after 15 minutes. Keep the file private and delete it when done. Use
`connect --reader` for a read-only session without agent or compiler access.
Sending a Lash message uses the configured provider and can incur charges.
On an idle thread, **Fork** copies the conversation at the displayed version.
**Remove** retires only that instance. Neither command sends a model request.
Saving or removing a conversation keeps the project's changes intact.

## Work on a project

Use a directory containing exactly the project you intend to import. Capture
replaces a change's entire tree, including dotfiles. Keep keys, local deployment
state and build caches out of it. To try the workbench on its own code, use
a clean export of this repository and an empty `main` target.

~~~sh
WORK=$(mktemp -d)
mkdir "$WORK/source"
git archive HEAD | tar -x -C "$WORK/source"
BASE=$(./run --state "$DEV" codebase open first-import --target main)
TIP=$(./run --state "$DEV" codebase capture "$WORK/source" --change first-import --expect "$BASE")
./run --state "$DEV" codebase export "${TIP%:*}" "$WORK/readback"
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
for package in os/hub dev/desktop dev/codebase/lib dev/codebase/place \
               dev/codebase/served dev/analysis/place dev/analysis/cli dev/agent/session
do
  "$HIRSEL" test "$package" --frozen --package-store "$STORE" || exit 1
done
~~~

Use two read-only grants to check every frozen project, including its tests,
in the installed worker. The [project test](dev/analysis/reader/inputs_test.hirsel) checks
each member and library identity, coverage, diagnostics and omitted rows.

~~~sh
"$HIRSEL" test dev/analysis/reader --frozen --package-store "$STORE" \
  --exact local/inventory@1/inventory/frozen_workspaces \
  --rebind-dir "source=$PWD" --rebind-dir "packages=$STORE"
~~~

The [served Codebase test](dev/codebase/served/laws.hirsel) starts a loopback
Place and checks what an owner, an agent and a reader can do. The [session
tests](dev/agent/session/tests.hirsel) exercise real project tools with a scripted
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

The browser tests use the same [lock reader](dev/analysis/reader/inventory.hirsel)
as the compiler service. They call it locally through the [input command](dev/analysis/inputs/main.hirsel).

The [installed tests](tests/installed.py) run against local private state.
[The self-hosting test](tests/roundtrip.py) uses a clean source export, a
real browser and independent byte and file-mode checks. Its `contested` action
discards a write reply, verifies the saved bytes on a separate connection and
checks that replacing a proposal invalidates an open confirmation in another
browser. [The site test](tests/published.py) compares the running Place’s title
with its HTML and JavaScript after publication, restart, upgrade and rebirth.
The provider smoke requires an explicit live invocation and is excluded from the test commands above.
