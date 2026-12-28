# Hub

Use the running Hub's own Place Wire address. Choose the address yourself.
Use `wss://` remotely and reserve `ws://` for trusted loopback listeners. Keep
credentials, queries and fragments out of the URL. Never take a Hub address or
operation from a browser request.

## Install owner trust

For each installation, generate an independent owner key and use the
[owner program](../owner/README.md) with `jwks hub` to obtain its Ed25519
public JWKS. Keep the signing key with the owner. Pass `--admin-jwks` and
the entire JSON document as two separate Hub launch arguments. For example,
with the public document in `HUB_PUBLIC_JWKS`, append
`-- --admin-jwks "$HUB_PUBLIC_JWKS"` to a single-Place `hirsel dev` invocation.
Use only a trusted installer to set these arguments. They may be visible to
other processes. Never put a signing key or credential in them.

Both Hub entries read the same argument on every serving start.
A missing or repeated flag, missing value, malformed JWKS or empty key set
refuses serving with exit status 2. To change the pin, update the host
arguments and restart the Hub. The same build can serve separate installations.
Neither a browser nor a guest invitation can set the verifier.

Only issuer `keld` (issuer number 2), audience `hub`, subject `admin` binds.
Expiry is required, at most an hour ahead, with zero clock skew allowance.
The [owner program](../owner) issues a 15-minute credential with `hex hub admin`.

## Install Keld

The [App definition](../app.hirsel) packs the Hub and its reviewed apps into
one archive. Stage the [Mosaic web bundle](../bundle/README.md#mosaic) under
`input/mosaic/web` first. The host builds the Hub from the archive.

```sh
hirsel pack app.hirsel --frozen --package-store "$STORE" --output keld.hpkg --json
hirsel deploy keld.hpkg --as keld --root "$ROOT" --node 1 --package-store "$STORE" \
  --set deploy.listen=127.0.0.1:18481 --set deploy.origin.hub=hub.example.com \
  --set deploy.origin.home=home.example.com --set 'deploy.suffix.apps=*.apps.example.com' \
  --set "deploy.arguments=[\"--admin-jwks\",$JWKS_JSON]" --yes --json
```

`ROOT` is `result.root` from packing and `JWKS_JSON` is the owner's JWKS as one
JSON string. Keep `result.revision` from the deployment. Update Keld by
deploying another archive under the same name.

## Install an app

The host grants people access only to an app published from the exact bytes
reviewed inside the installed Keld revision. Read those bytes from the archive
and give them to the [installer](installer/main.hirsel) with that revision.

```sh
hirsel inspect keld.hpkg --member mosaic --offline --json > review.json
hirsel build os/installer --frozen --package-store "$STORE" --output keld-install
./keld-install ws://127.0.0.1:18481/hirsel mosaic --review review.json \
  --revision "$REVISION" --origin https://home.example.com < token
```

It reads the owner credential from standard input, sends the web files,
publishes, installs or upgrades and opens the site. It prints one JSON receipt
and is safe to repeat. An upgrade that finds held work needs
`--held cancel` or `--held release`.

## Call the Hub

In a private Bash session, set `HUB_JWT_HEX` to the hex of the compact JWT and
export it only to trusted Hirsel processes. Keep tracing off. The examples use
a Bash array to reuse the same address and credential variable name.

```bash
HUB_URL=ws://127.0.0.1:31249/hirsel
hirsel call --url "$HUB_URL" --list
hirsel call --url "$HUB_URL" -- main/upgrade --help

export HUB_JWT_HEX
hub=(hirsel call --url "$HUB_URL" --credential-env HUB_JWT_HEX --)
"${hub[@]}" main/catalog
"${hub[@]}" main/list_apps --after '{"tag":"None"}' --limit 64
KEY=617070
"${hub[@]}" main/describe --key "$KEY"
```

`617070` is the UTF-8 key `app` in hex. Bytes are hex, integers are decimal,
and records and variants are JSON. Pass opaque records back unchanged.
For another inventory page use `{"tag":"Some","value":"…"}` with the last
row's hex `key`. Rows are in key order.

### Naming a change

Every Places change carries an `intent`, `{"generation":N,"operation":"…"}`. Copy
`generation` from `list_apps`, `describe` or `service` and choose 16 fresh
random bytes (32 hex digits) for `operation`. Save the whole request before
sending it. Repeating it unchanged is safe after a lost reply or a restart and
answers with the original result. The same operation with other arguments
returns `Conflict`. A restored Hub has a new generation, so older intents are
refused and need a fresh review. A new intent may create a new Place under a
key that was removed. A late retry of the removed one returns `Gone`.

Check **both** result tags. A successful call looks like
`{"tag":"Returned","value":{"tag":"Ok","value":…}}`. The CLI can exit zero
with an inner `Error`. A lost reply, `LocallyUnknown`, `Abandoned` or any
`InDoubt` (including a nested one) leaves the effect unconfirmed. Follow the
operation's recovery procedure before sending another write.

For MCP, expose only the required tools. This starts a catalog-only stdio session.

```bash
hirsel mcp --url "$HUB_URL" --credential-env HUB_JWT_HEX --allow main/catalog
```

Use tool `main.catalog` with `{}`. Other tools use the same fields as the CLI
flags, without leading dashes. Inspect `structuredContent` for both tags even
when `isError` is false. Each additional tool needs its own `--allow main/NAME`.
The allow list limits tool exposure. The Hub enforces administrator access.

## Saved references and restore

Call `main/references` with `after` (exclusive hex key or `None`) and `limit`
(1–16). Keep the returned `hub` Store identity and each row's owner-chosen
`key`, `revision`, `observation` and `state`. Page in key order. Only the
administrator can read or edit this book. It is independent of Home.

`main/save_reference` takes `hub`, `key` (1–256 bytes), `revision` (zero to
create) and a tagged `decision`. Use the latest returned revision. A stale
edit returns `Stale`. After a lost reply read the row before deciding again.

- `Confirm(observation)` records an explicit owner selection. Supply the
  issuer identity and its installation name as separate byte fields
  `issuer` and `installation`, plus the issuer's serving `generation`,
  `birth` (PlaceKey), `activation` and last observed `route` (string).
  Limit the encoded observation to 2048 bytes. Changing issuer or
  installation requires a different key. An older activation of the same
  birth and generation is stale.
- `Repair(observation)` accepts a new route only after the owner client
  verifies the same issuer, installation, generation, birth and activation.
  A different birth, restored issuer or changed activation needs fresh
  selection with `Confirm`.
- `Close` keeps the bookmark and withdraws the local confirmation.
  Restoring a Hub backup also shows every old row as `Closed`. An edit
  naming the former Hub cannot confirm it. Read the new Hub identity and
  reconcile current permissions before confirming again.

`Confirmed` records the owner's observation only. Neither state grants
access. The Hub stores no session or permission in this book. Verify the
issuer through a trusted owner connection, exclude credentials from routes,
and recheck exact offers and current authority at the host. Pair again if
continuity evidence is lost. No invitation or remote verification protocol
is provided here.

## Home inventory

`main/catalog` lists applications and pinned services in one manager turn.
The Hub lists in key order and inspects each listed birth as itself. One that
was replaced or removed meanwhile makes the read `Stale`. A failure returns no
partial catalog. The result omits the generation, service keys, grants and
credentials.

- `apps` contains the hex `key`, issued `reach` and decimal string `activation`.
  Preserve the string even above JavaScript's safe integer range.
- `services` contains the pinned `name` and an optional `reach`. Stock Wire JSON
  uses `{"tag":"None"}` for an unprovisioned service and
  `{"tag":"Some","value":…}` for its issued reach. Home reads the tagged value directly.

Keep this read private. Supply only the successful catalog value to a display.
A reach identifies an endpoint. It grants no browser handoff or authenticated
view. A remote Home cannot open a loopback endpoint. Review a new observation
before changing an instance.

### Installed sites

Home and Canvas display inventory. A session label in the catalog cannot
authenticate an owner action. Site access is unavailable here, even when
the Hub reports a current activation. This says nothing about whether the
site is private. The [terminal owner tool](../owner/README.md) has no network
grant and cannot retain a browser session. Keep the Front handoff endpoint
out of linked views and keep all handoff data out of the catalog.

Integration requires a trusted HTTPS owner page backed by a pinned operator
client and the stock Hirsel binding. The acceptance sequence is as follows.

1. Authenticate the owner and protect the **Open site** action against
   cross-site requests. Bind the authority, tenant, installation, member,
   current selection and initiating origin. Open a dedicated bounded grant
   and confirm explicit consent by readback.
2. Require `AppSiteAsk` to return `Bound`. Verify the page's actual HTTPS
   origin against both the trusted serving configuration and the returned
   origins. Distinguish `Private` from `Unavailable`.
3. Use that grant, selection, publication and origin for `AppHandoffAsk`.
   Only the initiating page may receive the private, no-store response.
   Submit one top-level form to the returned HTTPS target with only the
   hidden code, preserving Origin. Front sets the cookie. Never log, persist
   or automatically replay the answer.
4. Keep the grant alive after the response. End it with `AppEndAsk` on
   explicit close, logout, abandoned issuance or session teardown. Report
   uncertain termination honestly. Client loss leaves bounded expiry in
   force. Opening again requires a fresh selection, consent and lookup.

Installed acceptance requires a protected read after the issuing request
ends, with separate checks for wrong origin, replay, logout, expiry, revoked
consent, activation change, rebirth and an unaffected sibling.

## Publication recovery

Use `main/publish` for the owner's `apps` configuration. Signed release
attachments require separate review. Stage any web files first. Every
dependency must come with the installed Keld release or be a source member of
the published tree. Keep the exact ordered tree and a **fresh intent** in private state
before sending. Save the Hub address with them. Set `INTENT` to that intent
and `TREE` to the reviewed JSON record with these fields.

| Field | Value |
| --- | --- |
| package | Member directory relative to the workspace, or `.` |
| grants | Ordered array of requested grant strings |
| files | Sorted array of `{"path":"…","content":"…"}` records with plain relative paths and hex contents, including the workspace manifest, lock, member manifests and sources |
| assets | `{"tag":"None"}` or `{"tag":"Some","value":…}` around the finished AssetSet |

```bash
"${hub[@]}" main/publish --intent "$INTENT" --tree "$TREE"
"${hub[@]}" main/publication --intent "$INTENT"
```

A successful submission returns `Ok` with no value. The recovered transaction
schedules admission after commit. For a large tree use stock MCP with
`--allow main/publish --allow main/publication` to avoid shell argument limits.
The arguments to `main.publish` are `intent` and the nested `tree` object.

Alternatively, send those two fields as one JSON object on one line in a
private file. Choose a fresh Wire stream ID (32 hex digits) and retain it
separately from the intent. Use this file invocation **instead of** the
inline submission. Read the result with the same `main/publication` call.

```bash
hirsel call --url "$HUB_URL" --credential-env HUB_JWT_HEX \
  --stream "$STREAM" --each "$BUILD_JSONL" -- main/publish
```

After a lost reply or restart, read `main/publication` with the original
intent on the same Hub. Repeat that read while the answer is
`Ok(None)`. `Ok(Some(...))` contains the admitted `template`, `describe` bytes
and checked `pins`. `PublicationFailed` retains the Places reason.

An uncertain answer never needs a new intent. Repeat the identical
`main/publish` when `main/publication` returns `InDoubt`, `Stopped`, or
`PublicationFailed` with `InDoubt`, `Unavailable`, `Busy` or `Full`. The host
resumes the build it holds or returns the answer it already recorded.
`Stopped` names the time or memory limit the Hub's own attempt reached. Every
other refusal is final for that intent.

An exact repeat of a committed request succeeds again. A changed tree under
that intent returns `Conflict`. Another intent during a pending build returns
`Busy`. Later builds leave earlier receipts readable while Runner retains
their outcomes.

### Stage assets

Stage only reviewed files. Exclude secrets, links, tool state and unrelated
files.

| Operation | Arguments | Success |
| --- | --- | --- |
| begin_assets | sorted unique roots such as `["web"]`, files sorted by path with path, digest (32-byte SHA-256) and len | Upload |
| need | upload, cursor starting at 0 | digests and next (Option) |
| put | upload, digest, offset, chunk | unit |
| finish_assets | upload | AssetSet |

For each upload, send only requested digests in order. Reject unknown or
repeated digests. Start each blob at offset zero. Send full 65,536-byte chunks
and a short final chunk when needed. A full chunk takes 131,072 hex characters,
which can exceed a single OS argument. For example, use the standard MCP tools
for the whole asset transfer.

```bash
hirsel mcp --url "$HUB_URL" --credential-env HUB_JWT_HEX \
  --allow main/begin_assets --allow main/need --allow main/put --allow main/finish_assets
```

Follow `next` only if it advances by the number of digests on that page.
Finish on `None`. Staging alone grants no installation authority. These calls
accept prepared records and bytes. They do not walk a local workspace.

## Install, upgrade and remove

Use the same Hub URL and key throughout. Set `CURRENT` and `TARGET` to whole
template records from publication, each of the form `{"hash":"…"}` with a
32-byte hex hash. Keep the saved records private.

### Install

Read `describe` first. Require `current` to be `None` and build `INTENT` from
the returned generation. This example uses an empty seed.

```bash
"${hub[@]}" main/describe --key "$KEY"
"${hub[@]}" main/install --key "$KEY" --template "$CURRENT" --seed '' --intent "$INTENT"
"${hub[@]}" main/describe --key "$KEY"
```

Record the `Created` or `Exists` reach. Confirm that `current` has the same
`place` and the requested `template`. After a lost reply repeat the same
request. Installing under a key already in use answers `Exists` if the seed
matches and `Conflict` otherwise, so check `template` before relying on it.

### Review and apply an upgrade

Choose the fate of held work explicitly. This example cancels all of it.
The other default is `Release`. Overrides use sorted unique nonempty entry
paths in hex and a `Cancel` or `Release` fate.

```bash
FATES='{"all":{"tag":"Some","value":{"tag":"Cancel"}},"entries":[]}'
"${hub[@]}" main/plan_upgrade --key "$KEY" --current "$CURRENT" \
  --template "$TARGET" --fates "$FATES"
```

Planning reads the current birth and activation. It returns `Stale` if the
specified predecessor is no longer active. Keep the intent and save the entire
successful result before applying it. Pass it as `request` to `main/save_upgrade`
with `hub` from `main/references`. This records the plan without activating it.
The request is the exact argument object for MCP `main.upgrade`.
For the CLI copy its `expected` PlaceKey record into `BIRTH`, decimal
`activation` into `ACTIVATION` and `intent` into `INTENT`. Preserve all 64
activation bits. Use the saved key, template and fates unchanged.

```bash
"${hub[@]}" main/upgrade --key "$KEY" --expected "$BIRTH" \
  --activation "$ACTIVATION" --template "$TARGET" --fates "$FATES" --intent "$INTENT"
"${hub[@]}" main/describe --key "$KEY"
```

The planned intent is derived from the key, birth, activation, target and
fates and generation. After uncertainty, recover the original request with
`main/saved_upgrade --intent "$INTENT"` and repeat it unchanged against the
same Hub. This completes the guarded move or returns its receipt. Never
re-plan a retry. Restored Hubs refuse the old record. An unknown intent
returns `InDoubt`.

`main/upgrade` returns the historical `receipt` and a fresh `serving`
inspection. The Hub checks the generation, birth and target template.
`Moved` needs a newer activation and `Current` needs the reviewed one.
A mismatch returns `Stale`. Read `describe` to see what replaced it.
A receipt does not identify which move produced a later matching template.
Use the observed activation for the next review.

### Replace Home independently

For a Home installed under an application key, connect the owner CLI or
authorized MCP client directly to the Hub. Use `describe` on that key and
the same plan, save and upgrade calls with the reviewed replacement.
A previous release is another upgrade. No Home session or working view is
needed. Other installations and the Hub's saved references stay in place.
A lost Hub itself requires host recovery.

### Remove

Use the reviewed `current.value.place` as `BIRTH` and a fresh intent. The birth
guard protects a replacement under the same key. Check that `current` is now
`None`, including after an uncertain removal. Removing an application leaves
any Places it created running.

```bash
"${hub[@]}" main/remove --key "$KEY" --expected "$BIRTH" --intent "$INTENT"
"${hub[@]}" main/describe --key "$KEY"
```

## Pinned services and limits

The ordinary Hub exposes no pinned services. For a composition with services,
use only names listed by `catalog`. Each has one `primary` key. Only the Hub
owner can provision it. A retry with the same seed returns the existing birth.
A different seed conflicts. Confirm the issued birth, origin and browser
binding against the local receipt before reuse. Only the agent manager
receives a scoped session grant.

Set `SERVICE_SEED_HEX` to the hex encoding of the complete service seed.
For `agent` use the UTF-8 [manager configuration](../docs/app-tools.md#installation-input)
including the checked pins. Measure the JSON bytes before hex encoding.
The host enforces `host.places.seed_bytes` up to 65,536 bytes. A
`Registry(Full(SeedBytes(n)))` refusal leaves the service unchanged. Keep
each selected permission page and its Describe intact. The other pinned
services retain the Hub's 1,024-byte limit.

```bash
"${hub[@]}" main/service --name "$NAME"
"${hub[@]}" main/provision --name "$NAME" --seed "$SERVICE_SEED_HEX" --intent "$INTENT"
"${hub[@]}" main/service --name "$NAME"
# For retirement only, copy the service's observed reach.place into SERVICE_BIRTH.
"${hub[@]}" main/retire_service --name "$NAME" --expected "$SERVICE_BIRTH" --intent "$RETIRE_INTENT"
```

The [App definition](../app.hirsel) permits eight live applications and
sixteen templates. Applications are packed into a shared process, each with up
to 768 MiB. Retired data is retained. Applications can request their own
directory, clock, randomness, tasks and the read-only directory `web`.
No provider, network or manager binding passes to an application. Each asset generation allows up to 16 MiB under `web`.

The operator names the hosted origins at launch. Every plan that contacts a
host needs all three:

```sh
--set deploy.origin.hub=hub.example.com
--set deploy.origin.home=home.example.com
--set 'deploy.suffix.apps=*.apps.example.com'
```

`home` is the only origin that may frame or hand off to an application site.
Keep the issued `reach.base` path including `/hirsel` and change only the
scheme from HTTP(S) to WS(S) for Place Wire. A new incarnation needs a new
origin. Never derive it from a display name or send a Hub credential to an
application.

## Allow the Hub to create applications

A Fleet host creates no Place until its administrator approves the Hub's
namespace. Until then every Hub read or change of `apps` answers
`Registry(Denied)`. Set `HUB_GROUP` to `result.members[0].member` from the first
deployment. On the founder, read the terms and repeat the command with the
printed digest:

```sh
hirsel fleet places-approve --group "$HUB_GROUP" --tenant-limit 8 \
  --operation-limit 4096 --sponsor owner --steward owner --json
hirsel fleet places-approve --group "$HUB_GROUP" --tenant-limit 8 \
  --operation-limit 4096 --sponsor owner --steward owner --json --approve "$DIGEST"
```

Expect rooms `packed` and limit `8`, the App's reviewed classes. The
operation limit counts every creation and removal for the namespace's life.
`hirsel fleet places-limit` changes it later. A single host set up with
`hirsel up` outside a Fleet needs no approval.

## Open an application's site

An installed application with a published `web` generation has no public site
until the Hub opens one. All three entries name the exact birth:

| Entry | Input | Answer |
| --- | --- | --- |
| `main/site` | `key`, `expected` | The current endpoint: private, unavailable or bound |
| `main/open_site` | `key`, `expected`, `origins` | The bound origin, publication and activation |
| `main/close_site` | `key`, `expected`, `publication`, `operation` | The endpoint after closing |

`origins` is a nonempty subset of the origins the App declares, here the
operator's `home`. Repeating an identical `open_site` returns the same
publication. Repeat it after an upgrade, which ends the old publication, and
retry `Busy` until that end completes. The site serves the read-only `web`
files. It serves no Place Wire: owners, guests and agents call an application
through the host's permission offers.

## Check without a running Hub

With the frozen package store populated, run either focused law from the
repository root. `scoped_admin` loads two independent owner key sets with
the same key ID and checks both directions of the Wire binding.

```bash
hirsel test --all os/hub --exact local/hub@1/main/scoped_admin --frozen \
  --package-store "$STORE" --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all os/hub --exact local/hub@1/main/hub_recovery --frozen \
  --package-store "$STORE" --grant Clock --grant Random --grant Tasks --grant Fs
```

The [Hub law](hub/laws.hirsel) reopens and restores scratch Stores. It uses
a simulated Places reply and readback for Home and contacts no running Hub.
