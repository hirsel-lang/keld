# Agents

An agent has a name, and that name is its whole address. The Conversation page, an
MCP client and the owner's other agents all use it. Each agent keeps a Lash
transcript, a plan, a model and its app permissions in its own Store. Its turns and
external MCP clients use the same approved app tools. Neither needs a project.
Creating, reading and removing agents work with a disconnected account. A model
request needs a reviewed allowance in [Accounts](../accounts/README.md).

[manager](manager/main.hirsel) creates each agent's own Place, a right given by the
[composition](../essentials.hirsel), and passes messages between agents. Each agent runs the
[session program](session/main.hirsel). Use a fresh deployment and Store for this
session schema and manager seed.

The [workspace](../hirsel.hdata) pins [Lash 2 at revision `a7f3c3c4f87d`](../vendor/README.md#lash),
[Codebase](../dev/codebase/lib), [Analysis](../dev/analysis/lib) and
[Inference](../accounts/lib). Enrollment uses the `agents@1` profile and no plan
credential. The Accounts service owns the model transport.

## Calling the manager

The [Conversation app](../conversation/web) opens the manager and a read-only
Accounts connection. The generated SDK exposes the following entries in module
`main`.

| Entry | Argument | Success |
| --- | --- | --- |
| `create` | `{name, system: Option[String], model, key}` | `()` |
| `fork` | `{from, name, key}` | `()` |
| `remove` | agent name | `()` |
| `sessions` | `{after: Option[String]}` | up to 64 names |
| `submit` | `{name, key, text, offer: {generation, model}, scope}` | `Started(turn)` or `Queued` |
| `status` | agent name | `{model, made_by, scope, version, next_pos, active, waiting, last, plan}` |
| `transcript` | `{name, from, limit}` | `{entries, next_pos}` |
| `cancel` | `{name, run: Option[u64]}` | `Option[lash.Finish]` |
| `permissions` | agent name | `Catalog` |
| `consent` | `{name, choice: {app, birth, key, expected, allow}}` | `Catalog` |

A name has 1–64 lowercase letters, digits, underscores or hyphens and is unique to its
owner. A deleted agent's name is never used again: `create` and `fork` answer `Taken` for
a name that is, or was, another agent's. Every entry that changes something can be
repeated. `create`, `fork` and `submit` take a `key` the caller picks before the first
attempt. The same request under the same key is the same agent or message, and a
different request under that key returns `Conflict` or `Taken`. `remove` answers
`NotFound` once the agent is gone.

`sessions` lists shorter names first. For the next page, pass the last name as `after`.
A page with fewer than 64 names is the last. A message to a busy agent is `Queued` and
starts when the current turn ends. `status.waiting` counts such messages, and
`status.made_by` names the agent that created this one, if any. Transcript pages hold up
to 64 entries. `cancel` without a run stops whichever is running. The manager requests
just the typed entry it needs on each short-lived connection.

In Conversation, `#agent=NAME` after the page's address opens that agent. The page keeps
its own address up to date, so copy it to share a link to the open agent.

The development host issues a loopback origin for each Place. The manager
accepts a direct loopback connection only for the exact `<birth>.localhost`
address its `sessions` grant returned. It keeps the HTTP authority for Front
routing. Other addresses go through Runner's checked Place route.

### Agents working together

Every agent has these tools and can use them on all of its owner's agents.

| Tool | Effect |
| --- | --- |
| `agent_create` | Creates an agent, with optional instructions and a first message |
| `agent_send` | Sends a message and expects no answer |
| `agent_ask` | Sends a question and returns at once; the answer arrives later as a message that starts a turn |
| `agent_read` | Reads the newest part of an agent's conversation, or the part before a position |
| `agent_list` | Lists the owner's agents |
| `agent_stop` | Stops an agent's current turn and keeps the agent |
| `agent_fork` | Creates an agent with a copy of another's conversation |

An agent that another agent created is an ordinary agent. Stopping or deleting its
creator leaves it running. There is no limit on how many agents an agent creates or which
it reaches. To set one, ask an agent to change
[the rule in the manager](manager/agents.hirsel), then review and land its proposal like
any other change. No agent tool deletes an agent, and no agent reaches another user's
agents.

A turn that another agent starts has no more project access or model allowance than the
turn that asked for it. The receiving agent keeps its own model and app permissions. A
crash or lost reply never makes a second agent, message or answer.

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

A fork copies the conversation and plan as of the last finished reply, and uses the same
model. A retry with the same key finds the fork the first attempt made, even if the
original has since moved on or was removed. A fork starts without app grants or
permission to edit or spend. App receipts and grants are bound to the Store
that created them. Removing a conversation leaves proposals intact.

### App permissions

Only the `personal` owner can read or change the catalog. A `Catalog` contains the
following fields.

| Field | Meaning |
| --- | --- |
| `version` | The agent's permission version, a `u64` represented as `bigint` in the browser SDK |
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

The manager reads the [checked offers](../docs/app-tools.md) from its trusted
installation seed. The seed contains
`{origin, accounts, project, apps}`. Set `project` to `null` without
Codebase or to `{url, compiler}` with an optional compiler. Each element of `apps`
is a `{page, describe, selected}` pin. Use `[]` when no apps are installed.
The manager verifies the host's permission projection against the Runner
description and checks the owner's exact selections. Duplicate aliases, stale
selections and ambiguous tools fail startup. Hosted tool invocation remains
unavailable until the host supplies a caller-bound exchange.
The joined catalog supports 32 tools and at most 32,768 encoded
bytes. The browser and model cannot provide destinations, entry identities or
grant IDs.

### External MCP

Use the [native owner and MCP commands](../docs/agent-mcp.md) on the trusted
host. Expose only the two granted entries below. The manager independently enforces the same restriction. The operator signs a
15-minute `keld` JWT for `agent-mcp` with the agent key. The subject is the
agent's name. The manager resolves that agent on each call. Removing the agent
ends the credential's use, since its name is never given to another.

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
access choice or allowance returns `Conflict`. Turns of one agent run one at a time, in
the order their messages arrived. Only the owner can land a reviewed proposal in Surface.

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

For user connections the manager accepts Ed25519 JWTs issued by `keld` for `agent` with at most
one hour of validity and zero leeway. Operator files expire after 15 minutes.
Each browser has its own approved origin. Native callers omit Origin.
The checked-in trust files contain no usable public key.

The manager derives one reader per tenant from sealed `agents_manager_key` and
the canonical caller key. A session admits its exact opening before normal calls.
The composition lets the manager create sessions and list, fork and remove them. A
composition must state how many a host may hold, and this one says 4,096. The manager
cannot publish new session programs.

A session signs short-lived tickets with sealed `agents_session_seed` as
`keld-agents`. For an app, a 60-second ticket targets `keld-app-<app>`.
The subject binds the exact encoded app, birth, key, action, grant ID,
request ID and argument text by SHA-256. The receiving app authenticates this
tuple, enforces its key semantics and deduplicates the request ID.
To reach another agent, a session signs a ticket for the audience `agents` with its own
name as the subject. The manager checks it against `SESSION_JWKS` in
[manager trust](manager/trust.hirsel), so provision that with the public half of
`agents_session_seed`. An empty key set turns the tools above off.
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

`hirsel test --all agents/manager --frozen` checks signed audience and tenant
separation, agent names, trusted provisioning, active tool selection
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
pinned Mosaic birth and independent owner approvals for `board_read` and
`history_read`. Use the [installed reader](../tests/journey-strokes/README.md)
to check board and history pages separately from the agent. Withdraw full paint,
retain small strokes, then reopen the same stores. Verify surviving consent and
request replay, reapproval, and that a deleted agent's name is refused.
Check all cells and stroke history independently. No provider is needed.
