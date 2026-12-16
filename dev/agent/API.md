# Dev agent

The [Dev composition](../distribution/app.hirsel) pins two packages built on Lash.

- `manager/` (`local/dev_agent_manager`) serves authenticated callers. It receives a scoped grant from the Hub and relays turns, reads and cancellation to the tenant's session Places.
- `session/` (`local/dev_agent_session`) runs one Lash session. Its own Store holds the transcript, runs, effects and plan.

The harness is Hirsel's Lash library at revision `c666fd1ba7e9`, vendored as a pinned
package archive ([vendor/ORIGIN.md](vendor/ORIGIN.md)). The session's tools use the packed libraries from [Codebase](../codebase/lib)
and [Analysis](../analysis/lib). The [workspace](hirsel.hcfg) pins all three archives. The manager and session build from this directory without
a checkout of the Codebase service or the Lash repository.

Use this version with a new Store and a fresh deployment directory. The enrollment
and transcript formats changed. Keep existing sessions on their original installation.
The manager selects `dev@2` and leaves `ClassSessionSeed.plan` empty. The session
uses a single prepared backend. Offline tests supply a scripted backend instead.

## Calling the manager

The manager serves typed Granted entries on its wire. A caller presents a bearer JWT
(below); every entry acts for that caller only.

| Entry | Argument | Answer |
| --- | --- | --- |
| `main/create` | `Create{name: String, system: Option[String]}` | `Result[Opened, Failure]` |
| `main/inspect` | `String` (session name) | `Result[places.Inspection, Failure]` |
| `main/fork` | `Fork{from: String, name: String, expected_source: places.PlaceKey, version: u64, request_id: Bytes}` | `Result[Branch, Failure]` |
| `main/remove` | `Instance{name: String, expected: places.PlaceKey}` | `Result[(), Failure]` |
| `main/sessions` | `()` | `Result[List[String], Failure]` |
| `main/submit` | `Say{session: Instance, client_key: String, text: String}` | `Result[dev.Turn, Failure]` |
| `main/attach` | `Attach{session: Instance, access: dev.Access}` | `Result[(), Failure]` |
| `main/status` | `Instance` | `Result[dev.Status, Failure]` |
| `main/transcript` | `Read{session: Instance, from: u64, limit: u64}` | `Result[dev.Page, Failure]` |
| `main/cancel` | `Cancel{session: Instance, run: u64}` | `Result[lash.Finish, Failure]` |

`Failure` is `Unauthorized | NotFound | Conflict | Busy | TooLarge | InDoubt | Invalid(String) |
Unavailable(String)`.

- **Names.** A session name is 1–64 bytes of `[a-z0-9_-]`. Names are per caller: two
  callers may each own a session called `main`, and neither can see or reach the other's.
- **create** births a session Place and opens it. Retrying the same create answers the
  same session. `system` replaces the default system prompt.
- **inspect** returns the current birth and activation within the caller's grant.
- **fork** takes the source birth from inspection and a Store version from `Status.version` or `Turn.before`. The latter selects the point before that turn. Supply a fresh 16-byte request ID. The manager resolves a retained cut and passes that exact cut into the fork. The receipt contains the new session name, birth and cut. On an uncertain reply keep the original ID, birth, version and both names. A replacement parent cannot satisfy the old request.
- **remove** is guarded by birth. An absent session succeeds. A replacement with the same name is protected.
- **sessions** answers the names of all of the caller's sessions.
The manager requires the expected birth for each relay, including status and
transcript reads. Use the same `Instance` for attaching project access, sending
a message and following it. If the name now belongs to another birth the relay
returns `Conflict` before connecting to the child.

- **submit** starts a turn. `client_key` makes it idempotent: a retry with the same key
  and the same `text` answers the first `Turn{run, before, user_pos}` and starts nothing.
  The same key with different text answers `Conflict`. A second turn while one is
  running answers `Conflict`. Without project access attached in this Store, the
  session asks the model for a plain answer with an empty tool list. This includes
  a newly forked session that has a copy of the previous Store's access record.
- **attach** gives a session its Codebase access, `Access{url: String, token: Bytes, compiler: Option[Analyzer]}`. Supply
  the Codebase's loopback `ws://HOST:PORT/hirsel` URL (at most 512 bytes) and the agent's
  Codebase JWT (1 to 8192 bytes). The session's network grants reach only loopback
  addresses for the Codebase. The session preserves the birth host in the HTTP upgrade. Attaching again replaces the credential, so attach a fresh token
  before the current one expires. Optional `Analyzer` access is described below. The session records the access with the identity of
  its own Store. A fork and any later session born under a reused name open a new
  Store, so a copied access row never grants anything there. Attach to every session
  you create or fork before its first turn that needs the Codebase.
- **status** answers `Status{version, next_pos, active: Option[u64], last:
  Option[(u64, lash.Phase)], plan: List[dev.Step]}`.
- **transcript** answers up to `limit` (at most 64) transcript entries starting at
  position `from`, as `Page{entries: List[(u64, lash.Entry)], next_pos}`. Poll from the
  last position you hold to follow a turn; the turn is done when `status.active` is `None`.
- **cancel** stops run `run` and answers how it finished.

From another Hirsel package, depend on `manager` by Path and call the entries with
`runner.client.call(mut c, manager.main.create_entry(), …)` (callee functions
`create_entry`, `inspect_entry`, `fork_entry`, `remove_entry`, `sessions_entry`, `submit_entry`,
`attach_entry`, `status_entry`, `transcript_entry`, `cancel_entry`). From an MCP client, run
`hirsel mcp --url ws://ADDR/hirsel --credential-env AGENT_JWT_HEX --allow main/create …`
with one `--allow` per entry.

## Credentials

**Callers.** The manager verifies EdDSA JWTs: issuer `hirsel-os`, audience `agent`,
lifetime at most 3600 s, signed by a key in `manager/trust.hirsel`'s `ISSUER_JWKS`. The
checked-in key set is empty, so an undeployed manager refuses every caller; the operator
writes the public JWK Set into the deployed copy. Native clients, which send no
`Origin`, are admitted. A browser must match the exact desktop origin supplied in
the service birth seed. An empty seed admits native callers only. The caller is
`Caller(issuer: 2, subject: sub)`, and its `runner.caller_key` bytes are its tenant.
`--credential-env` takes the token hex-encoded.

**Sessions.** A session Place admits exactly one reader, fixed in its seed at birth. The
manager derives that reader per tenant: `cred = HMAC-SHA256(manager_key,
"hirsel-os/dev-agent/reader/1\n" ‖ tenant)[0..16]`, reader
`lash.gateway.local_identity(cred)`. It opens a new session with `Bearer init.` ‖
`bearer_token(cred)`, which the session accepts only for the opening transaction of the
exact enrollment the launcher attested, and calls it afterwards with `Bearer ` ‖
`bearer_token(cred)`. Forks keep the tenant's reader, so a fork is readable by the same
caller and by no one else. `manager_key` is the sealed secret `dev_agent_manager_key`
(policy `mac`).

**Codebase.** The agent's Codebase credential is the `Access.token` the caller
attaches. The session presents it as the bearer on its own Codebase wire connection, so
the Codebase sees the token's subject as the author of every change. The token never
enters the model's context or the transcript.

**Compiler.** An optional `Analyzer` contains a separate loopback URL, an `agent:dev` JWT for the compiler audience and a list of workspaces. Each workspace supplies the project-relative directory (`.` at the root), lock file digest, member directories and non-toolchain library roots. A changed lock requires a fresh attachment. A fork drops access to both services. The compiler key cannot install packages. The agent application has no Compiler grant.

**Manager as a child.** The Hub delegates Ensure, List, Fork and Remove at depth one. The manager can create up to eight sessions. It cannot publish a replacement session program, manage applications or pass the class on. Sessions have their own process and provider binding.

**Model.** Every session asks OpenRouter for `deepseek/deepseek-v4.1-flash-1214` over TLS
to `openrouter.ai:443`. The key is the sealed secret `dev_agent_openrouter_key`, policy
`tls_send(openrouter.ai)`: the session can send it only inside a TLS connection to that
host and never reads it. A session resolves the provider address only when sending a model request. Creating or forking a session needs no provider traffic.

## Installation

Use `./run --state PRIVATE prepare --dev` at the repository root. The private deployment includes the Hub, the manager, sessions and the analysis service. Only issuer public keys are written into the programs. Pass the directory printed by preparation to `hirsel secret init --app DIR` before the first launch. Provision the manager MAC key and provider secret with `hirsel secret set NAME --app DIR` while Dev is stopped. See the [installation steps](../../README.md#install-hirsel-dev). Review each pinned class before startup. After the Hub is serving, `./run --state PRIVATE setup --dev --url HUB_URL` installs the desktop and Codebase, then provisions the two pinned services. A new desktop birth requires a new browser binding.

## Agent tools

- `update_plan` (Inside): replaces the session's plan with
  `{"steps":[{"text": "...", "status": "Pending"|"Active"|"Done"}]}` (at most 32 steps,
  512 bytes each). The plan is rendered into the system prompt before every request and
  answered by `status`.

- Codebase tools (Outside effects over the attached Codebase wire):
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

  Reads may run up to three times. Compiler queries may run twice. Writes run once. Project operations require access attached to the session's own Store. A query covers at most 4,096 tree entries, 240 KiB of source input, 128 result rows and a 64 KiB encoded answer. Larger inputs require the [standalone compiler](../analysis/API.md).

## Tests

`hirsel test` for the session runs one deterministic tool round against a real Codebase
Place over loopback. A scripted model, defined only in the test sources, plans, reads the
landed file, opens a change, rewrites the file and proposes it with the `agent:dev`
credential the test attached. The test checks the following against values written by
hand:

- the proposed change and its tree;
- the stored plan;
- the finished run and the final answer;
- a same-key retry answers the same turn, and changed text under that key is refused;
- a second turn and a stranger's turn and attach are refused;
- a copied access row grants nothing in another Store
- the compiler tool captures the same bytes from an immutable change and rejects missing or changed lock inputs.

A separate law covers workspace boundaries, nested members, UTF-8 paths, definition offsets and attachment policy.

The session laws use a scripted model. The Codebase fixture needs a test root limit of 1.5 GiB.

The [installed authoring exercise](../../tests/author.py) stages the complete
[authoring scenario](../../tests/author.hirsel) in a private copy of the session
package. It shares the ordinary [test driver](session/driver.hirsel), test name,
manifest and seed. The test receives short-lived agent access through a private
read-only directory passed as `--fixture credentials=DIR`. The operator deletes
the fixture after the run. A separate reader checks the proposed tree against
the expected bytes and confirms that the main head stayed fixed.

The [installed lifecycle test](../../tests/agent.py) uses a real session class without
sending a model request. Set `OS_STATE` to the private Dev installation and
`HUB_URL` to its loopback endpoint. Run each command against a separate boot
of the same Hub, with the same state and port.

```sh
python3 -B tests/agent.py --park-fork "$OS_STATE/pending-fork.json"
# Restart the Hub before continuing.
python3 -B tests/agent.py --recover-fork "$OS_STATE/pending-fork.json"
```

The first invocation discards the fork response before the caller can read it.
A second connection confirms the new birth. The file records the request, an
independent observation, the delivery version and a hash of the discarded result.
After restart the test removes the parent before retrying. It checks the
complete result, including the exact cut, then reuses the parent name and checks
that the original request still identifies the same fork. Use a fresh file for
each new exercise.

The separate [authoring exercise](../../tests/author.py) runs the same tools against independent
Codebase and compiler Places. It needs a private installation state, a matching source
export that predates the two example tests, and an empty output path. A test-only
session proposes two laws and checks the edited workspaces with the compiler.
The exercise verifies that the project head has stayed put and exports the proposal.
Run its tests before using the [browser review](../../tests/roundtrip.py) with
`--action review`. The review checks the author and exact proposal before landing,
then compares the resulting export and file modes with an independent expectation.
The optional [provider check](../../tests/provider.py) is separate and sends no project.
