# Showcase

The [native journey](../journey/README.md) follows one drawing through two
independently administered homes. Ada and Ben use separate desktop contexts.
Jo scans a displayed QR with a pixel decoder and uses a touch-enabled mobile
Chromium context. This tests browser behavior without a physical phone.

## Run the journey

```sh
npm ci
npm ci --prefix tests/journey-browser
export HIRSEL="$HOME/.cache/hirsel/self-host/hirsel"
mkdir -p out
(cd journey && "$HIRSEL" build . --locked --grant Exec=host \
  --approve sha256:89f0580ce917c7d4bcf5016d76f71db490e10866ca4f0afd48a0c797dbbca957 -o "$OLDPWD/out/keld-journey")
# Set KELD_HOSTS to the executable from the adapter setup in journey/README.md.
node tests/acceptance.mjs run 42 > out/receipt.ndjson
```

Use `scene draw 42` to run through Draw on new installations. Feed the receipt
to `replay` or `reduce` on stdin. The native entry returns nonzero for failed,
unavailable and blocked scenes. Until a host supplies live endpoints, an
independent invitation check provides narrower evidence. Its result cannot
pass Join. The [driver contract](../journey/README.md) covers the host
lifetime, browser handoff, fault commands and evidence.

## Run all acceptance lanes

```sh
node tests/acceptance.mjs
```

The [acceptance command](../tests/acceptance.mjs) runs the journey and the
existing checks below, two at a time, and removes its scratch directory.
Each stage reports, and a step that cannot run is a failure. Only exit 0 means
all lanes passed. Set `HIRSEL` and `CHROME` to choose the binaries.

For Essentials and Mosaic it also stops the Place, starts it again on the same
store, kills it straight after an acknowledged write, and starts it once more.
Each start must show every acknowledged change and refuse the same credentials.

The stages follow one by one for working on a single step.

## Earlier standalone checks

These results were recorded with Hirsel `6ec2ccd99294609226a1bcb3f386478b93c29860`.
The older tests use their own staged trust and cannot prove the two-host journey.

| Lane | Works | Stops at |
| --- | --- | --- |
| `frozen` | Archive import, members, created Places and their rooms, requested authority | The grant ceiling of `apps` is unresolved, because it is a package without code. App is to state it directly. |
| `customization` | Both releases, the customized copy and its checks | `hirsel update --try` cannot evaluate the preview cases. With no cases the lane passes. |
| `essentials` | Staging, lock and generated client | `hirsel dev` has no Place host in this kit. The drive and restart steps have not met a real Place. |
| `mosaic` | Staging, lock and generated client | The same |
| `conversation` | Nothing | The archived Lash pins an older `bitpack`. The step from Conversation to Inbox also has no driver yet, so proposals in `essentials` come from an owner's client. |

## Before you start

Run `npm ci` once. Set `CHROME` if a sandbox-capable Chromium is outside the
default location. Set `STAGE` to a new private directory outside the checkout
and `KELD` to the checkout. Hirsel accepts only paths below its working
directory, so the commands change directory where needed.

```sh
KELD=$PWD
STAGE=$(mktemp -d)
```

## 1. Inspect the frozen Apps

From the checkout, import the archive into a store that does not exist yet.
The composed App also needs the [assembled assets](../bundle/README.md) under
`out/essentials`.

```sh
hirsel vendor import . --archive vendor/keld.hpkg-set --package-store .hirsel/showcase-store
hirsel inspect headless.hirsel --frozen --package-store .hirsel/showcase-store --json
hirsel inspect app.hirsel --frozen --package-store .hirsel/showcase-store --json
```

Headless selects only `hub`. The composed App selects `conversation`, `hub`,
`inbox` and `surface`. Read `requested_grants` for each member. Inspection
starts nothing and approves nothing.

## 2. Land a contested change

```sh
node tests/essentials.live.mjs stage "$STAGE/essentials"
cd "$STAGE/essentials"
hirsel lock ws --offline
hirsel sdk ts ws/place --frozen --browser-only --output web/sdk/codebase
hirsel dev ws/place --port 4701 --no-reload
```

Leave the Place running with its fresh store. In another shell at the checkout,
with the same `STAGE`:

```sh
node tests/essentials.live.mjs drive "$STAGE/essentials" ws://127.0.0.1:4701/hirsel "$STAGE/shots"
```

Pages come from the staged sources. Add `--bundle out/essentials` to serve the
assembled bundle instead. A bundle generated for a different Codebase Place is
refused.

The [drive step](../tests/essentials.live.mjs) checks that:

1. A saved proposal reaches an open Inbox. The page stores nothing in the
   browser, and its Review link carries a selection without a credential.
2. Surface shows a reader the exact changed files and no way to land them.
3. An owner opens the confirmation for proposal #1 while another owner session
   saves a replacement and proposes #2. The test delays Codebase's messages to
   that page, so the click sends a stale request. Codebase refuses it, `main`
   stays put and Surface requires a new review.
4. Credentials with the wrong audience, subject or key open nothing.
5. After a fresh review #2 lands. Every file on `main` matches `sample-v3` by
   SHA-256.

## 3. Paint on two devices

```sh
cd "$KELD"
node tests/mosaic.live.mjs stage "$STAGE/mosaic"
cd "$STAGE/mosaic"
mkdir web/sdk
hirsel sdk ts ws/place --frozen --browser-only --output web/sdk/mosaic
hirsel dev ws/place --port 4702 --no-reload
```

In another shell at the checkout:

```sh
node tests/mosaic.live.mjs drive "$STAGE/mosaic" ws://127.0.0.1:4702/hirsel "$STAGE/shots"
```

The [drive step](../tests/mosaic.live.mjs) checks live strokes between a desktop
and a phone, a guarded clash, undo from the other device, rewind and refusal of
the wrong subject.

## 4. Keep a customization through an update

[Release 1.0.0](../tests/customize/release-v1), [release 1.1.0](../tests/customize/release-v2)
and your [private checks](../tests/customize/checks) are separate packages
outside the Keld workspace. Hirsel refuses to run an unlisted package inside a
workspace, so copy them out first.

```sh
cp -R "$KELD/tests/customize" "$STAGE/customize"
cd "$STAGE/customize"
hirsel lock release-v1 --offline
hirsel test --all release-v1 --offline -j 2
hirsel lock release-v2 --offline
hirsel test --all release-v2 --offline -j 2
rm release-v1/hirsel.lock release-v2/hirsel.lock
```

The checks call the supplier through `subject`, which only `--customize` binds.

```sh
hirsel update --customize release-v1 --checks checks -o mine
cd mine
# Edit source/card.hirsel, for example the text of UNNAMED.
hirsel test --all consumer --offline
hirsel update --incoming ../release-v2 --plan
hirsel update --incoming ../release-v2 --try -o ../review --json
hirsel update --review ../review
hirsel update --incoming ../release-v2 --draft ../review/source --accept DIGEST -o ../next
```

Use the digest printed by the review. The checks require a greeting to name its
reader and to leave no dangling comma without one. [cases.json](../tests/customize/checks/cases.json)
previews three greetings, including one with extra spaces that 1.1.0 changes.

## Boundaries

- Accounts stays offline. It has no provider network or secret grant.
- The repository holds no keys, connection profiles or usable trust sets. Each
  stage pins a new key in its own private copy.
- Inbox, Surface and Mosaic use separate origins and separate connections.
- Nothing receives ambient grants. Links never carry authority.
- Samples use generic public names only.
- No stage publishes a package, cuts a release, deploys or activates a service.

Stop both Places and delete `STAGE` when finished. It contains signing keys.
Remove `.hirsel/showcase-store` as well.
