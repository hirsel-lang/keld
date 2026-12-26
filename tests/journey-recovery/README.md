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
  --approve sha256:56df09d4a859dea5bd5e2314e25c5c475dce76f390f70ecec9bef7bd0dc0aeb2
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

Use a fresh private working directory per run. Pass only run-local paths
and keep the same working directory and custody from capture through
restore. These commands are silent on success and report a stage or child
exit code on failure. Never forward a pointer, credential, URL or raw CLI
reply as evidence.

1. After verifying Ben still has access, pause writes and call
   `recovery capture STATE GROUP@INCARNATION STOREID` on Ada's machine.
   Supply the pinned 32-hex source StoreId. The command uses online
   `hirsel store backup`, checks the source and persists the pointer under
   `recovery-cut/`. Compare authorized and durable drawing reads at that
   capture before reporting `backup-saved`. Only then withdraw Ben.
2. With the paired owner's `HUB_JWT_HEX` available to the trusted CLI,
   run `recovery home HUB KEY CURRENT TARGET` using the pinned WSS Hub
   address, hex Home key and reviewed 64-hex template hashes. Use a broken
   edition first, then reverse the hashes for the repair. This path calls
   the Hub directly, cancels held work on this disposable Home, checks the
   saved plan, moves the same birth and compares the new activation,
   template and first reference page. Independently observe the broken
   and repaired Home in the browser.
3. Run `recovery restore STATE DEST` for a new relative destination.
   It plans against the saved pointer, selects that exact boundary,
   compares parent and head, requires a different child identity and runs
   Store verification. The local publication receipt stays in
   `recovery-cut/restore.json`. Admit the verified child through the host
   before comparing the restored board with the capture.
4. Require the replacement host to demonstrate old-session refusal,
   closure before owner confirmation, fresh selection and a new successful
   authorized read alongside Ben's explicit refusal. If host admission,
   pairing, UI or these readbacks are missing, return `unavailable`. Neither
   a StoreId nor a successful command proves a serving Place birth.
   Stop the installations and remove the private run directory on exit.
