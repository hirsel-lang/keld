# Opening an app to agents

An owner chooses which checked App operations to offer to a Keld agent.
[Manager provisioning](../agents/manager/trust.hirsel) builds the inventory
from installation data. The owner then grants access per session in Agents.
Neither the conversation nor an MCP tool call can supply an entry point,
a grant or a schema.

## Installation input

The manager's trusted birth seed has `origin`, `accounts`, optional
`project` and `apps`. Use `apps: []` for no app access. Each element of
`apps` is an [offers.Pin](../agents/offers/offers.hirsel) with three fields.

| Field | Source |
| --- | --- |
| `page` | The installed host's `platform.operator.AppPermissions` for the member, including current scope and permission projection |
| `describe` | The encoded Runner Describe of the same admitted release, the source of the SDK's entry identities and codec schemas |
| `selected` | The owner's nonempty list of exact `platform.operator.AppSelection` values from that page |

Use the typed JSON interop format with unknown fields rejected. The trusted
installer must supply a current page and Describe. A self-consistent snapshot
alone proves neither origin nor freshness. A replacement needs new installation
input. No live discovery or refresh runs in the browser.

On a Hub with the `agent` service, the owner passes this entire JSON document
through [`main/provision`](../os/API.md#pinned-services-and-limits). The host's
seed limit covers the complete document, including all Describes and selected
scopes. The 32,768-byte inventory limit below applies separately after projection.

Keld joins **all** declarations to the member's Describe with
`runner.describe_permissions`. The member, executable, revision, release,
fingerprints, operation kind, recovery and reply bound must agree. Both
projection digests must match the reconstructed projection. Each selected
scope must match the page in full, including installation, birth, activation
and serving generation. Keld then matches the key, interface and full callable
identity. A stale selection, missing export or ambiguous tool rejects the seed.

## What appears in a turn

The installation alias, checked key and callable name produce
`app_<alias>_<key>_<callable>`. The card shows the interface, callable and
review text. The tool description comes from the same review. Keld restores
the exported argument codec, prepares its strict JSON representation and
uses Runner's JSON Schema exporter. A unit argument appears as an empty
object. A record preserves its field names, types and bounds. Bytes use
padded base64. Other root shapes are unsupported.

Two keys for the same callable can have identical schemas. Only the receiver
can enforce a rule such as a 16-cell limit. Selecting one key never selects
its sibling. An owner may select several operations under one key.

## Consent and change

Only the personal owner can read or edit an agent's catalog. The choice is
`{app, birth, key, expected, allow}`. Copy the opaque `expected` value from
the reviewed catalog's `version`. It covers both the session book revision
and the current installation rows. A stale review returns `Conflict`.

One grant covers the selected operations under that key. The session saves
the exact serialized host selections with the reviewed rows. A changed
selection deactivates the saved grant even if every displayed field stays
the same. Revoke the old key and approve the replacement. The grant number
changes on reapproval. A fork starts without the source session's grants.

[Session tools](../agents/session/apps.hirsel) use the same active grants for
Lash and [MCP inventory](agent-mcp.md). A native turn attaches its selected
tools when it starts. Restart reconstructs that inventory. External calls
name only a request ID, tool and argument object. The manager resolves the
grant and the session checks the caller and current selection again.

## Execution boundary

A hosted selection requires the serving Place's authenticated App permission
exchange. The manager can project its inventory from the installation
snapshot. **Hosted invocation currently returns a denial** until the runtime
exposes that exchange to serving Places. A signed seven-string Wire call
cannot stand in for the host's permission caller or bound grant.

| Limit | Value |
| --- | --- |
| Rows across selected apps | 32 |
| Staged rows, encoded | 32,768 bytes |
| `key`, `action`, `tool`, `app`, `birth` | 1–64 of `[A-Za-z0-9_-]` |
| Arguments | JSON object, 1–16,384 UTF-8 bytes with unique members |
| External request ID | 1–128 UTF-8 bytes |

The focused law `local/agent_manager@1/main/checked_tool_inventory` uses an
offer key generated at runtime. It checks owner selection, session consent,
stale approvals, fresh grants and the tool inventory reconstructed for a
submitted Lash turn.
