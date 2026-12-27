# Mosaic receiver

Supply installation-local public keys with `--artist-jwks`, optional
`--session-jwks`, and `--mosaic-installation` when agent credentials are
enabled. Supply one `--mosaic-origin` per allowed browser origin. The
checked-in defaults admit no credentials. Keep private keys outside Mosaic.
The installation name is a reviewed startup argument. It scopes signed agent
subjects and must stay stable for one installation. The existing artist Wire
operations and signed agent entry retain their original arguments.

Select the exact checked offer on member `mosaic`, interface `drawing`.
Only the owner can hold `invite_owner`. The host supplies the authenticated
caller, projection, selected offer, installation, birth, activation, serving
generation and time. A normal artist Wire call supplies no such grant.

| Callable | Argument | Result |
| --- | --- | --- |
| `invite_owner` | `Manage` | Encoded invitation, receipt or empty bytes |
| `invite_guest` | `Join` | Encoded invitation receipt |
| `board_read` | `()` | One Query answer containing `Result[Board, MosaicError]`, with no history or table slots |
| `sketch_small` | `Paint` | `Outcome`, at most 16 cells |
| `paint_full` | `Paint` | `Outcome`, at most 432 cells |
| `undo_own` | `Undo` | `Outcome`, restricted to the caller's own strokes |
| `export_drawing` | `()` | `Drawing` containing only 432 logical colour bytes |
| `import_drawing` | `Drawing` | `()` once on an uninitialized board, starting at version zero |

All operations except `board_read` are recovered transactions returning
`Result[T, MosaicError]`. Keep invitation bytes out of logs. They are the
standard Hirsel codec encodings of the [issuer package](../../os/invitations/README.md)
types `invitations.Invitation` and `invitations.Receipt`.

1. The owner calls `Issue(offer, recipient, expires_at_ms)`. For a known
   recipient pass the original authenticated authority and subject as a pair.
   For an open invitation pass `None`. Use a new host operation per issue.
2. Select `invite_guest` for the verified recipient. Call `Redeem` with the
   invitation bytes. After a lost reply use `Recover` with those same bytes.
   When pairing is pending the owner reviews the claimant, then passes that
   exact receipt to `Confirm`. Recover again to see the durable result.
3. For each action supply a host grant selecting that action and the same
   authenticated recipient. Use `platform.browser.issue_guest` and
   `dispatch_guest` for recovered writes. Retry with the identical guest
   handle, operation and arguments. Query with `query_guest` on a separate
   `board_read` approval. Guest reads require an accepted board or paint
   invitation. Undo requires a paint invitation. Export requires its own
   invitation. The receiver rechecks the indexed receipt against the issuer
   table inside each transaction and query evaluation.
4. Stop dispatch on withdrawal. Send `Withdraw` with the original invitation,
   await durable success and end the corresponding host approvals. A pending
   or uncertain result is not confirmation.

A paint request has 16 bytes of request identity, a device name up to 32 bytes
and a list of pixels with `at`, `from` and `to`. A 17-cell small stroke returns
`Error(Invalid("small stroke limit is 16 cells"))`.

## Check the App archive

The [App](../app.hirsel) hosts the Mosaic Place and exposes `drawing` through
Runner. In a disposable Keld archive, run these commands from the repository
root. The locked fetch adds the local `place/invitations.hpkg` pinned by the
Mosaic workspace to the imported package store.

```sh
hirsel vendor import . --archive vendor/keld.hpkg-set --package-store .hirsel/keld-store
hirsel fetch mosaic/place --locked --package-store .hirsel/keld-store
hirsel pack mosaic/app.hirsel -o mosaic.hpkg --frozen --json --package-store .hirsel/keld-store
hirsel inspect mosaic.hpkg --json
```

Compare the two `result.root` values. In the inspected archive,
`result.plan.connect.exports` should have one Runner endpoint for
`mosaic/drawing`. The [host adapter](../../tests/journey-hosts/README.md)
checks the eight entries in `result.permissions.mosaic` against the table
above. Packaging alone neither deploys the Place nor approves a caller.

## Exercise the receiver

From the Mosaic workspace run the focused consumer with

```sh
hirsel fetch place
hirsel test --all place --exact local/mosaic@1/mosaic/invitations_through_first_use --grant Tasks --test-timeout 300
```
