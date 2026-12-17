# Opening an app to agents

An installed HirselOS app can offer actions to Agents. The owner sees one
catalog of permissions per agent session and allows or revokes each one. Native
agent turns and [external MCP clients](agent-mcp.md) use the same grants and
the same dispatch path. There is no second registry. An app never registers
tools with an MCP server, the browser or the model.

The operator stages a reviewed manifest, installs the app, and pins its
installation. Agents asks the owner. The session signs each call to one entry in
the app, and the app decides what the call may do. Mosaic is the only app wired
this way today. Its files are the reference throughout this guide.

| File | Role |
| --- | --- |
| [`mosaic/agent-tools.json`](../mosaic/agent-tools.json) | Reviewed manifest |
| [`mosaic/place/agent.hirsel`](../mosaic/place/agent.hirsel) | The app's agent entry and its key rules |
| [`mosaic/place/main.hirsel`](../mosaic/place/main.hirsel) | Binding the agent credential |
| [`tools/distribution.py`](../tools/distribution.py) | Manifest checks and staging into the manager |
| [`tools/workbench.py`](../tools/workbench.py) | App install, trust staging and installation pins |
| [`agents/manager/trust.hirsel`](../agents/manager/trust.hirsel) | Joins staged rows with pins at startup |
| [`agents/manager/main.hirsel`](../agents/manager/main.hirsel) | Owner calls and the two external MCP calls |
| [`agents/session/apps.hirsel`](../agents/session/apps.hirsel) | Grants, invocation records and dispatch |
| [`agents/API.md`](../agents/API.md#app-permissions) | Manager API reference |

## Six fields, six jobs

Each manifest row joins a permission key to one action and gives it a tool
name. Keep the roles apart.

| Field | Who reads it | What it is |
| --- | --- | --- |
| `action` | The app | Names the typed callable the app runs. The model never sees it. |
| `key` | Owner, HirselOS, app | The unit of consent and revocation. Agents titles the card with the humanized key. |
| `tool` | Model, MCP client | The name the model calls. It starts with `app_` and is unique across every selected app. |
| `input` | Model, MCP client | JSON Schema object describing the arguments. Guidance for the model, not enforcement. |
| `name` | Owner | Label for the row under its key card in Agents. |
| `description` | Owner, model | Shown under the name in Agents and sent as the tool description. |

The manifest also has one `entry` for the whole app. It is the full identity of
the app's agent entry, and every row reaches the app through it.

HirselOS carries the key, the grant and the request but never interprets the
key. It checks only that arguments are a JSON object of at most 16,384 bytes
with no duplicate members. The app decodes the arguments against its own type,
checks the key and action, and refuses anything outside the key.

### One action under several keys

Mosaic offers `sketch_small` and `paint_full`. Both name the `paint` action
with distinct tools, `app_mosaic_paint_small` and `app_mosaic_paint`. The owner
allows each on its own, and Agents notes that each is separate from the other
key that uses the same action. Mosaic maps the key to a limit of 16 cells or
the whole board in `rule()`. A model holding only the small key that sends a
larger stroke gets the app's refusal as a `Denied` outcome.

Export filtering cannot tell those two grants apart, which is why the app
receives the key with every call. A key can also cover several actions by
repeating the key on several rows.

## Worked example

A notes app with a read key and two append keys. This app does not exist. The
shapes follow the Mosaic files.

```json
{
  "app": "notes",
  "entry": "<derived, see Entry identity>",
  "permissions": [
    {"key": "notes_read", "action": "list", "name": "Read notes",
     "description": "List note titles and bodies.", "tool": "app_notes_list",
     "input": {"type": "object", "additionalProperties": false, "properties": {}}},
    {"key": "small_notes", "action": "append", "name": "Add short notes",
     "description": "Append one note of at most 280 characters.", "tool": "app_notes_append_short",
     "input": {"type": "object", "additionalProperties": false, "required": ["text"],
               "properties": {"text": {"type": "string", "minLength": 1, "maxLength": 280}}}},
    {"key": "large_notes", "action": "append", "name": "Add long notes",
     "description": "Append one note of at most 8000 characters.", "tool": "app_notes_append",
     "input": {"type": "object", "additionalProperties": false, "required": ["text"],
               "properties": {"text": {"type": "string", "minLength": 1, "maxLength": 8000}}}}
  ]
}
```

The entry keeps the semantics in the app. The schema limit helps the model, and
the `limit` check is the rule.

```hirsel
pub fn agent_action(mut tx: store.Tx, h: Tables, caller: store.Caller,
    take call: (String, String, String, String, String, String, String)) -> Result[String, String] {
    if caller.issuer != AGENT_ISSUER || caller.subject != call_digest(call) {
        return Error(string.from("This caller may not act for an agent."))
    }
    let (app, birth, key, action, grant_id, request_id, arguments) = take call
    if app != APP { return Error(string.from("This call is for another app.")) }
    // Check birth, grant_id and request_id shapes as Mosaic does.
    match (key, action) {
        ("notes_read", "list") => list_notes(tx, h, arguments),
        ("small_notes", "append") => append(mut tx, h, caller, 280u64, request_id, arguments),
        ("large_notes", "append") => append(mut tx, h, caller, 8000u64, request_id, arguments),
        _ => Error(string.from("This permission does not allow that action.")),
    }
}
```

Register it with `runner.transact_recovered(mut r, code.describe(agent_action), ...)`
beside the app's other entries, as in
[`mosaic/place/mosaic.hirsel`](../mosaic/place/mosaic.hirsel).

## The manifest

`app_spec` in [`tools/distribution.py`](../tools/distribution.py) validates
each app's layout and `agent-tools.json`, and `app_manifest` flattens it into
one row per tool.

- Top-level required members are `app`, `entry` and `permissions`. Optional
  operator metadata members are `package` (Place member directory, default
  `"place"`), `title` (browser view title, default title-cased app id) and
  `subject` (browser sign-in JWT subject, default `"owner"`; Mosaic uses
  `"artist"`). Unknown members are refused.
- `app` equals the app's top-level directory name (lowercase `[a-z][a-z0-9_-]*`,
  not a reserved OS or view name), and `permissions` is not empty.
- The workspace must contain regular, non-symlink `hirsel.hcfg`, `hirsel.lock`,
  `<package>/hirsel.hcfg` and `<package>/trust.hirsel`.
- Each permission has exactly `key`, `action`, `name`, `description`, `tool`
  and `input`.
- `key`, `action` and `tool` match `[A-Za-z0-9_-]{1,64}`, and `tool` starts
  with `app_`. Mosaic uses `app_<app>_<verb>`.
- `name` and `description` are not blank. `input` is an object whose `type` is
  `"object"`.

Discovery scans top-level app directories for `agent-tools.json` and grants no
authority on its own: an app is only staged and pinned when the operator names
it in `prepare --agents --apps ...`. Across all selected apps there are at most
32 rows, every `tool` is unique, every `(app, key, action)` is unique and the
staged JSON is at most 32,768 bytes. The manager checks the joined rows again
with `valid_apps` in [`agents/session/apps.hirsel`](../agents/session/apps.hirsel)
and refuses to start if any fails.

## Entry identity

`entry` is the full UTF-8 PROG-9 identity of `agent_action`, starting with
its version byte, written `\u0003` in JSON. It contains the package name and
version and the complete signature, so changing any of them changes the entry.
Derive it from a generated SDK instead of typing it.

1. Register `agent_action` in the app's Place.
2. Generate the client with `./run sdk <app> --out DIR --store "$STORE"`. Any
   top-level app declaring `agent-tools.json` is accepted without editing
   [`tools/workbench.py`](../tools/workbench.py).
3. Read the identity from `DIR/<app>/sdk/<app>/entries.js`.

```sh
node --input-type=module -e '
const m = await import(process.argv[1]);
const e = m.stub.find(x => x.key === process.argv[2]);
console.log(JSON.stringify(new TextDecoder().decode(e.want.identity)));
' "DIR/notes/sdk/notes/entries.js" notes/agent_action
```

The printed JSON string is the `entry` value. Each SDK entry's `want.identity`
holds these bytes. In Hirsel code the same string is
`string.from_utf8(code.identity(code.describe(agent_action)))`, which
[`agents/session/app_laws.hirsel`](../agents/session/app_laws.hirsel) uses for
its counter fixture. The `--describe-out` file written during SDK generation is
binary, and this repository has no reader for it.

Regenerate the entry whenever the signature, module path or package version
changes. `sdk`, `bundle`, `reviewed_desktop` and fresh native-app `setup`
check that the declared `entry` is exported in `sdk/<app>/entries.js` and
refuse provisioning if it is missing or stale.

## Provisioning

The operator does all of this. The browser and the model cannot supply a
destination, an entry or a grant.

1. `./run --state DIR prepare --agents --apps <app>` records the choice.
   Preparation flattens the selected manifests and writes them as
   `APP_MANIFESTS` into the deployment copy of
   [`agents/manager/trust.hirsel`](../agents/manager/trust.hirsel).
2. Build and review the recipes. A changed manifest changes the classes, so
   prepare, rebuild and review again. `setup` refuses a deployment whose staged
   rows differ from the current manifests.
3. `setup` installs the app's view and Place. It writes the owner's browser key
   into `ISSUER_JWKS`, the agent session key into `SESSION_JWKS` and the view
   origin into `trusted_origins()` of the app's `trust.hirsel`.
4. `setup` records a pin `{app, birth, url}` from the issued Place. `birth` is
   the Place's birth and `url` is its `ws://<birth>.<host>:<port>/hirsel`
   endpoint.
5. The manager starts with `{origin, accounts, project, apps}` and joins every
   pin with its app's rows into `Installed {url, entry, permission}` rows,
   filling `permission.birth` from the pin. It refuses duplicate pins, a pin on
   the Accounts or project route, an app with no rows and any row that fails
   `valid_apps`.

## Consent

Consent happens in the manager, never in the app or the browser. `permissions`
and `consent` accept only the `personal` owner and an exact session name and
birth. `consent` takes `{app, birth, key, expected, allow}`.

- `expected` must equal the current permission version, or the call returns
  `Conflict`.
- Allowing requires the key in the current trusted rows and grants every row
  of that key. The grant number is the new version.
- Revoking removes the whole key, including rows the app no longer offers.

Agents shows each key as a card titled with the humanized key, listing each
row's `name` and `description`.

## Lifecycle

A grant covers the exact set of actions reviewed under one key. Every row must
match in every field, including `url`, `entry`, `birth` and `input`. Order is
irrelevant. Adding, dropping or editing one action makes the whole grant
inactive. Other keys stay independent, even when they share an action.
Agents shows the changed key for revocation. Revoke it before approving a
replacement.

A native turn fixes its app tools when it is submitted, and a restart rebuilds
the same tools. Before each call the session checks that the exact grant is
still saved, both before dialing the app and again just before sending.
Revoking prevents later calls, but a call already sent may have reached the
app. A fork starts with no grants, and grants stay bound to the session's Store.

| Limit | Value |
| --- | --- |
| Rows across selected apps | 32 |
| Staged rows, encoded | 32,768 bytes |
| `key`, `action`, `tool`, `app`, `birth` | 1–64 of `[A-Za-z0-9_-]` |
| Arguments | JSON object, 1–16,384 UTF-8 bytes |
| External request ID | 1–128 UTF-8 bytes |
| Agent credential life | 60 s |

## What the app receives

The session calls `entry` at the pinned `url` with this tuple.

```
(app, birth, key, action, grant_id, request_id, arguments)
```

- `grant_id` is the lowercase hex SHA-256 of the encoded
  `(store, grant, app, birth, key)`. It differs between keys and between
  sessions.
- `request_id` is the lowercase hex SHA-256 of the encoded `(store, request)`.
  A native call's request names its Lash run, round and ordinal. An external
  call's request is `external/` plus the client's ID.
- `arguments` is the JSON object text from the model or client.

The credential is an EdDSA JWT with issuer `hirsel-agents`, audience
`hirsel-app-<app>`, issuer id 3 and at most 60 s of life. Its subject is the
lowercase hex SHA-256 of `std.codec.encode` of the exact tuple, so every field
including the arguments is authenticated.

The app must do the following.

- Accept the agent credential in its bind function with a verifier built from
  `SESSION_JWKS`. An empty key set turns agents off.
- In `agent_action`, require issuer 3 and a subject equal to the tuple's
  digest. A browser caller fails this check.
- Refuse agent callers in every other entry. Mosaic's other entries admit only
  artists, and its bind admits an agent only through `is_agent`.
- Check `app`, the shapes of `birth`, `grant_id` and `request_id`, and the
  `(key, action)` pair.
- Decode `arguments` strictly into a typed value and enforce the key's scope.
- Deduplicate on `request_id`. A repeated delivery of the same call returns the
  first result, and the same ID with a different call is refused. Mosaic stores
  the call digest with the stroke for this.
- Return `Ok(text)` with the tool result or `Error(text)` with a refusal.

## Outcomes

| App result | Session outcome | Native turn | External client |
| --- | --- | --- | --- |
| `Ok(text)` | `Returned(text)` | Tool result | `Returned(text)` |
| `Error(text)` | `Denied(text)` | Refused tool call | `Denied(text)` |
| No confirmed reply | `Unknown` | The call is left in doubt and the session asks Accounts for no further generation | `Unknown` |

Refusal text reaches the model or client as written. Keep it free of secrets
and of data outside the key. HirselOS also returns `Denied` when a grant is
missing, revoked or inactive, or when the app does not admit the session.

An external request is recorded with its exact fields before dispatch and runs
at most once. Polling with identical fields returns `Waiting` until it ends.
Changing a field for the same ID conflicts. After `Unknown`, never resend the
action under a new ID, because it may already have taken effect. Check the app
instead.

## Native turns and external MCP

Both draw on the session's single grant book and call the app through the same
dispatch.

| | Native agent turn | External MCP client |
| --- | --- | --- |
| Started by | Owner's message in Agents | `./run agent-mcp --session NAME --birth BIRTH` |
| Tools offered | Active grants become Lash tools | `main/app_tools` lists active grants |
| Call | The model calls the tool by name | `main/app_call({request, tool, arguments})` |
| Request ID | Derived from the Lash effect | Chosen by the client |

The stdio bridge exposes only `main/app_tools` and `main/app_call`. The app
tools come back as data from `app_tools`. See [agent-mcp.md](agent-mcp.md).

## Adding a second app

No OS or operator code edits are needed for a second opt-in app, including one
with a browser view. Place its reviewed workspace at `<app>/` with:

- `<app>/agent-tools.json` declaring `app`, `entry`, `permissions` and any
  optional `package`, `title` or `subject` metadata.
- `<app>/hirsel.hcfg`, `<app>/hirsel.lock` and `<app>/<package>/hirsel.hcfg`.
- `<app>/<package>/trust.hirsel` with the same three items as
  [`mosaic/place/trust.hirsel`](../mosaic/place/trust.hirsel), with
  `trusted_origins()` returning `list.new()` exactly. Staging replaces that
  text when the app has a browser view, and leaves `list.new()` intact for a
  native app with no `<app>/web/` directory.
- Optional `<app>/web/` with top-level `index.html`, `entry.js` and any
  app-owned top-level `.js`, `.css` or `.svg` assets (matching
  `[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(js|css|svg)`) if the app ships a browser
  view. Set `<html data-app="<app>">` in `index.html` and call `start(mount)`
  from `./bindings/start.js` in `entry.js`. (View-only apps like `loops` have
  `<app>/web/` and no `agent-tools.json`.)

When [`tools/workbench.py`](../tools/workbench.py) builds and installs a
browser view, it:

- generates `bindings/view.js` with the validated app id, expected sign-in
  subject and static loader for `../sdk/<app>/entries.js`, which
  [`dev/bindings/start.js`](../dev/bindings/start.js) validates against
  `data-app`, the current origin and the single-app connection scope (and
  `reviewed_desktop` verifies against the reviewed bundle);
- stages `VIEW_TITLE` and the exact per-view `VIEW_ASSETS` allowlist into
  [`dev/desktop/main.hirsel`](../dev/desktop/main.hirsel), so the view serves
  only `index.html`, its approved `.js`/`.css`/`.svg` files, its staged
  `bindings/` modules and its generated `/sdk/*` inventory.

[`tests/agent_apps.py`](../tests/agent_apps.py) exercises Mosaic, and
[`mosaic/place/agent_laws.hirsel`](../mosaic/place/agent_laws.hirsel) shows the
credential checks to repeat for the new app.
