# Two disposable Keld hosts

Build this adapter and the [journey driver](../../journey/README.md) from their own
workspaces. These commands start in Keld's Git root on the SSH client. The
adapter's environment grant reads `KELD_HOSTS` and `KELD_REVISION`. HostExec runs
Git, the pool selector and SSH as the current user.

```sh
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
mkdir -p out
(cd tests/journey-hosts && "$HIRSEL" build . --grant Exec=host \
  --approve sha256:100c4e3d65b631ba82cfda5d711fddd78600abe56d8e1f6c822352ef4c9bb9d0 \
  -o "$OLDPWD/out/journey-hosts")
export KELD_HOSTS="$PWD/out/journey-hosts"
export KELD_REVISION="$(git rev-parse HEAD)"
out/keld-journey scene install 42
```

For installation diagnostics without the driver, run
`printf 'scene install\nstop\n' | "$KELD_HOSTS" 42`. Use `replay install` for the
same headless check. The adapter reports the scene on stdout and writes
sanitized diagnostics to stderr. Its exit code covers protocol and teardown.
Only the driver judges the requested checkpoints. Neither a blocked command
nor a successful plan earns an event.

## What runs

The first install request invokes `/workspace/code/hirsel-briefs/tools/pick-box 2`.
The first box is Ada's and the second is Ben's. Both need batch SSH, Linux
x86-64, bubblewrap with a private network namespace, and the shared Hirsel
kit and cache. One Git archive of the selected commit (default HEAD) carries
the same executable to both. Uncommitted changes stay out. Each SSH command
creates a fresh scratch directory and starts the worker with private process
and network namespaces, loopback only, a disposable home and the shared
cache. It removes its directory on exit. The controller closes both workers
on `stop` or EOF and waits for SSH to finish. A disconnected worker also sees
EOF. Each remote session has a 25-minute maximum lifetime.

Each worker generates an Ed25519 key in memory and passes only public JWKS
to the Hub as `--admin-jwks`. The seed identifies the scenario and never
determines trust. The controller compares hostnames, shared kit revisions
and public key fingerprints. Each worker imports the frozen vendor archive,
checks the selected headless entry and verifies its recipe with the four
unused Places grants withheld.

Ada fetches the pinned invitations archive from Mosaic's own workspace
into the worker's package store. Ada packs [Mosaic](../../mosaic/place/SHARING.md#check-the-app-archive)
and Ben packs [Calendar](../../calendar/app.hirsel), both with frozen inputs.
Each worker inspects the resulting archive, compares its root to the pack
result and checks the single exposed Runner endpoint. Ada expects eight
offers on `mosaic/drawing` and Ben expects three on `calendar/agenda`.
The workers check the exact key sets, callable paths in the checked
identities, operation kinds and recovery modes. These checks do not deploy
an App, grant access or earn an installation event.

The live probes use `hirsel fleet dev start --nodes 1` and the installed
`hirsel dev` host. A dev Catalog has no Fleet controller. Even a successful
bucket probe does not establish that the Hub is deployed to Fleet. When
dev announces a serving Hub, the worker logs in locally at the app's state
directory and checks the Catalog and Hub readiness. It uses its short-lived
admin credential for `main/catalog`, `main/list_apps` and `main/references`.

Each worker requests a loopback operator listener in its own network namespace.
It checks for an empty operator inventory and runs
`hirsel host pair owner.invitation --context local`. With a separate, empty
HOME and XDG_CONFIG_HOME it runs
`hirsel login 127.0.0.1:17443 --invitation owner.invitation`. It checks that
the CLI consumed the file, that active-context `host show` and explicit-context
`ps --group hub` read the original Catalog, and that the Hub is serving.
The local inventory must now contain only the new operator's fingerprint.
The controller requires distinct operator fingerprints, Catalogs and Hub Store
identities. No credential, Store content or launch URL goes into the receipt.

The focused protocol test exercises the CLI arguments, profile separation and
receipt checks using scripted replies. It also checks that a failed login,
an unconsumed file, a different Catalog or a missing enrollment cannot count
as pairing.

```sh
(cd tests/journey-hosts && "$HIRSEL" test . --frozen --test-timeout 300 --all \
  --exact local/journey_hosts@1/main/paired_owner_requires_independent_readback)
```

The [guest adapter](guest/README.md) handles issuer approval, the one-use
browser form, Query pulls and recovered guest strokes. Its protocol tests
use scripted operator replies. Live calls require a paired owner, deployed
selections and a verified recipient.

## Current boundary

On shared kit `ffcb0f045d6`, both Hub recipes passed verification on separate
machines. The installed CLI still refuses both single-node
Fleet dev startup and the App's selected `main.headless` function with exit
75. Reproduce in a disposable, loopback-only namespace in a Keld archive
with a fresh HOME and fresh state.

```sh
"$HIRSEL" fleet dev start --state "$PWD/fleet" --nodes 1 --json
"$HIRSEL" dev headless.hirsel --no-reload --json
"$HIRSEL" dev headless.hirsel --set host.operator_listen=127.0.0.1:17443 --no-reload --json
```

The first command reports that startup requires daemon ownership. The second
reports that dev cannot serve `main.headless`. The adapter tries the recipe and dev
independently. The normal serving host requires a delegated cgroup and its
Fleet helpers. This adapter does not install units or start a public host.

The third command exits 2 with `unknown dev setting host.operator_listen`.
Dev must accept the setting and forward it to the installed host before live
pairing can run. Only this specific refusal triggers a local Hub check without
the setting. That check yields no operator fingerprint. A pairing failure never
retries with a local context.

The install scene returns `unavailable` until the host can prove owner pairing
and recovery. Local operator login alone is insufficient. Real application
installation, reachability checks and subsequent scenes remain unavailable.
The driver stops at the first missing observation.
