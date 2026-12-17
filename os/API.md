# Headless Hub

Use the running Hub's own Place Wire address. Choose the address yourself.
Use `wss://` remotely and reserve `ws://` for trusted loopback listeners. Keep
credentials, queries and fragments out of the URL. Never take a Hub address or
operation from a browser request.

The checked-in [trust set](hub/trust.hirsel) is empty. A deployment needs its own
Ed25519 public JWKS. Keep the signing key outside the workspace and children.
Only issuer `hirsel-os` (issuer number 2), audience `hub`, subject `admin` binds.
Expiry is required, at most an hour ahead, with zero clock skew allowance.
The [owner program](../owner) issues a 15-minute credential with `hex hub admin`.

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
For another inventory page use `{"tag":"Some","value":{"text":"…"}}` with
the last child's issued `reach.place`.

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

## Home inventory

`main/catalog` lists applications and pinned services in one manager turn.
The Hub follows the issued PlaceKey cursor, checks each inspected birth,
and refuses duplicate keys or births. A failure returns no partial catalog.
The result omits the creation revision, service keys, grants and credentials.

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

Use `main/publish` for the owner's open application class. Signed release
attachments require separate review. Stage any required packages and assets
first. Keep the exact ordered tree and a **fresh 16-byte operation** in private
state before sending. Save the Hub address with them. Use 32 hex digits for
`TICKET`. Set `TREE` to the reviewed JSON record with these fields.

| Field | Value |
| --- | --- |
| package | Member directory relative to the workspace, or `.` |
| grants | Ordered array of requested grant strings |
| files | Sorted array of `{"path":"…","content":"…"}` records with plain relative paths and hex contents, including the workspace manifest, lock, member manifests and sources |
| assets | `{"tag":"None"}` or `{"tag":"Some","value":…}` around the finished AssetSet |

```bash
"${hub[@]}" main/publish --operation "$TICKET" --tree "$TREE"
"${hub[@]}" main/publication --ticket "$TICKET"
```

A successful submission must echo the ticket. The recovered transaction
schedules admission after commit. For a large tree use stock MCP with
`--allow main/publish --allow main/publication` to avoid shell argument limits.
The arguments to `main.publish` are `operation` and the nested `tree` object.

Alternatively, send those two fields as one JSON object on one line in a
private file. Choose a fresh Wire stream ID (32 hex digits) and retain it
separately from the Hub ticket. Use this file invocation **instead of** the
inline submission. Read the ticket with the same `main/publication` call.

```bash
hirsel call --url "$HUB_URL" --credential-env HUB_JWT_HEX \
  --stream "$STREAM" --each "$BUILD_JSONL" -- main/publish
```

After a lost reply, mismatched echo or restart, read `main/publication` with
the original ticket on the same Hub. Repeat that read while the answer is
`Ok(None)`. `Ok(Some(...))` contains the admitted `template`, `describe` bytes
and checked `pins`. `PublicationFailed` retains the Places reason.

The publication worker checks the same host ticket once if it gets `InDoubt`
or `Unavailable` from Places. An uncertain result can persist in the Hub even
after the host has finished. For `InDoubt` (including a nested one), a parked
attempt or `PublicationFailed(Unavailable)`, read the host receipt directly.

```bash
"${hub[@]}" main/publication_status --ticket "$TICKET"
```

This administrator read returns `Ok(Publication)` directly on success. It only
looks up the original operation in the current Hub and class scope. It cannot
compare trees, change the Hub outcome, release a parked trigger or start a
build. Never use it to override a conflict or to validate a reused ticket.
A missing host receipt yields `PublicationFailed(InDoubt)`. If the read is
uncertain or unavailable, keep the ticket and retry only the read. A changed
Hub activation can deny access. Never start a fresh build to recover a reply.

An exact repeat of a committed request returns its ticket. A changed tree or
finished handle under that operation returns `Conflict`. Another operation
during a pending build returns `Busy`. Later builds leave earlier receipts
readable while Runner retains their outcomes.

### Stage dependencies and assets

Use `hirsel vendor "$WORKSPACE" --output .pins --package-store "$STORE"` on a
private frozen copy to obtain the canonical library entries. Use each two-level
store path's combined hex root and the entry's byte length. Keep store entries
out of the source tree submitted to the Hub. Include only reviewed files from
the frozen workspace and selected release roots. Exclude secrets, links,
tool state and unrelated files.

| Operation | Arguments | Success |
| --- | --- | --- |
| begin_packages | roots, sorted records of root (32 bytes) and len | Upload |
| begin_assets | sorted unique roots such as `["web"]`, files sorted by path with path, digest (32-byte SHA-256) and len | Upload |
| need | upload, cursor starting at 0 | digests and next (Option) |
| put | upload, digest, offset, chunk | unit |
| finish_packages | upload | unit |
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
accept prepared records and bytes. They do not walk a local workspace or
automatically transfer a vendor store.

## Install, upgrade and remove

Use the same Hub URL and key throughout. Set `CURRENT` and `TARGET` to whole
template records from publication, each of the form `{"hash":"…"}` with a
32-byte hex hash. Keep the saved records private.

### Install

Read `describe` immediately before installation. Require `child` to be `None`
and copy the returned revision into `REVISION`. This example uses an empty seed.

```bash
"${hub[@]}" main/describe --key "$KEY"
"${hub[@]}" main/install --key "$KEY" --revision "$REVISION" --template "$CURRENT" --seed ''
"${hub[@]}" main/reconcile --key "$KEY" --template "$CURRENT"
```

The class-wide creation revision is single-use. Restart, removal and any
upgrade sent to Places invalidate it, even if the reply is lost. After
`Stale`, read and review a fresh description before installing.
Record the `Created` or `Exists` reach. Confirm
`active: true`, the same key and birth, and a present activation. On a lost
reply inspect and reconcile before deciding whether another write is safe.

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
specified predecessor is no longer active. Save the entire successful result
before applying it. It is the exact argument object for MCP `main.upgrade`.
For the CLI copy its `expected` PlaceKey record into `BIRTH`, decimal
`activation` into `ACTIVATION` and hex `request_id` into `REQUEST_ID`. Preserve
all 64 activation bits. Use the saved key, template and fates unchanged.

```bash
"${hub[@]}" main/upgrade --key "$KEY" --expected "$BIRTH" \
  --activation "$ACTIVATION" --request_id "$REQUEST_ID" --template "$TARGET" --fates "$FATES"
"${hub[@]}" main/reconcile --key "$KEY" --template "$TARGET"
```

The 16-byte request ID binds the key, birth, activation, target and fates. It
survives a change of install revision. After uncertainty, repeat the **saved
upgrade** against the same Hub. This can complete the guarded move or
return its receipt. A filtered list can still show the old template after
a lost reply, so `active: false` alone cannot establish failure. Never
re-plan a retry. Keep older saved requests verbatim, including their IDs.
`Moved` or `Current` can describe a historical receipt even after another
upgrade. Confirm the same birth and active target with `reconcile` before
reporting the current state.

### Remove

Use the reviewed birth from `child.value.reach.place` as `BIRTH`. A vacant key
succeeds. The birth guard protects a replacement under the same name. Check
that `child` is now `None`, including after an uncertain removal.

```bash
"${hub[@]}" main/remove --key "$KEY" --expected "$BIRTH"
"${hub[@]}" main/describe --key "$KEY"
```

## Pinned services and limits

The ordinary Hub exposes no pinned services. For a composition with services,
use only names listed by `catalog`. Each has one `primary` key. Provisioning
an existing birth preserves its original seed. Confirm the issued birth,
origin and browser binding against the local receipt before reuse. Only the
agent manager receives a scoped session grant.

```bash
"${hub[@]}" main/service --name "$NAME"
"${hub[@]}" main/provision --name "$NAME" --seed "$ORIGIN_HEX"
"${hub[@]}" main/service --name "$NAME"
# For retirement only, copy the service's observed reach.place into SERVICE_BIRTH.
"${hub[@]}" main/retire_service --name "$NAME" --expected "$SERVICE_BIRTH"
```

The [base class](../headless.hirsel) permits eight births and sixteen templates,
each birth in a separate process with up to 768 MiB. Retired data is retained.
Applications can request their own directory, clock, randomness, tasks,
stderr and the read-only directory `web`. The ceiling includes `jwtbind` and
the pinned assets library. No provider, network or manager binding passes to
an application. Each asset generation allows up to 16 MiB under `web`.

The hosted wildcard is `*.apps.os.test`. Keep the issued `reach.base` path
including `/hirsel` and change only the scheme from HTTP(S) to WS(S) for
Place Wire. A new incarnation needs a new origin. Never derive it from a
display name or send a Hub credential to a child.

## Check without a running Hub

From the repository root with the frozen packages available, run
`hirsel check os/hub --frozen` and `hirsel test os/hub --frozen --rerun`.
The [Hub laws](hub/laws.hirsel) exercise caller binding, catalog consistency,
upgrade request identity, stale install revisions, lost-reply readback and
publication receipts across Store reopen.
They use local fixtures and do not deploy or contact a running Hub.
