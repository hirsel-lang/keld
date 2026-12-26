# Edit an installed Mosaic

These are children of the disposable host adapter. Each consumes UTF-8 lines
on stdin. Keep them inside the synthetic installation. Never record the
input, service credentials or browser profile. Missing input exits 2 with
`unavailable`. A failed assertion exits 1 with `failed`. Only forward a
checkpoint with the corresponding independent readback.

## Installed browser flow

Run `node tests/essentials.live.mjs` from the Keld root with the project's
Playwright dependency and sandboxed Chromium (`CHROME` or the shared
browser). Use the Hirsel UI build with `essentials-ui/playwright.mjs` and
the standalone Codebase binding with `Codebase.proposal(id)`. Supply one
line with these fields, substituting the actual roots.

```json
{"fixture":"local/keld-edit","seed":42,"accounts":"http://accounts.localhost/","conversation":"http://conversation.localhost/","inbox":"http://inbox.localhost/","surface":"http://surface.localhost/","reader":"http://reader.localhost/"}
```

Give each root its installed assets, generated SDK, bindings and authorized
same-origin `session.json`. Every connection uses the issuer and exact
browser origin for that installation. Start with an empty Inbox. The same
synthetic project must serve the complete Mosaic workspace under `mosaic/`
on `main`, including its lock, test sources and `place/invitations.hpkg`.
Supply the compiler and standalone Codebase to the agent session. Deposit
the canonical invitations package content in Analysis under its locked root.
The driver checks all three coverage rows against the saved lock. The
change and agent names for the seed must be unused.

| Root | Required profile |
| --- | --- |
| accounts | Accounts owner with providerReady enabled for the fixture only |
| conversation | Agent personal and the same Accounts viewer, project and surfaceView |
| inbox | Codebase reader:dev, project and surfaceView |
| surface | Surface with Codebase owner and the same project |
| reader | Separate Surface with Codebase reader:dev and the same project |

Start disconnected at generation zero, or after Draw has consumed four of
four local requests. The browser confirms one allowed request and sends
`read_head`. The real tool returns once, the next generation is refused
and the account has no remaining allowance. Refill for ten two-request
turns. For each submit, compare the exact prompt, tool name, arguments,
matching result and run with the contiguous Lash transcript and the saved
allowance. Independent Wire reads use new connections. Browser actions use
the actual controls. To contest a confirmation the driver holds incoming
WebSocket frames for the first owner view while the agent supersedes the
proposal. It delivers the original frames in order after the owner submits.

* Expect `event budget-refused` and `event draft-retained`. The broken
  revision has compiler diagnostics and stays readable after landing.
* At each `frozen JSON` the child stops at the reviewed proposal. JSON gives
  the proposal id, edition, root, exact tip and analysis compiler, target
  and snapshot. Use these to run the installed frozen tests and isolated
  preview. Only the host can report `preview-checked` on actual evidence.
  Reply `continue ID EDITION ROOT` for that exact revision or send
  `unavailable` if it cannot be exercised. The child rechecks the proposal
  and target before continuing. The second proposal replaces the first and
  needs its own checks and release identity.
* Expect `source-accepted JSON` and exit 0 only after stale confirmation
  was refused and a fresh review landed the second proposal. JSON includes
  its frozen selection and the independently read target head. Reconcile
  this identity with the tested artifact before any upgrade.

For a separate source-only check use `node tests/essentials.live.mjs source`
with the same initial input. It runs the diagnostics and UI flow without
the two preview pauses. Neither command can attest to an isolated preview,
execute the frozen test suite or report an activated release.

## Local Accounts fixture

Build once when preparing the synthetic installation. Use an empty scratch
directory and the same archive revision as the host. The fixture manifest
selects a test entry alongside the original Accounts sources. It neither
edits the sources nor creates issuer material. Do not prepare or rebuild
a package during the browser flow.

```sh
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
export HIRSEL_CACHE_DIR="$HOME/.cache/hirsel"
git archive "$KELD_REVISION" | tar -xf - -C "$SCRATCH" --exclude=accounts/place/hirsel.hdata
cd "$SCRATCH"
cp -n tests/journey-edit/*.hirsel accounts/place/
cp -n tests/journey-edit/accounts.hdata accounts/place/hirsel.hdata
"$HIRSEL" vendor import . --archive vendor/keld.hpkg-set --package-store .hirsel/store
"$HIRSEL" build accounts/place --offline --package-store .hirsel/store -o ./local-accounts
```

Install `local/accounts@1/main/local_accounts` and generate the Accounts
browser SDK from that same entry, including `main/fixture_status`. Its
birth seed is typed JSON with `operator` and `sessions` as public Ed25519
JWKS **strings** for keld and keld-agents respectively, and `origins` as
a two-element array of Accounts and Conversation origins without trailing
slashes. The fixture uses the real Accounts verifier, reviews, durable
ledger, reservations and generation entry. It has no network or provider
secret grant. Only `local/keld-edit` is prepared. A Lash user message
`Call TOOL once with JSON` selects one currently offered tool, then a
terminal answer follows its result. Draw can use the same instance.

The following focused checks exercise the provider across ledger reopen
and the browser evidence validators. Neither requires an installed host.

```sh
"$HIRSEL" test accounts/place --all --offline --package-store .hirsel/store \
  --exact local/accounts@1/main/local_model_obeys_the_saved_allowance \
  --grant Fs --grant Tasks --test-timeout 300
node --test tests/showcase-stage.test.mjs
```

## Owner activation

Build the owner child from the Keld root. Use the same rolling client on
PATH. The Exec grant runs the stock operator CLI.

```sh
mkdir -p out
(cd tests/journey-edit/upgrade && "$HIRSEL" build . --grant Exec=host -o "$OLDPWD/out/edit-upgrade")
export PATH="$(dirname "$HIRSEL"):$PATH"
```

Run `out/edit-upgrade` only for a disposable board after the host has
verified the release, authority, schema and held-work decision. Supply one
JSON line.

| Field | Value |
| --- | --- |
| synthetic | Boolean true |
| hub | Local Hub Wire URL with path /hirsel |
| admin | Short-lived synthetic Hub admin credential as hex |
| key | Installed Mosaic key as hex |
| birth | Current PlaceKey text |
| generation, activation | Exact unsigned integers from the owner inspection |
| current, rival, tested | Three distinct published 32-byte template hashes as hex |

The host supplies compatible templates and approves cancelling held work.
The child saves both plans, moves to the rival and confirms the old plan
is refused. It checks the current birth, generation, template and activation
before saving a fresh plan. On `event stale-refused`, submit a distinct
collaborator stroke and send `stroke-acknowledged` only after independently
confirming it on the board.

On `event activation-committed`, a separate owner inspection has seen the
new template. Send `drop-reply` to discard the buffered CLI reply before
interpreting it, or `continue` to validate it. This fault is at the owner
client boundary. Expect `ack COMMAND`, then `event release-recovered` and
exit 0 after rereading the saved plan, repeating it unchanged and comparing
the receipt with another serving inspection. The host still has to read
the board, reconcile the stroke and supply the journey's board evidence.

The headless preset alone cannot supply these installed services. Missing
service slots, authentication, frozen test and preview publication or
board readback keep the corresponding journey step unavailable.
