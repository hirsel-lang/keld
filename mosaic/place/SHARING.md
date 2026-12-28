# Mosaic receiver

The Hub creates [Mosaic](hirsel.hdata) under its `apps` configuration.
Start it without application arguments or keys. The public site serves
the read-only `web` tree. It has no Place Wire. The host supplies the
authenticated caller, projection, selected offer, installation, birth,
activation, serving generation and time on every call. The receiver
checks the bound grant and treats a non-guest caller as the owner.

Select the exact checked offer on member `mosaic`, interface `drawing`.
Each query returns one complete answer with no table slots. Each write
is a recovered transaction. All results below are wrapped in
`Result[T, MosaicError]`. Fingerprints include the result wrapper and,
for queries, the Runner query schema.

| Callable | Kind | Argument | Result T | Receiver policy |
| --- | --- | --- | --- | --- |
| `invite_owner` | Write | `Manage` | `Bytes` | Owner only. Issue, confirm or withdraw. |
| `invite_guest` | Write | `Join` | `Bytes` | Guest only. Redeem or recover. |
| `board_read` | Query | `()` | `Board` | Current version and 432 logical colour bytes. |
| `history_read` | Query | `u64` | `List[Stroke]` | Owner only. Read older strokes for history and replay. |
| `sketch_small` | Write | `Paint` | `Outcome` | Up to 16 cells. |
| `paint_full` | Write | `Paint` | `Outcome` | Up to 432 cells. |
| `undo_own` | Write | `Undo` | `Outcome` | Owner can undo any retained stroke. A guest can undo their own within the approved paint limit. |
| `export_drawing` | Write | `()` | `Drawing` | Only the 432 logical colour bytes. |
| `import_drawing` | Write | `Drawing` | `()` | Owner only. Initialize once at version zero. |

Use the [board port](../web/README.md) for both browser roles. Agents use
[checked tools](../../docs/app-tools.md) with their own host selections.

For history, pass the board version as an exclusive upper bound on
zero-based stroke IDs. Rows arrive newest first. The next bound is the
last row's version minus one. Stop at zero or an empty page. Each page
contains at most 12 strokes and 864 changed cells in total to fit the
8 KiB reply. The Store keeps the latest 96 strokes. Start again from a
new board read if it advances during replay.

Keep invitation bytes out of logs. They are the standard Hirsel codec
encodings of [issuer](../../os/invitations/README.md) types
`invitations.Invitation` and `invitations.Receipt`.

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

## Check the created App

From the repository root follow [Frozen inputs](../../README.md#frozen-inputs)
to populate `STORE`. Use the same compiler and store for the package and
the host's immutable recipe.

```sh
hirsel check mosaic/place --frozen --package-store "$STORE"
hirsel test --all mosaic/place --frozen --package-store "$STORE" --grant Clock --grant Random --grant Tasks
hirsel pack mosaic/place --frozen --package-store "$STORE" -o .hirsel/mosaic.hpkg --json
hirsel build mosaic/place --emit recipe --frozen --package-store "$STORE" --code-store .hirsel/code
```

The offline package archive identifies the source closure in `result.head.root`.
The recipe identifies executable code. Stage the [web bundle](../../bundle/README.md#mosaic)
as `web` and publish the Mosaic workspace with package `place` through the
[Hub](../../os/API.md#publication-recovery). Use the manifest grants in order,
`Dir(".")`, `ReadOnlyDir("web")`, `Clock`, `Random` and `Tasks`.
Obtain the live selections from the installed member. Packing alone gives no
caller access.
