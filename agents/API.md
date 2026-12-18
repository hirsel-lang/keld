# Agents

A named agent keeps a Lash transcript, a plan, a model and its app permissions
in its own Store. Native turns and external MCP clients use the same approved app
tools. Neither needs a project. Creating, reading and removing agents work with a
disconnected account. Hosts that support forks can also branch a conversation
without using a model. A model request needs a reviewed allowance in
[Accounts](../accounts/README.md).

[manager](manager/main.hirsel) owns the session class delegated by the
[Hub composition](../app.hirsel). Each session runs the [session program](session/main.hirsel).
Use a fresh deployment and Store for this session schema and manager seed.

The [workspace](../hirsel.hcfg) pins [Lash 2 at revision `f571f30f934d`](../vendor/README.md#lash),
[Codebase](../dev/codebase/lib), [Analysis](../dev/analysis/lib) and
[Inference](../accounts/lib). Enrollment uses the `agents@1` profile and no plan
credential. The Accounts service owns the model transport.

## Calling the manager

The [Conversation app](../conversation/web) opens the manager and a read-only
Accounts connection. The generated SDK exposes the following entries in module
`main`.

| Entry | Argument | Success |
| --- | --- | --- |
| `create` | `{name, system: Option[String], model}` | `{name, place}` |
| `inspect` | session name | `places.Inspection` |
| `fork` | `{from, name, expected_source, version, request_id, model}` | `{name, place, cut}` |
| `remove` | `Instance{name, expected}` | `()` |
| `sessions` | `()` | `List[String]` |
| `permissions` | `Instance` | `Catalog` |
| `consent` | `{session: Instance, choice: {app, birth, key, expected, allow}}` | `Catalog` |
| `submit` | `{session: Instance, client_key, text, offer: {generation, model}, scope}` | `{run, before, user_pos}` |
| `status` | `Instance` | `{model, scope, version, next_pos, active, last, plan}` |
| `transcript` | `{session: Instance, from, limit}` | `{entries, next_pos}` |
| `cancel` | `{session: Instance, run}` | `lash.Finish` |

A name has 1–64 lowercase letters, digits, underscores or hyphens. Names belong to a
single caller. `expected` and `expected_source` are the birth returned by inspection.
A reused name cannot retarget an outstanding request. The manager requests just the
typed entry it needs on each short-lived connection. Transcript pages hold up to
64 entries. The browser checks the birth again before accepting a new page.

The development host issues a loopback origin for each birth. The manager
accepts a direct loopback connection only for the exact `<birth>.localhost`
address returned by its session class. It keeps the HTTP authority for Front
routing. Other addresses go through Runner's checked Place route.

### Instructions and drafts

On desktop, Conversation opens on a blank draft. On a phone, choose
**New agent** in the agent list. Opening a draft creates no session and spends no
allowance. Name the agent or leave the name blank. To customize how it works,
expand **Agent instructions**. The Reviewer, Planner and Editor buttons fill
editable text. Creating saves the reviewed instructions
as `Some(text)` with a 65,536-byte UTF-8 limit. Blank input selects the default
assistant. Instructions grant no tool permissions. The message field is a
separate draft that stays in the current tab. Switching agents keeps each draft
separate. Reloading discards them. **Start** sends only when both the message
and its allowance are still the ones the user reviewed.

### Forks

A fork uses the parent's model, a retained Store version from `status.version` or
`Turn.before` and a fresh 16-byte request ID. Preserve both names, model, original
birth, version and ID if a reply is lost. A retry resolves the same retained cut,
including after a parent was removed. A fork starts without app grants or
permission to edit or spend. App receipts and grants are bound to the Store
that created them. Removing a conversation leaves proposals intact.

### App permissions

Only the `personal` owner can read or change the catalog. Pass the session name
and inspected session birth in `Instance`. A `Catalog` contains the following fields.

| Field | Meaning |
| --- | --- |
| `version` | Session permission version, a `u64` represented as `bigint` in the browser SDK |
| `available` | Reviewed `Permission` rows for installed apps |
| `allowed` | Saved `{permission, grant, active}` rows, including inactive grants for review and revocation |

A `Permission` has `app, birth, key, action, name, description, tool, input`.
Here `birth` identifies the installed app. The app supplies the permission
semantics and the JSON Schema object encoded in `input`. A key can cover
several actions. Independent keys can share an action, each with a distinct tool
name. A grant covers the whole `(app, birth, key)` selection.

Send `consent` with the reviewed selection, `expected` equal to the last catalog
version and `allow` set to grant or revoke. A stale version returns `Conflict`.
After a lost response, read `permissions` again before deciding whether to edit.
A changed route, callable or tool definition, or a change to the set of actions,
deactivates the entire key. An unrelated key stays usable. The browser cancels
an open confirmation when the reviewed catalog changes, even at the same
grant version. A failed refresh clears the choices until access can be read.
Revoke the old key before approving its replacement. Revocation prevents future
dispatch under that grant. An in-flight action may already have reached the app.

### Provisioning

The manager joins the [reviewed Hirsel offers](offers/offers.hirsel) to
the installation pins in its 1,024-byte Hub seed. The seed contains
`{origin, accounts, project, apps}`. Set `project` to `null` without
Codebase or to `{url, compiler}` with an optional compiler. Each element of `apps`
is a trusted `{app, birth, url}` pin from installation. Use `[]` when no apps are
installed. The manager joins these pins to the reviewed rows and checks each local
WebSocket URL for the exact birth as its first host label and `/hirsel` as its path.
Unknown or duplicate pins, conflicting service routes and ambiguous tool names
fail startup. The joined catalog supports 32 tools and at most 32,768 encoded
bytes. The browser and model cannot provide destinations, entry identities or
grant IDs.

### External MCP

Use the [native owner and MCP commands](../docs/agent-mcp.md) on the trusted
host. Expose only the two granted entries below. The manager independently enforces the same restriction. The operator signs a
15-minute `hirsel-os` JWT for `agent-mcp` with the agent key. The subject is
the lowercase hex SHA-256 digest of UTF-8 `personal\nNAME\nBIRTH` with literal
line feeds and no final newline. The manager resolves that exact personal
session on each call. Reusing the name after removal invalidates the old token.

| Entry | Argument | Success |
| --- | --- | --- |
| `main/app_tools` | `()` | Active `{tool, description, input}` rows |
| `main/app_call` | `{request, tool, arguments}` | `Waiting`, `Returned(text)`, `Denied(reason)` or `Unknown` |

Choose a unique request ID of 1–128 UTF-8 bytes and send the tool's arguments
as JSON object text of at most 16,384 UTF-8 bytes. The manager selects the grant
from the current catalog. The session checks it against the installation and
records the request before dispatch. Poll `Waiting` with identical fields.
After an uncertain connection failure, preserve all fields for reconciliation.
Changing the tool, arguments or grant for an existing request conflicts.
Stop on `Unknown` and check the app before taking further action. A new ID
could duplicate the effect.

### Project access

Only the operator's `personal` subject can submit. Choose project access for every message.
Approved app tools remain available in all three scopes.

| Scope | Authority |
| --- | --- |
| Chat | No project access |
| ReadProject | Plan, project reads and compiler questions |
| Propose | All of the above plus a new change, guarded writes and a proposal |

The operator supplies separate local service addresses. A message carries the
chosen scope and the reviewed model and generation. The manager selects the
project, Accounts and installed app routes. The session binds all fields to the
submit key in its own Store and binds the resulting access to that run.
Repeating an exact request returns its original turn. Reusing the key with a different message,
access choice or allowance returns `Conflict`. A second turn must wait for the
first to finish. Only the owner can land a reviewed proposal in Surface.

Surface and the [optional Dev tools](../dev/web/API.md) can open a draft with
a saved change, revision and optional byte range. The user can discard this hint.
Conversation clears the URL fragment once read. The handoff sends neither
a credential nor an unsaved edit.

### Reviewing an agent's change

The browser reads project work from the transcript it already loads. A step
counts only when an `open_change`, `write_files` or `propose` call has inline
JSON arguments and its own result has the fixed text from the
[session repo tools](session/repo.hirsel). Model prose never counts. Open
**Plan and changes** to see project work, most recent first. Each change shows
the target, last confirmed revision and current status. A later save clears
an earlier proposal. While a Propose run is working, the panel says so until
the first save.

With a `surfaceView` link, the change's latest confirmed tip opens Surface in a new tab
with `noopener,noreferrer` and this fragment.

```
#review=encodeURIComponent(JSON.stringify({
  change: string,
  tip: { rev: string, generation: string },  // 64 lowercase hex, decimal within the browser's safe range
  proposal: number | null,                   // a safe integer ≥ 0 while proposed at this tip
}))
```

The header offers **Review in Surface** for a proposal, or **Open change in Surface**
otherwise. The agent list marks a loaded agent whose latest change is proposed.
The link is a hint. Surface reads the change, proposal and target again before
anything lands. Without a confirmed tip or a valid Surface link, no link is shown.

When the agent service's connection is closed, sending stays off and the
header offers a reload. Reloading discards unsent drafts. After a reconnect
the page reads the list, allowance and open conversations again. It never
resends anything.

## Identity and approval

For user connections the manager accepts Ed25519 JWTs issued by `hirsel-os` for `agent` with at most
one hour of validity and zero leeway. Operator files expire after 15 minutes.
Each browser has its own approved origin. Native callers omit Origin.
The checked-in trust files contain no usable public key.

The manager derives one reader per tenant from sealed `agents_manager_key` and
the canonical caller key. A child admits its exact opening before normal calls.
Hub delegation permits Ensure, List, Fork and Remove at depth one, with eight
children in the class. The manager cannot publish new session programs.

A session signs short-lived tickets with sealed `agents_session_seed` as
`hirsel-agents`. For an app, a 60-second ticket targets `hirsel-app-<app>`.
The subject binds the exact encoded app, birth, key, action, grant ID,
request ID and argument text by SHA-256. The receiving app authenticates this
tuple, enforces its key semantics and deduplicates the request ID.
For Dev and Accounts, subjects include 40 lowercase hex digits derived from
the Store ID.
Codebase accepts a 60-second `reader:` or `agent:` ticket for that project role.
The compiler accepts a separate 60-second ticket for queries. Accounts accepts a
120-second ticket for a single model request against an exact offer. Only Accounts
can hold a provider key. Its ledger reserves a request before contacting the
provider and rejects a repeated attempt. A failed reply never triggers a second
charge automatically. See [installation](../README.md#install-agents).

## Agent tools

- `update_plan` (Inside): replaces the session's plan with
  `{"steps":[{"text": "...", "status": "Pending"|"Active"|"Done"}]}` (at most 32 steps,
  512 bytes each). The plan is rendered into the system prompt before every request and
  answered by `status`.

- Codebase tools for a permitted project turn:
  - `read_head{target}` answers `REV:GEN` for a target such as `main`.
  - `read_tree{rev, after}` lists one page of a revision's paths. Pass the last path as
    `after` for the next page.
  - `read_file{rev, path}` answers one file's text.
  - `read_change{name}` answers a change's target, base, tip and state.
  - `open_change{name, target}` opens a change and answers its starting tip.
  - `write_files{change, expected, files, delete}` writes whole files (at most 64) and
    deletes paths, guarded on the tip `expected`, and answers the new tip.
  - `propose{change, expected}` proposes the change for the owner to land and answers
    the proposal id.

  - `workspace_query{rev, workspace, operation, symbol?, path?, offset?, transitive?}` submits the exact files of one saved workspace to the compiler. Choose `diagnostics`, `references`, `dependents`, `authority` or `definition`. Definition takes a workspace-relative path and a zero-based byte offset. The three symbol queries take a name. Inspect the returned coverage, diagnostics and dropped counts before inferring absence.

  Reads may run up to three times. Compiler queries may run twice. Writes run once. Project operations require the current Store and run. A query covers at most 4,096 tree entries, 768 KiB of source input, 128 result rows and a 64 KiB encoded answer. Larger inputs require the [standalone compiler](../dev/analysis/API.md).

## Tests

`hirsel test agents/manager --frozen` checks signed audience and tenant
separation, session birth binding, trusted provisioning, active tool selection
and granted entry registration. It uses ephemeral signing keys and no model.

The [session tests](session/tests.hirsel) exercise a scripted Lash turn
against loopback Codebase, guarded writes, authorship, replay and proposals.
The [app laws](session/app_laws.hirsel) cover permission changes, recovery
and uncertain outcomes. Seeded tests need the installed Places harness.

The [authoring law](session/author.hirsel) uses the explicit selector
`local/agent_session@1/agent/installed_author_round`. Run only in an
isolated fixture with a disposable project, an installed compiler and
Codebase, the fixture's sealed `author_fixture_seed` and a read-only
`links` directory with `links.json` containing the two Wire URLs as
`codebase` and `compiler`. The scripted session asks for diagnostics on the
saved tip in the root (including Desktop) and Mosaic workspaces before proposing. It
checks the three expected packages, distinct coverage rows and absence of
dropped or reported diagnostics. This includes test sources without executing
the tests. It submits a real proposal. Check the original
head, author and exact proposed bytes before owner review. The browser
exercise in [selfhost.mjs](../tests/selfhost.mjs) requires an installed
fixture and an independent review receipt.

The installed MCP acceptance case requires a clean Hub, an explicitly
pinned Mosaic birth and a separate artist reader. Withdraw full paint,
retain small strokes, then reopen the same stores. Verify the session
births, surviving consent and request replay, reapproval and name reuse.
Check all cells and stroke history independently. No provider is needed.
