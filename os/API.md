# Headless Hub

Use the Hub's native WebSocket endpoint with `hirsel mcp --url ws://127.0.0.1:PORT/hirsel --credential-env HUB_JWT_HEX`. Supply the hex of the ASCII compact Ed25519 JWT. The operator sets the deployment's public JWKS in `hub/trust.hirsel`. Only the issuer `hirsel-os`, audience `hub`, subject `admin` may manage the `apps` class and any operator-provisioned services. Issue short-lived tokens with iat and exp. Keep the signing key outside the workspace and children.

All rows require the administrator. `publish` is a recovered transaction, `publication` is a covered read, and the other rows are granted operations. Add a separate `--allow main/NAME` for each one needed. MCP tool names use `main.NAME`. Check the outer Fate for Returned and inspect the inner result even when isError is false. Bytes are hex strings. Options are `{"tag":"None"}` or `{"tag":"Some","value":...}`. Pass opaque values back unchanged.

| Name | Argument fields | Success |
| --- | --- | --- |
| list_apps | after (optional PlaceKey encoded as Option), limit (1–64) | revision, children (key and reach), services (pinned names) |
| describe | key (Bytes) | revision, child (Option), activation (Option u64) |
| reconcile | key, template | revision, child (Option), activation (Option u64), active (whether this template is serving that birth) |
| publish | operation (16 Bytes), tree (package, grants, files, assets) | ticket (same 16 Bytes) |
| publication | ticket | Option of template, describe (Bytes), pins |
| install | key, revision, template, seed (Bytes) | Created or Exists with Reach |
| upgrade | key, expected (PlaceKey), activation (u64), request_id (16 Bytes), template, fates | Moved or Current |
| remove | key, expected (PlaceKey) | unit |
| provision | name, seed (Bytes) | Created or Exists with Reach |
| service | name | child (Option) |
| retire_service | name, expected (PlaceKey) | unit |
| begin_assets | roots (strings), files (path, digest Bytes, len) | Upload |
| begin_packages | roots (root Bytes, len) | Upload |
| need | upload, cursor (start at 0) | digests (Bytes), next (Option) |
| put | upload, digest (Bytes), offset, chunk (Bytes) | unit |
| finish_assets | upload | AssetSet |
| finish_packages | upload | unit |

## Publication recovery

Use this operation for the owner's open application class. Independently signed release attachments require separate review. Staging source and assets grants no installation authority.

Choose a 16-byte operation before submitting and keep it with the exact tree. Supply the relative package directory, ordered grant strings, files with relative paths and byte contents (including `hirsel.hcfg` and `hirsel.lock`), and the optional finished asset handle. A committed ticket means the Hub scheduled admission. The worker starts after commit and passes that same operation to Places.

Read `publication` with the ticket, including after a lost reply or Hub restart. `None` means pending. `Some` returns the admitted template for install or upgrade. A refusal retains the Places reason under `PublicationFailed`. A missing, parked or uncertain outcome returns `InDoubt`. Stop on uncertainty and keep the original ticket.

An exact repeat returns the same ticket without scheduling another build. Changing the tree or finished handle under that operation returns `Conflict`. A different operation while a build is pending returns `Busy`. Later builds leave earlier receipts readable while Runner retains their outcomes.

## Home inventory

`./run --state "$STATE" apps catalog` uses only `list_apps`, `describe` and
`service` through the operator's MCP bridge. It follows the last PlaceKey on
each full page and rejects duplicate keys, a changed creation revision or an
instance that no longer matches the listing. The revision guards creation and
removal. Upgrades and service provisioning have their own lifetimes, so the
result is a set of observations for display. Review a new observation before
making a change.

The result contains `apps` with hex `key`, issued `reach` and decimal string
`activation`, and `services` with `name` and a nullable `reach`. The bridge
keeps its credential and the creation revision private. A remote Home can
inspect a loopback endpoint but cannot open it. The inventory carries no
browser publication or authenticated handoff. Home and Canvas display the
endpoint and activation without a launch or copy-link action. Independent
views come from the operator's links and appear separately.

## Reviewed operations

- For a new installation read `describe` immediately before the call. Its class-wide creation revision can be spent once, expires at restart and is invalidated even by an uncertain removal. A separate `reconcile` checks the resulting birth and template.
- For an upgrade, keep the exact observation from `reconcile` with the current template. Require `active`, `child` and `activation`. Send that birth and activation, the selected new template and explicit fates. For instance, cancel every outstanding operation with `{"all":{"tag":"Some","value":{"tag":"Cancel"}},"entries":[]}`. Overrides name sorted unique entry paths and a Release or Cancel fate.
- Repeating the operation with the same observation, target and fates produces the same 16-byte request ID in the operator client. Keep these inputs for recovery. On an uncertain answer, consult the same host receipt by repeating the exact request. A later change back to an older template has a new activation. Never mint a fresh intent from that later observation to retry an earlier operation.
- Remove only the observed birth. An already vacant key succeeds. A newer birth under the same name is protected.
- The ordinary Hub exposes no pinned services. The Agents composition offers `agent` and `accounts`. Dev also offers `compiler`, each at one key. The creation seed is the desktop origin encoded in UTF-8. Provisioning an existing instance preserves its original seed. Confirm its birth, origin and browser binding against the local receipt before reuse. Only the agent manager receives a scoped session grant.

## Deployment and limits

The checked-in trust set is empty. Serving fails closed until an operator replaces ADMIN_JWKS with an Ed25519 public key set specific to that Hub. Use one issuer key per deployment. The issuer number is 2. JWT expiry is required and at most one hour ahead, with zero clock skew allowance. A signed non-admin subject fails at session binding. The CLI allow list limits tool exposure, while the Hub checks caller authority.

Each child can request its own directory, clock, randomness, tasks, stderr and the read-only directory `web`. The ceiling includes `jwtbind` and the pinned assets library. No provider, network or manager binding passes to an application. The class allows eight births and sixteen templates, gives each birth a separate process with up to 768 MiB and keeps retired data.

The Hub remains headless. Its apps publish up to 16 MiB per asset generation under `web`. The hosted wildcard is `*.apps.os.test`. The returned `reach.base` is the HTTP endpoint, including `/hirsel`. A private browser view requires an authenticated Hub handoff to an approved per-birth HTTPS site. Neither the asset bundle nor the endpoint alone supplies that handoff. For Place Wire, keep the path and change only the scheme to `ws` or `wss`. A new incarnation needs a new origin. Never derive it from a display name. Package staging is independent. Use sorted manifests, 32-byte digests and ordered 64 KiB chunks with a short final chunk. Stage canonical library entries before publishing a tree that requires them.

## Loopback check

Use the [local operator](../README.md#run-the-headless-hub) with an empty private state directory and a fixed loopback port. Review the class digest before starting. The [installed fixture](../tests/installed.py) starts the same App with a bounded host, checks the catalog and stops the host at the end of one client command. Supply the selected port and use the exact same state for each stage.

Use `python3 -B tests/headless.py refusals` against the empty Hub to check caller roles, missing templates, stale requests, unknown tickets and staging. This selector leaves the child registry empty. The optional `--library PATH` on `refusals` or `install` exercises a full upload of an unheld two-level package-store entry. The test deliberately inspects both the MCP envelope and the application result.

## Reproduce the first installation

The [headless test](../tests/headless.py) includes two releases of one
[query Place](../tests/site/main.hirsel). Its hosted entry is based on the
MIT-licensed Hirsel supplied-tree fixture. The [license](../tests/site/LICENSE)
is included. The test materializes the frozen manifest and lock only inside a
temporary directory. The first release returns `site` from `main/version`.
The second returns `second` from `main/release`.

From the repository root, use a fresh local Hub with its private state in
`OS_STATE` and its loopback endpoint in `HUB_URL`. Set `HIRSEL` to the matched
executable. These commands create and remove test instances. The test expects
an empty class and requires the ordinary Hub without Dev services.

```sh
python3 -B tests/headless.py install
# Stop and restart the Hub on the same port with the same state.
python3 -B tests/headless.py upgrade
```

The test calls the issued endpoint after installation, restart, upgrade,
restoration of the first release and rebirth. It also checks stale requests,
explicit fates and repeated removal. An alternate pair of clean trees can
be selected by passing `--tree DIRECTORY` to each step. The release-specific
query checks apply only to the supplied example.
