# Opening an app to agents

An installed HirselOS app can offer actions to Agents. The owner sees one
catalog of permissions per agent session and allows or revokes each one. Native
agent turns and [external MCP clients](agent-mcp.md) use the same grants and
the same dispatch path. There is no second registry. An app never registers
tools with an MCP server, the browser or the model.

[Reviewed offers](../agents/offers/offers.hirsel) define the available tools.
[Manager trust](../agents/manager/trust.hirsel) joins each definition to a
specific installed birth. [Session dispatch](../agents/session/apps.hirsel)
checks grants. [Mosaic](../mosaic/place/agent.hirsel) enforces each key’s
limits on the receiving side. See the [manager API](../agents/API.md#app-permissions).

## Six fields, six jobs

Each reviewed offer joins a permission key to one action and gives it a tool
name. Keep the roles apart.

| Field | Who reads it | What it is |
| --- | --- | --- |
| `action` | The app | Names the typed callable the app runs. The model never sees it. |
| `key` | Owner, HirselOS, app | The unit of consent and revocation. Agents titles the card with the humanized key. |
| `tool` | Model, MCP client | The name the model calls. It starts with `app_` and is unique across every selected app. |
| `input` | Model, MCP client | JSON Schema object describing the arguments. Guidance for the model, not enforcement. |
| `name` | Owner | Label for the row under its key card in Agents. |
| `description` | Owner, model | Shown under the name in Agents and sent as the tool description. |

All offers for an app share one `entry` field. It is the full identity of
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

## Provisioning Mosaic

The [native definitions](../agents/offers/offers.hirsel) specify three offers.
`board_read` reads the board. `sketch_small` permits up to 16 cells per stroke.
`paint_full` permits up to 432. A write requires the expected color of every
cell. The two paint tools use different schemas and the same action.

The owner checks the complete entry identity including the leading version
byte. [Bundle validation](../bundle/sdk.hirsel) checks the identity against
the generated SDK manifest and entries. It uses the same constant as the
manager. A browser file cannot add a route or change the allowed actions.

After installation, supply the manager with the reviewed app name, exact
birth and Wire URL in its [birth seed](../agents/API.md#provisioning).
The service URL must carry the same birth. An empty list selects no apps.
Staging a view, importing packages or naming a tool grants no access.

## Consent

Consent happens in the manager, never in the app or the browser. `permissions`
and `consent` accept only the `personal` owner and an agent's name. A choice in
`consent` is `{app, birth, key, expected, allow}`, where `birth` is the app's.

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
| Started by | Owner's message in Agents | [Scoped Hirsel MCP](agent-mcp.md) |
| Tools offered | Active grants become Lash tools | `main/app_tools` lists active grants |
| Call | The model calls the tool by name | `main/app_call({request, tool, arguments})` |
| Request ID | Derived from the Lash effect | Chosen by the client |

The stdio bridge exposes only `main/app_tools` and `main/app_call`. The app
tools come back as data from `app_tools`. See [agent-mcp.md](agent-mcp.md).

## Adding a second app

Review the app entry, argument schema, authorization and durable deduplication
together. Add the definitions to the native offers package and test unknown
births, stale approvals, collisions, changed intent and replay. A browser view
also needs an explicit [bundle plan](../bundle/views.hirsel), reviewed entry
identity and checks for its SDK. Rebuild the manager after changing offers.
