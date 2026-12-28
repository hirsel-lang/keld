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
and the current installation rows. A stale review returns `Conflict`. Read
the grant number from the matching active row in the consent reply. The
review version cannot be used to calculate it.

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

Lash and MCP run app calls in the [session Place](../agents/session/main.hirsel).
The [Essentials App](../essentials.hirsel) gives the manager a `Places` grant to create
sessions. Each session uses its own `places.Seed` to call
`places.seed_hosted_exchange` (Hirsel `db885134043`). The host authenticates
that session's serving birth. The session gains no creation, listing or
management rights.

An operator who owns both installations on the same host can approve
an exact offer on a separately installed app. Set
`AppHostedCaller.install_id` to the installation that owns the session
Place and supply that Place's physical name and current birth. Keep the
target app's installation ID in `AppSelection.scope.install_id`. A paired
caller remains limited to its paired installation.

The host checks both sides on every use, including receipt recovery.
Withdrawing the selection, ending the session, or replacing either birth
or activation stops pending calls and prevents further recovery. Fresh
consent cannot revive a request made under withdrawn consent.

A tool can appear in the inventory before its caller has host consent.
For each invocation the [offer client](../agents/offers/hosted.hirsel)
observes the approved selections and compares the entire stored selection
byte for byte. It reads the live schema, encodes the arguments and renders
the application result as strict typed JSON. A returned application error
is a typed result. A host refusal is a denial. The session checks its own
grant before every exchange and again before returning the result.

The Store identity, grant number and durable Lash effect or external request
ID determine a 16-byte operation ID. After a lost issuance reply the client
repeats issuance once with the same operation, selection and argument bytes.
Only a recovered transaction can repeat dispatch after an uncertain reply,
using the same issued request. An unresolved result remains unknown.
The session never falls back to a signed Wire call.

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

The [hosted caller](../agents/session/hosted_laws.hirsel) runs with Hirsel's
`platform@1/platform/hosted_place_host` Catalog fixture. From the Keld
workspace, build the caller with the matching rolling kit.

```sh
hirsel test agents/session --frozen \
  --entry local/agent_session@1/agent/hosted_permission \
  --grant Clock --set build.root_limit=536870912 -o caller
```

Use the resulting executable as the Process caller in Hirsel's
`tools/tests/fixtures/hosted-caller` launcher. Its nine requests cover
initial denial, a stale selection, loss of an issuance reply, recovery
of the original request, a single committed transaction and denial
after withdrawal.
