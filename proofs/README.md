# Verifying Keld

Start with the [native checks](../README.md#native-checks) and the rows
affected by the change. Run from the repository root with the frozen package
store populated. Keep installed tests separate from tests using local doubles.

| Area | Failure to catch | Executable checks | Model |
| --- | --- | --- | --- |
| Codebase | Two owners approve against one head, an identical save supersedes a proposal, a replay changes the predecessor | [Store restart](../dev/codebase/lib/laws.hirsel), [all six transaction orders](../dev/codebase/lib/race.hirsel), [review UI](../dev/web/test/dom.test.js) | [Lean](lean/Codebase.lean), [TLA+](tla/Codebase.tla) |
| Dev | A late check follows a new proposal or counts a missing member as complete | [Frozen inputs and eviction](../tests/analysis.test.mjs), [editor races](../dev/web/test/dom.test.js), [Chromium](../tests/conversation-ui-browser.mjs) | [Native compiler tests](../dev/analysis/cli/tests.hirsel) require a matching worker |
| Installed sites | A catalog issues a handoff, or an approval survives a changed selection | [Home](../tests/home.browser.mjs), [Canvas](../tests/canvas.browser.mjs), [owner lifecycle](../owner/open_laws.hirsel) | Typed browser client with a synthetic operator and owner page |
| Hub | Publication reply disappears or an upgrade leaves a stale observation | [Receipt readback, saved upgrade and reopen](../os/hub/laws.hirsel) | [Lean](lean/Hub.lean) |
| Accounts | A delayed edit clears usage, a duplicate claim spends twice, or renewal bypasses a disconnect | [Ledger](../accounts/place/tests.hirsel), [generation](../accounts/place/generation_tests.hirsel), [synthetic renewal](../accounts/place/renewal_tests.hirsel), [reconnect](../tests/accounts-ui.test.mjs) | [TLA+ allowance model](tla/Allowance.tla) |
| Agents | An agent credential reaches another agent, or a link silently selects a different proposal | [Manager](../agents/manager/tests.hirsel), [author](../agents/session/author.hirsel), [Conversation and optional Dev](../tests/conversation-ui-browser.mjs) | Compare exact issuer, agent name, revision, generation and proposal in the relevant test |
| Mosaic | A changed paint or undo receives another receipt, or a retry repaints after history eviction | [Store and power cuts](../mosaic/place/laws.hirsel), [browser session](../tests/mosaic.test.mjs) | Two stale artists compared with an independent array model |

## Essentials source check

With the [pinned Hirsel build](../README.md#frozen-inputs), the archive imports
into a fresh store and every root member and Mosaic passes a frozen check.
App previews fail on this build, whose worker refuses sources above 4 MiB.
[Dependency review](../dev/analysis/API.md#installed-checks) has not run
against an installed worker. Both App inspections and the install plan pass.
No service can be packaged yet: recipes refuse the operations that read a
Place's seed, so the plan lists every recipe as unresolved.

The bundler assembles the full Essentials bundle from freshly generated
SDKs, and its [packaged browser test](../tests/essentials.browser.mjs) passes
on desktop and phone.

## Seeded native checks

These commands need a build whose simulation supplies directories, clocks and
random numbers. The pinned build refuses them with `simulation of live test
grants is unsupported`. Until then, run the same selectors without `--sim`
and `--seeds`. The Accounts and Codebase orderings are enumerated inside each
test and still run in full.

```sh
set -e
hirsel check --workspace --frozen
hirsel test --all dev/codebase/lib --frozen --grant Clock --grant Random --grant Tasks --grant Fs --rerun --sim --seeds 16 -j 2
hirsel test --all os/hub --frozen --grant Clock --grant Random --grant Tasks --grant Fs --rerun --sim --seeds 8 -j 2 \
  --filter publication_survives_reopen --filter lost_publication_reply \
  --filter upgrade_intent_binds
hirsel test --all accounts/place --frozen --grant Clock --grant Random --grant Tasks --grant Fs --rerun --sim --seeds 8 -j 2 \
  --filter delayed_allowance_edits --filter allowance_survives_reopen --filter generation_
hirsel test --all agents/manager --frozen --grant Clock --grant Random --grant Net --rerun --sim --seeds 8 -j 2 \
  --filter each_sign_in_reaches --filter only_current_exact_permissions \
  --filter only_pinned_apps
cd mosaic
hirsel test --all place --frozen --grant Clock --grant Random --grant Tasks --grant Fs --rerun --sim --seeds 8 -j 2 \
  --filter strokes_are_guarded --filter two_stale_artists --filter only_the_artist \
  --filter agent_keys_are_separate --filter artist_receipts
```

The Codebase and Accounts races enumerate orderings inside each test.
Codebase and Mosaic cut the simulated disk after durable commits. Accounts
cuts after ledger operations. Distinct seeds can exercise the same application
history. These checks cover selected failure points, including reopen and
lost replies. They do not exhaust physical storage failures.

For a failure, keep the exact selector, seed, source revision and first error.
Replay the printed command against the same inputs. Add the smallest failing
history to the native suite before changing the implementation. Check the
execution totals for cached, skipped, timed out or missing tests.

## Protocol changes

Run the [Lean checks](lean/README.md) and [TLC searches](tla/README.md)
when changing a modeled transition. Keep the corresponding implementation
test and model in sync. Lean checks the transition proofs with warnings as
errors. TLC must exhaust its queue with the stated bounds and invariants.
For a new invariant, exercise a successful history and verify that a broken
transition in a scratch copy yields a counterexample. Both techniques reason
about hand-written models. The native tests exercise the implementation.

## Browser journeys

Use the Hirsel CLI on PATH for lock inspection and a sandbox-capable Chromium
installation. Set `CHROME` to its executable if outside the default location.

```sh
set -e
npm ci
npm test
shots=$(mktemp -d)
node tests/conversation-ui-browser.mjs "$shots/conversation"
hirsel inspect app.hirsel --frozen --json > "$shots/app.json"
node tests/essentials.browser.mjs out/essentials "$shots/app.json"
node tests/accounts-ui-browser.mjs "$shots/accounts"
node tests/home.browser.mjs "$shots/home"
node tests/canvas.browser.mjs "$shots/canvas"
```

The browser tests use synthetic services. Essentials follows the actual
Inbox link into Surface, cancels a landing and opens the saved revision in
Conversation. The optional Dev editor also checks the same proposal and
cancels the dialog. The [draft journey](../tests/dev-draft.mjs)
checks broken source, repairs it, then restores the original editor contents.
The synthetic wire records both compiler requests and verifies zero writes.
The mounted Dev tests
also exercise approval, lost replies, stale checks and competing writers.
The Accounts scenes exercise saved usage, reconnect and uncertain edits.
Home and Canvas keep installed rows inspection-only. These checks cover
display behavior. [Authenticated site opening](../os/API.md#installed-sites)
requires its own installed proof.

## Next operator client

The [owner tests](../owner/README.md#open-site) use the typed
`platform@1/browser` client from Hirsel `0392e81a`. All five Open App
tests passed uncached in the standalone owner package with matching
`1f5768cb` sources and driver. This resolves the older driver's
`LANG-7` failure. Authentication, form delivery, redemption and
installed access remain unverified.

Hirsel `b25bb45e` joins launcher pairing to a durable, single-use Catalog
claim. Use the existing `hirsel host pair` flow (`HOPAIR03`). A lost final
reply can leave the key enrolled. Recover with a fresh invitation for the
same key. Never replay the old invitation. Check operator enrollment,
pinned web access and app consent separately.

Upstream reported seven Catalog laws, 23 launcher checks and operator ingress
with simulated peers. Installed qualification still requires a compatible
kit and clearance. Issuance, wake and withdrawal remain on hold.

From Hirsel `1245d3cd`, `hirsel test <package> --store .rel-store` resolves
the store from the invocation directory. Upstream exercised two tests.
The adjacent `hirsel-worker` and `places_harness` remain separate requirements.

## Dev completion inputs

Hirsel `d271af92f2bee16fad8388662a4af5af1bf76fe8` adds
`compiler.query_workspace(snapshot, Completions(path, offset), max_rows)`.
Use the UTF-8 byte offset in that snapshot. Each `WorkspaceAnswer.completions`
row carries a label, kind, optional detail and documentation, and a half-open
replacement range `[start, end)` in bytes. Pinned sources return no candidates.

Upstream reported eight compiler, six LSP workspace and seven other editor
checks passing, including five successive edits compared with fresh results.
Each completion query still starts a fresh editor check for the owning member.
Reuse remains upstream work. Dev has not adopted this interface yet.

## In-memory dependencies and App preparation

The [Dev source tests](../dev/analysis/API.md#in-memory-dependency-review)
exercise Hirsel's dependency planner (`8bedfbf0`) and unsigned App preparation
(`1ae58605`). The component build at `8bedfbf0` timed out during compiler
checking. The source checks below used Compiler's tested candidate
`1f5768cb90bf6bc401a79fc94793128a99c8264a` with matching driver, worker,
runtime and libraries. Its dependency API and implementation match the
landing. All three native selectors passed uncached.

- `dependency_review` checked authority refusal, a test-only assets frame,
  exact diagnostic coverage, stale and missing locks, a missing frame and
  removal with a leftover test lock.
- `app_preview_after_test_edit` excluded that frame from the production
  archive, checked repeatable bytes and refused modified HTML and SVG.
- `independent_reviews` kept the first review intact through a second edit,
  missing manifest and fresh compiler open.

The earlier isolated Analysis checks left a mismatch between the Keld
locks and the compiler's networking libraries. Use the complete Keld
workspace when checking dependency selection. Import the [vendor archive](../vendor/README.md)
into an empty store before running the frozen tests.

## Fleet networking inputs

Hirsel `a5086f7c` aligned Runner with HTTP/3 1.0.10 and QUIC 1.8.0. The
root lock, test lock and Mosaic lock must use those same roots. Check all
three with the matching compiler
and libraries. The [archive](../vendor/README.md) includes the exact
published frames. Updating those inputs leaves Keld networking paused.

Leave path selection to Fleet. `path_driver.begin_round` reads authenticated
endpoint state. The caller no longer supplies an advertisement. QUIC now
negotiates and carries `AddAddress`, `ReachOut` and `RemoveAddress`.
The iroh driver binds negotiated extensions,
attributes committed packets with `poll_with_origins` and reports accepted
QUIC bytes per contact with `traffic`. Each direction of a witness hop needs
its own `begin_watch` and `end_watch`. Verify application delivery separately.

On QUIC 1.7.0 upstream reported 38 uncached passes in same-host simulation, including a
lost reply on the same connection and three 4,096-byte blocks crossing one
stream from direct to relay and back to a changed direct address.

### Path measurements on QUIC 1.8.0

The newer iroh source `b9c02505135635f0f0687ebbbef75bf37c6ca2ad` selects
QUIC `980eedff3cb8249a4537caaa956d2addb6e3e468`
(`sha256:704ffaff8dd23ccc26aa91646cdf73b2713a45f07a28cc4aa73c6d14350bf4f9`).
Keld does not depend on iroh directly. This pairing is for upstream planning.

After confirming multipath, validating paths and resolving staged batches,
Fleet calls `path_driver.observe_path(mut d, mut ep, id, boot)` once each
for the incumbent and candidate. Immediately after each receive, including
`Tick`, it calls `take_observations(mut d, mut ep, boot, mono)` with the same
clock values. Share one `path_driver.measurement_allowance(packet_limit,
profile_byte_limit)` per allocation across drivers, switches and rebinds.
With fresh outbound data, call
`path_driver.request_measurement(mut d, mut ep, mut allowance, id, boot)`
and inspect `path_driver.measurement_remaining(allowance)`. In 12 upstream
synthetic checks, two contexts shared five probes and 6,000 bytes. Only
the last credit's winner moved. The next probe was refused with 1,199
bytes left. Late or ambiguous observations
cannot justify a move. Probe acknowledgments confer no delivery credit or authority.

Upstream reported 19 QUIC and 46 iroh focused passes. In same-host simulation,
one sustained improvement led to one move, with 4,096 unique stream bytes
delivered before it and another 4,096 afterward. Authenticated Fleet operation,
placement and installed wake remain unqualified.

Keep Keld networking paused. On an authorized integrated run, check that the
original operation has one effect and its own receipt, or remains explicitly
unconfirmed pending reconciliation. Keep installed wake, G7 and interrupted
operations on hold.

## Installed acceptance

The [showcase](../docs/showcase.md) drives Essentials and Mosaic on live Places
and lists what still awaits the installed kit.

Use one matching Hirsel installation with the Places harness, compiler worker
and checked images. Run loopback tests with isolated stores. A missing harness
is a blocked test even if the package compiled.

```sh
set -e
hirsel test --all dev/analysis/cli --frozen --rerun --exact local/analysis_cli@1/main/independent_reviews
hirsel test --all dev/codebase/served --frozen --grant Clock --grant Random --grant Tasks --grant Net --grant Telemetry --rerun
hirsel test --all agents/session --frozen --rerun --exact local/agent_session@1/agent/test_codebase_tool_round
hirsel test --all agents/session --frozen --rerun --exact local/agent_session@1/agent/app_permissions_round
cd mosaic
hirsel test --all place --frozen --grant Clock --grant Random --grant Tasks --grant Fs --rerun
```

On a disposable project with the editable `improve-discovery` change, the
Desktop workspace and an owner compiler connection, run
`node tests/selfhost.mjs "$OWNER_PROFILE" "$OUTPUT" draft`.
The same browser journey expects a real diagnostic, complete coverage of the
three Desktop entries after repair and unchanged base, tip and head.

For the [installed authoring fixture](../agents/API.md#tests), use a disposable
project with the specified sealed fixture seed and read-only links. The
`installed_author_round` selector writes a real proposal. Independently verify
the author, proposal number, original head, tip and changed files before
providing the fixture's `review.json` beside its owner profile.

1. Run `node tests/selfhost.mjs "$OWNER_PROFILE" "$OUTPUT" review` only for
   that approved fixture. This checks compiler coverage and lands the change.
2. Rebuild from the accepted head and reopen the same stores. Run
   `node tests/selfhost.mjs "$READER_PROFILE" "$OUTPUT" reopen` to check both
   edits and read-only access. Use the separate `contested` fixture to test a
   competing save during confirmation.
3. Keep the installation digest and exact project revision with the result.
   Preserve unresolved operations and inspect their receipts before any retry.
   Compiler diagnostics include test sources. Executing those tests requires
   a separate run against that revision.
