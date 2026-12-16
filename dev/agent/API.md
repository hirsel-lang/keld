# Dev agent

A coding agent built on the Lash harness. Two packages, installed together by
`app.hirsel` or separately:

- `manager/` (`local/dev-agent-manager`) is the Place callers talk to. It owns the
  `sessions` Place class, scopes every session to the authenticated caller, and relays
  turns, reads and cancellation to the session Places.
- `session/` (`local/dev-agent-session`) is the class template. Each child Place is one
  Lash session: its own Store holds the transcript, runs, effects and the agent's plan.

The harness is Hirsel's Lash library at revision `5ba0e7431107`, vendored as a pinned
package archive ([vendor/ORIGIN.md](vendor/ORIGIN.md)). The session's Codebase tools
depend on the library packed from [Codebase](../codebase/lib). The [workspace](hirsel.hcfg)
pins both archives. The manager and session build from this directory without
a checkout of the Codebase service or the Lash repository.

## Calling the manager

The manager serves typed Granted entries on its wire. A caller presents a bearer JWT
(below); every entry acts for that caller only.

| Entry | Argument | Answer |
| --- | --- | --- |
| `main/create` | `Create{name: String, system: Option[String]}` | `Result[Opened, Failure]` |
| `main/fork` | `Fork{from: String, name: String, version: u64}` | `Result[Opened, Failure]` |
| `main/remove` | `String` (session name) | `Result[(), Failure]` |
| `main/sessions` | `()` | `Result[List[String], Failure]` |
| `main/submit` | `Say{session: String, client_key: String, text: String}` | `Result[dev.Turn, Failure]` |
| `main/attach` | `Attach{session: String, access: dev.Access}` | `Result[(), Failure]` |
| `main/status` | `String` (session name) | `Result[dev.Status, Failure]` |
| `main/transcript` | `Read{session: String, from: u64, limit: u64}` | `Result[dev.Page, Failure]` |
| `main/cancel` | `Cancel{session: String, run: u64}` | `Result[lash.Finish, Failure]` |

`Failure` is `Unauthorized | NotFound | Conflict | Busy | TooLarge | Invalid(String) |
Unavailable(String)`.

- **Names.** A session name is 1–64 bytes of `[a-z0-9_-]`. Names are per caller: two
  callers may each own a session called `main`, and neither can see or reach the other's.
- **create** births a session Place and opens it. Retrying the same create answers the
  same session. `system` replaces the default system prompt.
- **fork** births `name` from session `from` at Store version `version`: the child starts
  with the parent's transcript, plan and history up to that version. Take `version` from
  `Status.version` (fork the session as it is now) or from `Turn.before` (fork from just
  before that turn). The manager checks that the child's cut is the cut it resolved for
  `version`; a child cut at any other boundary is removed and the fork answers `Conflict`.
  A parent with a turn in progress answers `Busy` until it settles.
- **sessions** answers the names of all of the caller's sessions.
- **submit** starts a turn. `client_key` makes it idempotent: a retry with the same key
  and the same `text` answers the first `Turn{run, before, user_pos}` and starts nothing.
  The same key with different text answers `Conflict`. A second turn while one is
  running answers `Conflict`.
- **attach** gives a session its Codebase access, `Access{url: String, token: Bytes}`:
  the Codebase's `ws://` or `wss://` wire URL (at most 512 bytes) and the agent's
  Codebase JWT (1 to 8192 bytes). The session's network grants reach only loopback
  addresses for the Codebase. Attaching again replaces it, so attach a fresh token
  before the current one expires. The session records the access with the identity of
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
`create_entry`, `fork_entry`, `remove_entry`, `sessions_entry`, `submit_entry`,
`attach_entry`, `status_entry`, `transcript_entry`, `cancel_entry`). From an MCP client, run
`hirsel mcp --url ws://ADDR/hirsel --credential-env AGENT_JWT_HEX --allow main/create …`
with one `--allow` per entry.

## Credentials

**Callers.** The manager verifies EdDSA JWTs: issuer `hirsel-os`, audience `agent`,
lifetime at most 3600 s, signed by a key in `manager/trust.hirsel`'s `ISSUER_JWKS`. The
checked-in key set is empty, so an undeployed manager refuses every caller; the operator
writes the public JWK Set into the deployed copy. Native clients, which send no
`Origin`, are admitted. A browser is admitted only from an exact origin listed in
`trust.trusted_origins()`, which is empty in the checked-in copy. The caller is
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

**Manager as a child.** The manager's `sessions: places.Places` parameter is the
`sessions` class grant. Installed under another app, it receives that grant from its
parent's delegation. Installed by `app.hirsel`, it receives the class that file
declares.

**Model.** Every session asks OpenRouter for `deepseek/deepseek-v4.1-flash-1214` over TLS
to `openrouter.ai:443`. The key is the sealed secret `dev_agent_openrouter_key`, policy
`tls_send(openrouter.ai)`: the session can send it only inside a TLS connection to that
host and never reads it.

## Local launch

Run from the workspace that holds the session, the manager and the Codebase library:

```sh
head -c 32 /dev/urandom | hirsel secret set dev_agent_manager_key
hirsel secret set dev_agent_openrouter_key < "$OPENROUTER_KEY_FILE"
hirsel secret status --manifest agent/manager/hirsel.hcfg
hirsel secret status --manifest agent/session/hirsel.hcfg
hirsel dev . --json                       # prints the class approval digest
hirsel dev . --json --approve-classes DIGEST
```

Pass `--platform-host "$HIRSEL_PLACE_TEST_HOST/platform_main"` when running against the
local Places host. `hirsel dev stop .` stops both. The session Places are started by the
manager's class, never by hand.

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

  Reads may run up to three times. Writes run once. Every tool answers
  `no codebase is attached to this session` until the caller attaches access in this
  session's own Store.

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
- a copied access row grants nothing in another Store.

No test reaches OpenRouter. The Codebase fixture needs a test root limit of 1.5 GiB.
