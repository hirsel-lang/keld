# Agents

Agents is a top-level inbox. A named agent keeps a Lash transcript, a plan and a
model in its own Store. Creating, reading and removing agents work with a
disconnected account. Hosts that support forks can also branch a conversation
without using a model. A model request needs a reviewed allowance in
[Accounts](../accounts/README.md). A project is optional.

[manager](manager/main.hirsel) owns a scoped session class. Use the
[single-user app](app.hirsel) with the operator's public keys and loopback routes
or the [Hub composition](../distribution/app.hirsel) with the manager as a child.
Both serve the same interface. Each session runs the [session program](session/main.hirsel).
Use a fresh deployment and Store for the changed enrollment and transcript contract.

The [workspace](hirsel.hcfg) pins published [Lash 2.0.0](vendor/ORIGIN.md) (`v2.0.0`, `d836328af92f`),
[Codebase](../dev/codebase/lib), [Analysis](../dev/analysis/lib) and
[Inference](../accounts/lib). Enrollment uses the `agents@1` profile and no plan
credential. The Accounts service owns the model transport.

## Calling the manager

The browser opens the manager and a read-only Accounts connection. The generated
SDK exposes the following entries in module `main`.

| Entry | Argument | Success |
| --- | --- | --- |
| `create` | `{name, system: Option[String], model}` | `{name, place}` |
| `inspect` | session name | `places.Inspection` |
| `fork` | `{from, name, expected_source, version, request_id, model}` | `{name, place, cut}` |
| `remove` | `Instance{name, expected}` | `()` |
| `sessions` | `()` | `List[String]` |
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

**New agent** accepts an optional name and instructions. The Reviewer, Planner
and Editor buttons fill editable text. Creating saves the reviewed instructions
as `Some(text)` with a 65,536-byte UTF-8 limit. Blank input selects the default
assistant. Instructions grant no tool permissions. The message field is a
separate draft that stays in the current tab. Switching agents keeps each draft
separate. Reloading discards them. **Start** sends only when both the message
and its allowance are still the ones the user reviewed.

### Forks

A fork uses the parent's model, a retained Store version from `status.version` or
`Turn.before` and a fresh 16-byte request ID. Preserve both names, model, original
birth, version and ID if a reply is lost. A retry resolves the same retained cut,
including after a parent was removed. The fork gets no permission to edit or spend
from the copied transcript. Removing a conversation leaves proposals intact.

### Project access

Only the operator's `personal` subject can submit. Choose access for every message.

| Scope | Authority |
| --- | --- |
| Chat | No project or tools |
| ReadProject | Plan, project reads and compiler questions |
| Propose | All of the above plus a new change, guarded writes and a proposal |

The operator supplies separate local service addresses. A message carries the
chosen scope and the reviewed model and generation. The manager selects the
project and Accounts routes. The session binds all fields to the submit key in
its own Store and binds the resulting access to that run. Repeating an exact
request returns its original turn. Reusing the key with a different message,
access choice or allowance returns `Conflict`. A second turn must wait for the
first to finish. Only the owner can land a reviewed proposal in Dev.

[Ask an agent](../dev/web/API.md) opens a draft with a saved change, revision and
optional byte range. The user can discard this hint. The URL fragment is cleared
once read. The handoff sends neither a credential nor an unsaved edit.

## Identity and approval

The manager accepts Ed25519 JWTs issued by `hirsel-os` for `agent` with at most
one hour of validity and zero leeway. Operator files expire after 15 minutes.
Each browser has its own approved origin. Native callers omit Origin.
The checked-in trust files contain no usable public key.

The manager derives one reader per tenant from sealed `agents_manager_key` and
the canonical caller key. A child admits its exact opening before normal calls.
Hub delegation permits Ensure, List, Fork and Remove at depth one, with eight
children in the class. The manager cannot publish new session programs.

A session signs short-lived tickets with sealed `agents_session_seed` as
`hirsel-agents`. Its subject uses 40 lowercase hex digits derived from its Store ID.
Codebase accepts a 60-second `reader:` or `agent:` ticket for that project role.
The compiler accepts a separate 60-second ticket for queries. Accounts accepts a
120-second ticket for a single model request against an exact offer. Only Accounts
can hold a provider key. Its ledger reserves a request before contacting the
provider and rejects a repeated attempt. A failed reply never triggers a second
charge automatically. See [installation](../README.md#install-hirsel-dev).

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

  Reads may run up to three times. Compiler queries may run twice. Writes run once. Project operations require the current Store and run. A query covers at most 4,096 tree entries, 240 KiB of source input, 128 result rows and a 64 KiB encoded answer. Larger inputs require the [standalone compiler](../dev/analysis/API.md).

## Tests

`hirsel test agents/session --frozen` exercises a scripted Lash turn against a
real loopback Codebase. The tests check exact edited bytes, authorship, plan,
proposal, replay, changed intent, concurrent and stranger refusals, workspace
coverage and the absence of inherited authority on a fork. The fixture has a
1.5 GiB root limit. It does not contact a model.

The [installed authoring exercise](../tests/author.py) stages the
[authoring law](../tests/author.hirsel) with a read-only fixture of two service
URLs. A separate Secret grant supplies the session signing seed to the native
test. The test asks the compiler about each edited workspace and proposes the
two-file change. An independent reader verifies the proposed bytes, unchanged
head and Store-specific author. The owner reviews the same author and revision
in a browser before landing.

To offer **Fork**, the class must allow copying and the Catalog tenant must
have a fork allocation. Check the tenant with `hirsel host quota get TENANT` on
the selected operator context. In a development app the tenant is the root
member name, such as `manager` in the standalone app. The allocation includes
a worker count, capture and reseal byte limits and both per-job byte limits.
An operator replacing a quota must preserve the tenant's other limits.
A missing allocation can leave a request busy even with an approved class.

Only set `forkReady` to `true` in the installation receipt or the personal
Agents profile after a real branch has opened on that host. This controls the
view. The manager and the host still check each request. When a fork is busy,
keep its request ID, parent, version, destination and model for any retry.
A busy response alone gives no evidence that the branch exists.

The [installed lifecycle test](../tests/agent.py) uses a real session class without
sending a model request. Set `OS_STATE` to the private Dev installation and
`HUB_URL` to its loopback endpoint. Run each command against a separate boot
of the same Hub, with the same state and port.

```sh
python3 -B tests/agent.py --park-fork "$OS_STATE/pending-fork.json"
# Restart the Hub before continuing.
python3 -B tests/agent.py --recover-fork "$OS_STATE/pending-fork.json"
```

The first invocation discards a successful fork response before the caller can
read it. Refusals stay visible and fail the exercise.
A second connection confirms the new birth. The file records the request, an
independent observation, the delivery version and a hash of the discarded result.
After restart the test removes the parent before retrying. It checks the
complete result, including the exact cut, then reuses the parent name and checks
that the original request still identifies the same fork. Use a fresh file for
each new exercise.

Use the [browser check](../tests/roundtrip.py) with `--action review` for the
proposal, or `--action sessions` to fork and remove a test branch through the
separate Agents view. The optional [provider check](../tests/provider.py)
requires explicit consent and sends only a synthetic chat question.
