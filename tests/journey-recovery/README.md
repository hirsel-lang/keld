# Recovery on a disposable installation

This executable supplies operations for [Leave and Recover](../../journey/README.md)
and an independent Store drill. It never writes journey events. The adapter
owns the two installations, the actual member and session observations, and
cleanup. Run everything on the machine that owns the disposable Store.

## Build and exercise the Store

The drill needs the Hub's internal transaction handlers, the invitation row
and Mosaic's paint and read operations. Its manifest compiles the original
source files together with the consumer. Stage them in a separate scratch
directory so the application manifest and trust stay intact. From a Keld
source archive containing this directory, use the following commands.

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
  --approve sha256:6b4dbd8e94a246331920e35564069afe638083d2db05b5ef7114239eae4c0ae5
./recovery guards
```

`guards` combines the three production schemas in one temporary Directory
Store. It saves a confirmed reference and a Home repair intent, accepts
Ben's invitation and paints a cell. It captures the open Store, withdraws Ben
and commits a different stroke. After reopening the source it restores the
exact earlier boundary to a fresh StoreId and verifies the restore origin.

The child must retain the original drawing and Ben's **bound** row. The Hub
must show a closed reference and reject the former intent, route repair, the
old Hub identity and a nonowner confirmation. The drill supplies fixture
callers, Place keys, offers and serving generations. It exercises the real
invitation guard with closed, changed generation and changed birth inputs.
It confirms the replacement, grants Jo a fresh selection, checks Ben again
and reopens both Stores. This demonstrates the storage and policy behavior
only. A host must independently issue a fresh birth and generation.

To exercise the sealed CLI path on the same disposable workload, use
`./recovery sealed STATE` with a relative path to initialized scratch custody.
For host sealing, set `XDG_CONFIG_HOME` to a private 0700 scratch directory
before initialization and keep it for all subsequent commands. This mode
stops the writer before backup and fails on CLI refusal. Both drills remove
their own Store directories on return.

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
