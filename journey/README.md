# Two homes, one drawing

Build from the independent journey workspace. Run from Keld's Git root. The
driver needs host process access to start the two-home adapter, Node and the
installed Hirsel. The reviewed environment grant reads only `HIRSEL`,
`KELD_HOSTS` and `KELD_REVISION`. Use an absolute Hirsel path. A Git archive
run can supply the archived commit as `KELD_REVISION`.

```sh
npm ci
npm ci --prefix tests/journey-browser
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
mkdir -p out
(cd journey && "$HIRSEL" build . --locked --grant Exec=host -o "$OLDPWD/out/keld-journey")
```

For live scenes, build the [two-host adapter](../tests/journey-hosts/README.md). It
uses Git archive and two machines from the SSH pool or Boat.
Use disposable installations with separate trust and storage. No live Stores,
production installs, saved profiles or provider accounts belong in this run.

```sh
(cd tests/journey-hosts && "$HIRSEL" build . --grant Exec=host \
  -o "$OLDPWD/out/journey-hosts")
export KELD_HOSTS="$PWD/out/journey-hosts"
out/keld-journey run 42 > out/receipt.ndjson
out/keld-journey scene draw 42 > out/draw.ndjson
out/keld-journey replay < out/receipt.ndjson
out/keld-journey reduce < out/draw.ndjson > out/reduced.ndjson
```

`node tests/acceptance.mjs` runs `out/keld-journey run` by default, inheriting
stdin, stdout and stderr and returning the native exit status. It picks up
`out/journey-hosts` automatically unless `KELD_HOSTS` is set. The native driver
records the adapter binary and lock digests alongside its own. The adapter
writes installation diagnostics separately to stderr. Keep this stream
separate from the NDJSON receipt. The dispatcher also forwards
`run`, `scene`, `replay`, `reduce` and `probe`. A named scene starts fresh
and runs its prerequisites through the selected scene. The optional unsigned
32-bit seed defaults to 1. Exit 0 requires the requested observations and
successful cleanup. Exit 1 means failed, unavailable or blocked, including a
successfully reproduced failure. Exit 2 covers usage, invalid evidence and
replay divergence. The [frozen and customization checks](../docs/showcase.md#independent-checks)
run only when named individually.

If the live install or join is unavailable, runs reaching Join still invoke
`out/keld-journey probe` internally. It uses the real issuer Store law with
simulated power cuts. Run that selector alone without a browser or host pair
from `os/invitations` with the following command.

```sh
"$HIRSEL" test --all . --exact keld.hirsel.ai/invitations@1/invitations/independent_redemptions_under_power_cuts \
  --grant Tasks --locked -j 4 --test-timeout 300 --json
```

The driver checks the CLI exit and the exact executed row. A cached, empty,
incomplete or failed result cannot satisfy the probe. The probe never passes a
live scene. A missing adapter leaves Install unavailable. No link is invented.

## Adapter contract

* `KELD_HOSTS` names one executable. Its only argument is the decimal seed.
  Own both scratch installations, stop them and delete scratch material on
  `stop`, EOF or interruption. Use UTF-8 lines and flush each reply. The
  driver forwards adapter diagnostics to stderr and keeps them out of the receipt.
* Commands are `scene NAME` in order. For headless replay use `replay NAME`
  against the same public products. Reply with one `event NAME` per observed
  checkpoint below, in order, then `done`. Reply `unavailable` for missing
  support or `failed` for a failed check. Verify the product through its
  public calls and independent durable reads before emitting each event.
* At a starred event, pause for the indicated command, perform it and send
  `ack COMMAND` only after observing the effect. Reduction can substitute
  `continue` to skip that fault. Keep the same operations and readbacks.
* At the start of `scene join` send one line
  `browser {"ada":"URL","ben":"URL","jo":"URL"}`. Use Ada's paired Mosaic
  host page, Ben's own invitation and the **QR display page** for Jo.
  The host embeds each board in a separate-origin iframe titled `Mosaic`.
  Only the [board port](../mosaic/web/README.md) reaches the frame.
  Keep the handoff URLs in pipes and omit credentials from the authority. The driver starts [one browser runner](../tests/journey-browser/README.md)
  in `join` mode. Ada opens the display page. Jo follows the pixel-decoded
  link in a separate 390 × 844 touch Chromium context at DPR 2. Wait for
  independent issuer recovery and the browser's `joined` confirmation.
* For `scene draw`, wait for `continue` from the driver after this same
  browser has checked all three views, touch, rotation and reconnect.
  A Join-only run sends the browser `stop`. Never redeem Jo's invitation
  twice. Headless replay uses the public client without the browser handoff.
* The driver sends the hosts `stop` even on failure. Exit zero only after
  cleanup. Unconfirmed cleanup fails the run.

| Scene | Required observations in order | Command after * |
| --- | --- | --- |
| install | ada-ready ben-ready mosaic-installed calendar-installed unreachable-refused | |
| join | redemption-committed* grant-recovered claimant-refused calendar-revoked mosaic-live | disconnect-jo |
| draw | views-checked limits-checked stroke-committed* stroke-recovered undo-once | drop-reply-restart |
| edit | budget-refused draft-retained preview-checked stale-refused activation-committed* release-recovered stroke-retained | drop-reply |
| leave | offers-confirmed blank-checked export-checked backup-saved ben-revoked jo-updated copy-offline | |
| recover | home-broken home-repaired backup-restored sessions-closed birth-confirmed ben-excluded | |

## Independent drawing record

Before `event stroke-committed`, send `pending STROKE` with the outstanding
request. For each [readback checkpoint](board.hirsel) in `needs_readback`,
follow its event with `board JSON`. Use the following record shapes.

```text
Stroke    {actor, id, pixels: [{at, from, to}]}
Change    {stroke: Stroke, outcome, version, undo}
Cut       {version, sha256}
Readback  {changes: [Change], authorized: Cut, durable: Cut}
```

Use run-local actor names `ada ben jo lash mcp`, operation numbers starting
at 1, and logical colours 0–12 at indices 0–431. Record new operations in
order including refusals. Each outcome is `applied`, `refused` or `recovered`.
`undo` is 0 or the operation being undone. Ada can undo another actor's
stroke. A guest can undo only their own. Use owner `history_read` pages
and an independent `board_read` to check the inverse. The durable receipt for the
pending request must identify the same stroke after restart. Each cut hashes
the 432 row-major colour bytes with SHA-256. Compute it independently from an
authorized read and a durable read. The driver derives the expected cut from
submitted changes. Supply the actual 16-cell acceptance and 17-cell refusal
for each of Ben, Jo, Lash and MCP in `limits-checked`. Use the shared board
except for blank, offline copy and restored readbacks. Save the backup before
revoking Ben. The offline copy may have its own version.

## Evidence and diagnosis

Stdout is NDJSON with `scene`, `event` and `seed`. Results use `passed`,
`failed`, `unavailable` or `blocked`. Keep the full receipt. Inputs identify
the Keld revision, compiler, driver and locks. Peak RSS is for direct child
processes in bytes, with zero meaning unavailable. A missing identity is
`unknown`. Only known labels, validated operation data, timings, digests and
numeric outcomes cross into evidence. Never include invitations, QR pixels,
profiles, credentials, raw command output or Stores.

Replay uses the final history row to drive a fresh run, then compares the
ordered observations, operation digest and first divergence. If a browser
failure disappears headlessly, replay with the browser. Reduction first
reproduces the failure, truncates the blocked tail, then tries subsets of
the three fault commands in increasing size. Bits 1, 2 and 4 select Join,
Draw and Edit. Keep only the same failed operation, assertion and input
digest. This minimizes injected faults for a fixed seed and input history.
A missing service or cleanup failure cannot be reduced to a product bug.
