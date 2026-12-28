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

Each worker imports the frozen vendor archive and generates an administrator
key in memory. Only the public JWKS reaches the Hub, as `--admin-jwks`. The
seed identifies the scenario and never determines trust.

Ada packs [Keld](../../app.hirsel), whose archive carries the Hub and Mosaic.
Ben packs Keld and [Calendar](../../calendar/app.hirsel). Each worker inspects
its archives and checks the exposed endpoints, offers and permissions against
the pack result.

Each worker then starts a loopback bucket, a Fleet controller and a Host, and
installs in this order:

1. Log in locally as the founder and pair the owner's separate, empty profile
   over the operator listener with `hirsel host pair` and `hirsel login`.
2. Deploy the Keld archive through the paired profile, so the owner's key owns
   the installation and can invite people to it.
3. Approve the Hub's use of Places as the founder with `--context local`. A
   paired profile cannot manage a Places namespace.
4. On Ada, publish Mosaic through the Hub and install it as a created Place.
   On Ben, deploy Calendar from its own archive.

Hosts serve HTTP behind a TLS proxy (`host.edge.tls=proxy`), with origins under
`ada.keld.test` and `ben.keld.test`.

After draining the Host the paired profile must receive an explicit unavailable
response. On restart the worker checks for the same Hub Store, Catalog,
operator and installed App, and submitting the release again must change
nothing. The controller requires distinct operator fingerprints, Catalogs and
Hub Stores. Only then does it emit the five Install events. No credential,
Store content or launch URL goes into the receipt.

The focused tests exercise the CLI arguments, profile separation and
receipt checks using scripted replies. They reject changes to the archive,
member request, Catalog, permission selection or post-restart readback.

```sh
(cd tests/journey-hosts && "$HIRSEL" test . --frozen --test-timeout 300 --all -j 4)
```

## Scope

The host adapter implements Install. Join and subsequent scenes require
a live issuer and browser handoff. They report unavailable until connected.
Use the driver's exit status and receipt for evidence of a particular run.
