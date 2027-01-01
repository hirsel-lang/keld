> This is the sharing example. Its wildcard host and visitor clients are outside the single-user installation.

# Hub

The Hub keeps one list of keys and creates the apps those keys open. Use its
own Place Wire address, `wss://` remotely and `ws://` only on loopback.

## Keys

A key is a random secret. The Hub stores its name, its SHA-256 hash and what
it opens, never the key itself. People, agents and pages all use keys from
this one list.

| Rights | What the key opens |
| --- | --- |
| `Everything` | The Hub's own operations and every entry of every app |
| `Only([{app, entries}])` | The listed entries of the listed apps, such as `main/read` |

The Hub records full entry paths. Each app checks the path in the transaction
or query that uses the data. A successful check gives the app the key's name
for its own rules. A guestbook owner can limit a particular name to the
newest line. Reissuing a key under the same name preserves those app rules.
`access/synchronize` accepts only the Hub controller, even for an owner.

Make the first key before installing Keld and keep it private. Only its hash
goes to the host.

```sh
(umask 077; head -c 24 /dev/urandom | base64 | tr '+/' '-_' | tr -d '\n' > owner.key)
OWNER_HASH=$(sha256sum < owner.key | cut -d' ' -f1)
```

On an empty Store the Hub installs that hash as `owner` with `Everything`
rights. A missing, repeated or malformed `--owner-key` stops startup with exit
status 2. Changing it on restart does not replace an existing key. Give a
second trusted key `Everything` before retiring the first. The Hub refuses
to remove or demote the last owner.

To let somebody in, make another key the same way and give it rights.
Send them the key and your address. Nothing else is needed.

```bash
"${hub[@]}" main/give --name ana --hash "$HASH" --rights \
  '{"tag":"Only","value":[{"app":"6775657374626f6f6b","entries":["main/add","main/read"]}]}'
"${hub[@]}" main/keys
"${hub[@]}" main/take_back --name ana
```

Giving a name that exists replaces its hash and rights. The Hub watches
each active key and sends changes to the published apps. The Hub checks
for changes every second. If delivery fails, the last list is usable for
at most 30 seconds from its issue time. An expired list refuses new sign-ins
and refuses the next input or delivery on an existing connection. An idle
connection can remain open until then. A healthy Hub renews every ten seconds.
Changing one key leaves the others connected.

Any key can ask what it opens and then open it.

| Entry | Input | Answer |
| --- | --- | --- |
| `main/mine` | none | The key's name and rights |
| `main/open_app` | the app's key | `origin`, `describe` and `credential` for a direct Wire connection |

Send the Hub key only to the Hub. On the first open the Hub publishes a
Wire endpoint, then sends the Place its current list over a private Wire
link. Keep the Hub and its apps together on one Linux host. The private
link cannot reach another host, and macOS cannot pass it between processes.
The Hub refuses the open if it cannot refresh access over this link.
The holder uses the returned credential at `wss://APP_HOST/hirsel`
on the returned origin. This credential is specific to the Place's birth.
A replacement under the same name needs a fresh exchange. An upgrade
preserves the published origin. If a read loses its connection at the
switch, reconnect and retry the read once.

The [MCP example](../docs/agent-mcp.md) performs the exchange. Each app
receives only its own access rules and hashed credentials. The Hub stores
a random root once and uses it to issue controller and visitor credentials.
The seed contains the app's controller hash, the
Hub page origin and any installer input. The Place checks that controller
before accepting an update and refuses an older list after a newer one.

## Install Keld

Build the pages and the Hub as in [Run it](../README.md#run-it), then deploy
the [App definition](../app.hirsel) from the checkout.

```sh
hirsel deploy app.hirsel --recipe "hub=$HUB" --code-store "$CODE" --package-store "$STORE" \
  --set deploy.trusted=true --set deploy.listen=127.0.0.1:18481 \
  --set deploy.origin.hub=hub.example.com --set 'deploy.suffix.apps=*.apps.example.com' \
  --set "deploy.arguments=[\"--address\",\"https://hub.example.com\",\"--owner-key\",\"$OWNER_HASH\"]" \
  --wait --json
```

`--address` is the Hub's own page origin. Only pages from that origin may call
the Hub or an installed app from a browser. Repeat the command to update Keld.

## Install an app

From the workspace root, pack the app's composition, inspect the named
member and give that review to the [installer](installer/main.hirsel).
Supply an `Everything` key on standard input.

```sh
hirsel pack mosaic/app.hirsel --frozen --package-store "$STORE" -o mosaic.hpkg
hirsel inspect mosaic.hpkg --member mosaic --offline --json > review.json
hirsel build os/installer --frozen --package-store "$STORE" --output keld-install
./keld-install ws://127.0.0.1:18481/hirsel mosaic --review review.json < owner.key
```

It publishes, then installs or upgrades, and prints one JSON receipt. It is
safe to repeat. An upgrade that finds held work needs `--held cancel` or
`--held release`.

An app answers keys and serves no files. A page for it lives under
[web/pages](../web/pages) and connects with a key like any other visitor. An
app without a page is still reachable by key.

The [App definition](../app.hirsel) permits eight live apps and sixteen
templates. Packed apps share a 1.5 GiB ceiling on each host. Each app
can request its own directory, clock, randomness, tasks, arguments and
installation seed. The Hub has DNS, TLS and TCP port 443 access because
Hirsel checks the issued origin even on a private link. Apps receive no
network access or provider credentials. Retired data is retained.

## Call the Hub

`hirsel call` takes the key as hex from an environment variable. Export it only
to trusted Hirsel processes and keep tracing off.

```bash
HUB_URL=ws://127.0.0.1:18481/hirsel
hirsel call --url "$HUB_URL" --list
export KEY_HEX=$(od -An -tx1 owner.key | tr -d ' \n')
hub=(hirsel call --url "$HUB_URL" --credential-env KEY_HEX --)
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
`generation` from `list_apps` or `describe` and choose 16 fresh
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

For MCP, expose only the required tools. The allow list limits exposure. The
Hub enforces the key's rights.

```bash
hirsel mcp --url "$HUB_URL" --credential-env KEY_HEX --allow main/catalog
```

`main/catalog` lists installed apps. The Hub inspects
each listed birth as itself, so one that was replaced or removed meanwhile makes
the read `Stale`. A failure returns no partial catalog.

An owner can call `main/app_schema` with an app key to read the installed
version's Wire description. Home uses that description to let you choose
entries. Reviewing them does not publish the app, wake it or issue a credential.

## Publication recovery

Use `main/publish` for the owner's `apps` configuration. Signed release
attachments require separate review. Every
dependency must come with the installed Keld release or be a source member of
the published tree. Keep the exact ordered tree and a **fresh intent** in private state
before sending. Save the Hub address with them. Set `INTENT` to that intent
and `TREE` to the reviewed JSON record with these fields.

| Field | Value |
| --- | --- |
| package | Member directory relative to the workspace, or `.` |
| grants | Ordered array of requested grant strings |
| files | Sorted array of `{"path":"…","content":"…"}` records with plain relative paths and hex contents, including the workspace manifest, lock, member manifests and sources |
| assets | `{"tag":"None"}`. An app serves no files, so the Hub refuses anything else as `Invalid` |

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
hirsel call --url "$HUB_URL" --credential-env KEY_HEX \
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
specified predecessor is no longer active. Save the entire successful result
before applying it. It is the exact argument object for MCP `main.upgrade`.
For the CLI copy its `expected` PlaceKey record into `BIRTH`, decimal
`activation` into `ACTIVATION` and `intent` into `INTENT`. Preserve all 64
activation bits. Use the saved key, template and fates unchanged.

```bash
"${hub[@]}" main/upgrade --key "$KEY" --expected "$BIRTH" \
  --activation "$ACTIVATION" --template "$TARGET" --fates "$FATES" --intent "$INTENT"
"${hub[@]}" main/describe --key "$KEY"
```

The planned intent is derived from the key, birth, activation, target and
fates and generation. After uncertainty, repeat the saved request unchanged
against the same Hub. This completes the guarded move or returns its receipt.
Never re-plan a retry. A restored Hub refuses the old request.

`main/upgrade` returns the historical `receipt` and a fresh `serving`
inspection. The Hub checks the generation, birth and target template.
`Moved` needs a newer activation and `Current` needs the reviewed one.
A mismatch returns `Stale`. Read `describe` to see what replaced it.
A receipt does not identify which move produced a later matching template.
Use the observed activation for the next review.

### Remove

Use the reviewed `current.value.place` as `BIRTH` and a fresh intent. The birth
guard protects a replacement under the same key. Check that `current` is now
`None`, including after an uncertain removal. Removing an application leaves
any Places it created running.

```bash
"${hub[@]}" main/remove --key "$KEY" --expected "$BIRTH" --intent "$INTENT"
"${hub[@]}" main/describe --key "$KEY"
```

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

## Check without a running Hub

```bash
hirsel test --all os/hub --frozen --package-store "$STORE" \
  --grant Clock --grant Random --grant Tasks --grant Fs
```
