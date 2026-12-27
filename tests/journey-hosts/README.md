# Two disposable Keld hosts

Build this adapter and the [journey driver](../../journey/README.md) from their own
workspaces. These commands start in Keld's Git root on the SSH client. The
adapter's environment grant reads `HIRSEL`, `KELD_HOSTS`, `KELD_REVISION` and `KELD_BOAT`.
HostExec runs Git, the pool selector and SSH or Boat as the current user.

```sh
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
mkdir -p out
(cd tests/journey-hosts && "$HIRSEL" build . --grant Exec=host \
  --approve sha256:1df977a605e64c1adcea589b2f31faff64f4ced54deb750e6e75be68e46ebfdf \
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

By default the adapter runs `/workspace/code/hirsel-briefs/tools/pick-box 2`.
Set `KELD_BOAT` to an existing Boat sandbox ID to use one pool machine for
Ada and that sandbox for Ben. Two comma-separated sandbox IDs run Ada and
Ben on Boat in that order. Use disposable VMs without saved credentials.
The adapter removes its scratch Stores. The caller owns the VM lifetime.

Both hosts need noninteractive SSH, Linux
x86-64, Bubblewrap, a systemd user manager with cgroup v2 delegation and a
Hirsel kit with Fleet and App installation support. The adapter checks the
revision and CLI digest against the local `HIRSEL`. If a remote shared kit
has a different revision, the matching kit must already be staged there in
`~/.cache/hirsel-scratch/keld-kit-REVISION`. Each host uses its own warm cache.
To stage the same installed kit on a fresh Boat sandbox, set `BOX` to its ID
and run the following from the SSH client. This copies only the kit.

```sh
kit="$(dirname "$HIRSEL")"
rev="$(head -1 "$kit/revision")"
dest=".cache/hirsel-scratch/keld-kit-$rev"
tar -C "$kit" -cf - . | boat ssh "$BOX" "mkdir -p .cache/hirsel '$dest' && tar -C '$dest' -xf -"
```

One Git archive of the selected commit (default HEAD) carries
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

Each worker runs a loopback bucket, a Fleet controller and a Host under a
transient service. It creates a new recovery key and logs in locally to
the new Catalog. It submits the Hub recipe, approves creation and admission,
reviews the registration for node 1, approves it, places it and checks the
installed operation and serving status. It uses its short-lived admin
credential to read `main/catalog`, `main/list_apps` and `main/references`.

Each worker requests a loopback operator listener in its own network namespace.
It checks for an empty operator inventory and runs
`hirsel host pair owner.invitation --context local`. With a separate, empty
HOME and XDG_CONFIG_HOME it runs
`hirsel login 127.0.0.1:17444 --invitation owner.invitation`. It checks that
the CLI consumed the file, that active-context `host show` and explicit-context
`ps --group hub` read the original Catalog, and that the Hub is serving.
The local inventory must now contain only the new operator's fingerprint.
The controller requires distinct operator fingerprints, Catalogs and Hub Store
identities. No credential, Store content or launch URL goes into the receipt.

Each worker plans its optional App from the archive and compares the plan's
inputs and permissions with the inspected archive before submitting. It
checks that the other App is absent, replays the reviewed plan, checks the
serving group and verifies each active selection with `call --list`. After
draining the Host, the paired profile must receive an explicit unavailable
response. On restart the worker checks the same Hub Store, Catalog and
operator. The paired owner must read the same active permissions and see
the other App as absent. The local profile then resubmits the plan and
must receive an unchanged result. Only then can the controller emit the
five Install events. A command failure or a missing helper fails the scene.

The focused tests exercise the CLI arguments, profile separation and
receipt checks using scripted replies. They reject changes to the archive,
member request, Catalog, permission selection or post-restart readback.

```sh
(cd tests/journey-hosts && "$HIRSEL" test . --frozen --test-timeout 300 --all -j 4)
```

The [guest adapter](guest/README.md) handles issuer approval, the one-use
browser form, Query pulls and recovered guest strokes. Its protocol tests
use scripted operator replies. Live calls require a paired owner, deployed
selections and a verified recipient.

## Scope

The host adapter implements Install. Join and subsequent scenes require
a live issuer and browser handoff. They report unavailable until connected.
Use the driver's exit status and receipt for evidence of a particular run.
