# Headless Hub

Use the Hub's native WebSocket endpoint with `hirsel mcp --url ws://127.0.0.1:PORT/hirsel --credential-env HUB_JWT_HEX`. Supply the hex of the ASCII compact Ed25519 JWT. The operator sets the deployment's public JWKS in `hub/trust.hirsel`. Only the issuer `hirsel-os`, audience `hub`, subject `admin` may manage the single `apps` class. Issue short-lived tokens with iat and exp. Keep the signing key outside the workspace and children.

Every row is a granted operation. Add a separate `--allow main/NAME` for each one needed. MCP tool names use `main.NAME`. Check the outer Fate for Returned and inspect the inner result even when isError is false. Bytes are hex strings. Options are `{"tag":"None"}` or `{"tag":"Some","value":...}`. Pass opaque values back unchanged.

| Name | Argument fields | Success |
| --- | --- | --- |
| list_apps | after (optional PlaceKey encoded as Option), limit (1–64) | revision, children (key and reach) |
| describe | key (Bytes) | revision, child (Option) |
| reconcile | key, template | revision, child (Option), active (whether this template is serving that birth) |
| publish | package (relative directory), grants (strings), files (path and content Bytes), assets (Option AssetSet) | ticket (Bytes) |
| publication | ticket | Option of template, describe (Bytes), pins |
| install | key, revision, template, seed (Bytes) | Created or Exists with Reach |
| upgrade | key, revision, expected (PlaceKey), previous (Template), template, fates | Moved or Current |
| remove | key, revision, expected (PlaceKey) | unit |
| begin_assets | roots (strings), files (path, digest Bytes, len) | Upload |
| begin_packages | roots (root Bytes, len) | Upload |
| need | upload, cursor (start at 0) | digests (Bytes), next (Option) |
| put | upload, digest (Bytes), offset, chunk (Bytes) | unit |
| finish_assets | upload | AssetSet |
| finish_packages | upload | unit |

Publish the entire supplied workspace including hirsel.hcfg and hirsel.lock. Read publication with the returned ticket until Some. None means the build is pending. A refusal retains the native publication reason under PublicationFailed. The Hub admits one build at a time and retains its result until the next accepted build or restart. A missing receipt is InDoubt. Re-submitting the exact tree goes through the host’s content-addressed admission. Use the resulting template for install or upgrade. Read describe immediately before a mutation and use its revision and child.reach.place. Revisions fence the whole class and expire across Hub restarts. Refresh after every attempt. For upgrade supply an explicit default such as `{"all":{"tag":"Some","value":{"tag":"Cancel"}},"entries":[]}`. Overrides use path Bytes and a Release or Cancel fate.

On a lost reply inspect the birth and reconcile the target before deciding what to do. A matching template says nothing about the exact request that selected it. The pinned host has no activation revision or spent-intent receipt. The Hub serializes its own writes and the host checks the birth at commit. A host-side delayed cutover across restart cannot be fenced by the Hub alone. Keep ambiguous outcomes in doubt.

## Deployment and limits

The checked-in trust set is empty. Serving fails closed until an operator replaces ADMIN_JWKS with an Ed25519 public key set specific to that Hub. Use one issuer key per deployment. The issuer number is 2. JWT expiry is required and at most one hour ahead, with zero clock skew allowance. A signed non-admin subject fails at session binding. The CLI allow list limits tool exposure, while the Hub checks caller authority.

Each child can request its own directory, clock, randomness, tasks, stderr and the read-only directory `web`. The ceiling includes `jwtbind` and the pinned assets library. No provider, network or manager binding passes to an application. The class allows eight births and sixteen templates, gives each birth a separate process with up to 768 MiB and keeps retired data.

The Hub remains headless. Its apps publish up to 16 MiB per asset generation under `web`. The hosted wildcard is `*.apps.os.test`. Use the exact origin in the returned reach for that birth. A new incarnation needs a new origin. Never derive it from a display name. Package staging is independent. Use sorted manifests, 32-byte digests and ordered 64 KiB chunks with a short final chunk. Stage canonical library entries before publishing a tree that requires them.

## Loopback check

Use a private working directory outside the checkout, a matching installed CLI and platform_main, Python 3 and cryptography. Each source directory must be a clean export with a frozen lock and no hidden files or symlinks. Supply two compatible, distinct versions of a hosted Place under the approved ceiling. The smoke generates an ephemeral signing key in memory and installs only its public key into the scratch copy. No UI, provider or external deployment is involved.

```sh
export HIRSEL_PLACE_TEST_HOST="$(dirname "$H")/libexec/hirsel"
"$B" -- ./smoke.py "$H" "$WORK"
# Review the pending apps class before supplying its digest.
"$B" -- ./smoke.py "$H" "$WORK" --approve-classes "$DIGEST" --trees "$ONE" "$TWO"
```

Here H is the installed hirsel binary and B is the bounded consumer wrapper. The first run expects an approval refusal. The second runs the signed MCP assertions, probes the issued child route and stops the local dev process. Use `--package relative/path` for a workspace member. With `--library PATH` also exercise a full upload of an unheld two-level package-store entry.

Use `--refusals` instead of `--trees ONE TWO` to test authorization, missing templates, stale requests, unknown tickets and staging in isolation. This selector leaves the child registry empty. Only the two-tree run tests activation.
