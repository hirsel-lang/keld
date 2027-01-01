# Agents

Agents is a standalone service. The Keld App does not launch a manager or
provision its credentials. The [Conversation page](../web/pages/conversation/app.js)
speaks the manager protocol, but its Hub sign-in cannot open a standalone
manager. A native client needs a separate [signed credential](../owner/README.md#issue-one-credential).

The [manager](manager/main.hirsel) creates one Place per agent. A name identifies
one agent within its owner's account. The [session](session/main.hirsel) keeps
a Lash transcript, a plan, a model and app permissions in its own Store.
The owner's other agents and external MCP clients use the same name.
Creating, reading and removing agents work with a disconnected account.
Model requests need a reviewed allowance in [Accounts](../accounts/README.md).

The [workspace](../hirsel.hdata) pins [Lash 2](../vendor/README.md#lash),
[Codebase](../dev/codebase/lib), [Analysis](../dev/analysis/lib) and
[Inference](../accounts/lib). Enrollment uses the `agents@1` profile and no plan
credential. Accounts owns the model transport. A ChatGPT model ID from
[Accounts](../accounts/README.md#chatgpt-plan-service) enrolls the reader,
registration and model with Lash. Status and forks retain the full ID.
The session sends only a bound request to Accounts. A new message with the
resumed offer releases a stopped queue. Queued work keeps its original offer.

## Calling the manager

These Wire entries are in module `main`.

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

The manager opens a checked Runner route to each session using its
`sessions` grant and the reach returned by Lash.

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

### Instructions

Supply `Some(text)` with up to 65,536 UTF-8 bytes for the system instructions.
Use `None` for the default assistant. Instructions grant no tool permissions.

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
| `version` | An opaque `u64` covering the agent's grants and the installed offers, including their routes |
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
deactivates the entire key. An unrelated key stays usable.
Revoke the old key before approving its replacement. Revocation prevents future
dispatch under that grant. An in-flight action may already have reached the app.

### Provisioning

The manager reads the [checked offers](offers/offers.hirsel) from its trusted
installation seed. The seed contains
`{origin, accounts, project, apps}`. Set `project` to `null` without
Codebase or to `{url, compiler}` with an optional compiler. Use a distinct
`ws://<birth>.localhost:<port>/hirsel` address for each service. The session
connects to the IPv4 loopback front and sends the service name as the HTTP
authority. The manager derives its own address from the Accounts address and
its birth, so run them on the same host. Each element of `apps`
is a `{page, describe, selected}` pin. Use `[]` when no apps are installed.
The manager checks the host's listed permissions against the Runner
description and the owner's exact selections. Duplicate aliases, stale
selections and ambiguous tools fail startup. The [session](session/apps.hirsel)
checks the active grant before and after the [hosted exchange](offers/hosted.hirsel).
Without a serving session, dispatch is refused.
The joined catalog supports 32 tools and at most 32,768 encoded
bytes. Clients and models cannot provide destinations, entry identities or
grant IDs.

### External MCP

Use the [native owner and MCP commands](../owner/README.md#issue-one-credential) on the trusted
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
Conversation defaults to `Chat` for each new message. A retry preserves the
original scope, text, key and model offer. The optional scope in `status`
describes the most recent run in that Store. It grants no access to the next run.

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
the order their messages arrived. An agent can propose a change. Only a project owner can land one.
Review the change, proposal and target again in [Codebase](../dev/codebase/API.md#native-codebase-cli)
before landing.

## Identity and approval

For user connections the manager accepts Ed25519 JWTs issued by `keld` for `agent` with at most
one hour of validity and zero leeway. Operator files expire after 15 minutes.
Set the exact browser origin in the service seed. Leave it empty for native clients only.
The checked-in trust files contain no usable public key.

The manager derives one reader per tenant from sealed `agents_manager_key` and
the canonical caller key. A session admits its exact opening before normal calls.
A deployment needs a sessions grant with an explicit capacity and permission
to create, find, list, fork and remove sessions.

A session signs short-lived tickets with sealed `agents_session_seed` as
`keld-agents`.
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
charge automatically.

## Agent tools

- *update_plan* records an optional explanation and a list of steps in Lash.
  Each step has text in *step* and a status of pending, in_progress or completed.
  The status endpoint keeps the Pending, Active and Done representation. No plan section enters the prompt.

- Codebase tools for a permitted project turn:
  - `read_head{target}` answers `REV:GEN` for a target such as `main`.
  - `read_tree{rev, after}` lists one page of a revision's paths. Pass the last path as
    `after` for the next page.
  - `read_file{rev, path, start?, end?}` answers one file's text or a 1-based inclusive range. Large responses indicate the next line.
  - `read_change{name}` answers a change's target, base, tip and state.
  - `open_change{name, target}` opens a change and answers its starting tip.
  - *apply_patch* takes a single patch string and applies exact hunks to the agent's open change.
    A patch can add, update, move and delete files in one guarded write. If the observed tip
    moved or any hunk fails, nothing is saved. Read the change and its files before trying again.
  - `propose{change, expected}` proposes the change for the owner to land and answers
    the proposal id.

  - `workspace_query{rev, workspace, operation, symbol?, path?, offset?, transitive?}` submits the exact files of one saved workspace to the compiler. Choose `diagnostics`, `references`, `dependents`, `authority` or `definition`. Definition takes a workspace-relative path and a zero-based byte offset. The three symbol queries take a name. Inspect the returned coverage, diagnostics and dropped counts before inferring absence.

  Reads may run up to three times. Compiler queries may run twice. Writes run once. Project operations require the current Store and run. A query covers at most 4,096 tree entries, 1.5 MiB of source input, 128 result rows and a 64 KiB encoded answer. Larger inputs require the [standalone compiler](../dev/analysis/API.md).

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
saved tip in the root workspace before proposing. It checks Hub, Codebase and
Mosaic, the row count from the saved lock, distinct coverage rows and absence of
dropped or reported diagnostics. This includes test sources without executing
the tests. It submits a real proposal. Check the original
head, author and exact proposed bytes before owner review.
