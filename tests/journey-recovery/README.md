# Recovery on a disposable installation

This executable supplies operations for [Leave and Recover](../../journey/README.md)
and an independent Store drill. It never writes journey events. The adapter
owns the two installations, the actual member and session observations, and
cleanup. Run everything on the machine that owns the disposable Store.

## Build and exercise the Store

The drill needs the Hub's internal transaction handlers, the invitation row
and Mosaic's paint and read operations. Its manifest compiles the original
source files together with the consumer. The scratch package keeps
Mosaic's name because Runner checks the package-qualified operation
fingerprints. Stage it in a separate directory so the application manifest
and trust stay intact. Use a rolling kit with Store tools, platform guest
support and `store.bound_grant`, from a Keld archive with the Mosaic receiver.

```sh
umask 077
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel" HIRSEL_MAX_JOBS=8
export HIRSEL="$HIRSEL_CACHE_DIR/self-host/hirsel"
work=$(mktemp -d "$HOME/.cache/hirsel-scratch/keld-recover-XXXXXXXX")
mkdir -p "$work/os" "$work/mosaic" "$work/tests"
cp -R os/hub os/invitations "$work/os/"
cp -R mosaic/place "$work/mosaic/"
cp -R tests/journey-recovery "$work/tests/"
cp tests/journey-recovery/recovery.hdata "$work/hirsel.hdata"
cp tests/journey-recovery/recovery.lock "$work/hirsel.lock"
cd "$work"
"$HIRSEL" build . --locked --grant Exec=host -o recovery \
  --approve sha256:1911b59cd388c069a4de0de122c725d07810139c0dd9964a4d75f953b2afdf98
./recovery guards
```

For the earlier rolling kit at `ffcb0f045d6`, extract Hirsel's `core` archive
at that revision into scratch and overlay `core/programs` at `1736e36f1f6`.
Append `--libraries core --package-store core/vendor` to the build command.

`guards` binds the Hub and Mosaic schemas in one temporary Directory Store.
Mosaic owns the invitation table. The drill checks the sketch offer against
the operations registered with Runner, saves a confirmed reference and a
Home repair intent, and lets Ben redeem and paint through Mosaic. It captures
the open Store, withdraws Ben and commits a different stroke. After reopening
the source it restores the exact earlier boundary to a fresh StoreId and
verifies the restore origin.

The child must retain the original drawing, Ben's **bound** invitation
and its accepted Mosaic session. The Hub
must show a closed reference and reject the former intent, route repair, the
old Hub identity and a nonowner confirmation. The drill supplies fixture
callers, release metadata and permission scopes. Each receiver transaction
binds its grant with `store.inherit_grant` and calls Mosaic's owner, guest,
board or sketch operation. The invitation's numeric group incarnation is
independent of the bookmark's Place key. The drill checks each change
of incarnation or serving generation in isolation. Mosaic must refuse both
reads and strokes from Ben before and after the replacement is confirmed.
Jo must read the captured board through a fresh grant. The drill reopens
both Stores. This demonstrates the storage and policy behavior only.
A host must independently issue a fresh birth and generation.

To exercise the sealed CLI path on the same disposable workload, continue
in the scratch directory. This example discards the operator recovery key.
Use it only for throwaway custody. Keep the same private configuration
directory for the whole run.

```sh
export XDG_CONFIG_HOME="$PWD/config"
mkdir -m 700 "$XDG_CONFIG_HOME" keld-ada
recipient=$(head -c 32 /dev/urandom | "$HIRSEL" secret recovery-public)
"$HIRSEL" secret init --state keld-ada --recovery-recipient "$recipient" >/dev/null
"$HIRSEL" store custody-init --custody keld-ada --deployment keld --tenant ada >/dev/null
./recovery sealed keld-ada
```

This mode stops the writer before backup and fails on CLI refusal. It uses
the recorded pointer, plans the restore, applies that boundary, verifies
the new Store and runs the same policy checks as `guards`. Both modes remove
their own Store directories on return. Remove the disposable scratch
directory including custody when done.

## Lifecycle commands for the host adapter

Use a kit that includes Hirsel `fb723fa56b21`. Kit `ffcb0f045d6` can run
the sealed drill with the libraries above. It rejects `host adopt --recipe`
and omits the absolute destination from its restore receipt. The sealed
drill uses the actual plan, token and published child to check the admission
parsers against in-memory examples of the newer replies. Those checks
exercise changed grants, destinations, boundaries, releases and serving
identities. They never submit an adoption or write a host receipt.

Run the helper from a private disposable Keld archive on Ada’s machine.
Keep the same physical working directory, exported `PWD`, backup custody
and sealing configuration throughout. Use one fresh run directory per
group. The CLI must have the original composition, reviewed code under
`.hirsel/code` and packages under `.hirsel/keld-store`. The helper selects
`headless.hirsel` for `hub` and `mosaic/app.hirsel` for `mosaic`, with the
original `deploy.trusted=true` setting. Use this flow only for sources
deployed with those settings. A Hub backup covers its references. The
drawing and guest sessions belong to Mosaic and need their own capture.

### Capture before withdrawal

Sign in to the source host in a disposable operator profile. Pin the
source group and numeric incarnation, 32-hex StoreId and reviewed 64-hex
build recipe. Pause writes while Ben still has access.

```sh
"$HIRSEL" login "$STATE" --local
"$work/recovery" capture "$STATE" "$GROUP@$INCARNATION" "$STOREID" "$RECIPE"
```

The helper checks `status --ready` before and after the online backup.
It saves the source Catalog, birth, generation, activation, assembly and
recipe in `recovery-cut/` before shutdown. Compare authorized and durable
drawing reads at that capture before reporting `backup-saved`. Only then
withdraw Ben and publish the distinct drawing change.

### Repair Home independently

With the paired owner's `HUB_JWT_HEX` available to the trusted CLI,
run `recovery home HUB KEY CURRENT TARGET` using the pinned WSS Hub
address, hex Home key and reviewed 64-hex template hashes. Use a broken
edition first, then reverse the hashes for the repair. This path calls
the Hub directly, cancels held work on this disposable Home, checks the
saved plan, moves the same birth and compares the new activation,
template and first reference page. Independently observe the broken
and repaired Home in the browser.

### Admit the replacement

Start a separate empty replacement host with a fresh Catalog. Use relative
state paths. Keep the target group directory absent. Sign in locally to
the replacement, record its 32-hex Catalog ID as `CATALOG` and keep that
operator context selected through readback.

```sh
"$work/recovery" restore "$STATE" replacement
"$HIRSEL" login replacement --local
"$work/recovery" adopt-plan replacement "$CATALOG"
"$HIRSEL" op inspect @recovery-cut/adoption.json
```

Restore uses the saved pointer and the exact boundary from the restore
plan. It checks the committed child, absolute destination under
`replacement/groups/` and Store verification. The helper keeps the
original receipt in `recovery-cut/restore.json`. The creation plan must
name that child, restore attempt, release, boundary, source assembly and
host-relative destination. The Store's recorded recipe is checked against
the restore plan separately from the build recipe passed to the CLI.

Review the operation, source, requested grants and settings. Only if the
creation plan matches the intended installation, supply its exact
`result.plan_digest` as `CREATION_DIGEST`.

```sh
"$work/recovery" adopt-apply replacement "$CATALOG" "$CREATION_DIGEST"
```

Apply checks the saved plan against a new plan before submitting the
reviewed creation with the same request ID. Exit 75 with
`admission-awaits-operator` leaves a later decision in
`recovery-cut/held.json`. Inspect its `operation.id` as `OP` with
`hirsel op inspect "$OP" --context local`. Only after a separate review
of that decision, use its own `result.plan_digest` as `ADMISSION_DIGEST`.

```sh
"$HIRSEL" op decide "$OP" --approve "$ADMISSION_DIGEST" --context local --json
"$work/recovery" adopt-read replacement "$CATALOG"
```

An immediately installed apply performs the same readback automatically.
After a lost reply, use `adopt-read` for the recorded operation. The helper
compares `op get --wait` with a separate `status --group NAME@INCARNATION
--ready` read. It requires the replacement Catalog, fresh birth and
generation, matching child StoreId, activation, assembly, release binding
and serving health. Local readbacks stay in `recovery-cut/installed.json`
and `recovery-cut/ready.json`.

Serving proves host admission only. Check closed references and old-session
refusal before fresh owner confirmation. Then verify fresh selection, a
new authorized drawing read matching the backup, and Ben’s explicit refusal.
Return `unavailable` for missing admission, pairing, UI or readbacks.
Never forward pointers, credentials, URLs or raw CLI replies as evidence.
Stop both hosts and remove the private run directory on exit.
