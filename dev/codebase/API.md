# Codebase Place API

Codebase runs as an optional Hirsel Place under the Hub's `apps` class.
[Standalone Codebase](https://github.com/hirsel-lang/codebase/tree/7ba984bfa252b17e4be1ed7557c76b81280a24da/core)
owns content, immutable editions, changes, guarded writes, proposals, conflicts
and landing. The Place authenticates callers and enforces project access and
review policy in the same Store transaction. Web clients,
`hirsel call`, `hirsel mcp` and a Lash agent all use the same typed Runner entries
below. Nothing here parses or compiles source. The [analysis service](../analysis/API.md) answers compiler queries about those
immutable revisions.

## Packages

The repository workspace has four members under `dev/codebase`.

| Member | Package | Role |
|---|---|---|
| `lib/` | `hirsel.ai/codebase@1` | Runner entries, project access and subscriptions over the pinned `hirsel.ai/codebase@0` library. |
| `place/` | `local/codebase_place` | The published Place: hosted serving, bind, verifier and `trust.hirsel`. Its laws need only `Clock` and `Random`. |
| `served/` | `local/codebase_served` | Loopback transport laws on a temporary disk Store (needs `Net` and `Fs`). Never published. |
| `cli/` | `local/codebase_cli` | Native client for snapshots and guarded operations. Its offline laws need only a scratch directory. |

Select `dev/codebase/place` for publication. The Hub's gate admits it because its tests take no
`Net`; the transport laws live only in `served/`.

## Objects

Each Place is an access boundary. Each target has its own Codebase project
and a target of the same name. The Place keeps the Store-wide read handle
inside its entry bodies. Its tables hold upload cursors, indexes from public
digests and guards to native roots and refs, and the four public subscription
views. File bytes and directory nodes live only in Codebase.

| Object | Key | Value | Mutability |
|---|---|---|---|
| Part | `Part{file: Digest, index: u64}` | Range of a sealed Codebase blob | Fixed once sealed |
| File | `sha256(content)` | Codebase blob, queried as `FileRec{size}` | Immutable |
| Revision | tree digest (below) | Codebase directory root, listed in pages | Immutable |
| Target | name, e.g. `main` | head `Ref` | Moved only by `land` |
| Change | name | `Change{target, base, tip, state, author}` | Moved only by guarded `write`, `propose`, `land` |
| Proposal | Codebase proposal ID | frozen `{edition, root, change, target, base, tip, proposer}`, `state`, `lander` | `Pending` until `Superseded` or `Accepted(head)` |
| Conflict | Codebase conflict ID | a losing write and the durable tree it produced | Retained, never deleted |

`Digest` is 32 bytes (hex in JSON). `Ref{rev: Digest, generation: u64}` names a
revision together with the number of times its owner moved. Equal bytes reached
again after a move have a different generation, so a guard on a `Ref` detects it.

A file is uploaded in consecutive parts of 16 384 bytes. Part `i` holds bytes
`[16384·i, min(16384·(i+1), size))`. An empty file has no parts. A file holds at
most 16 MiB. Part zero begins or restarts an upload. Sealing verifies size
and SHA-256 before attaching the staged chunks. Range reads touch only the
requested chunks.

A revision is a list of entries sorted strictly by the UTF-8 bytes of `path`:

```text
Entry{path: String, kind: Regular | Executable | Symlink, file: Digest, size: u64}
```

A path is 1 to 1024 bytes of UTF-8, relative, with components separated by `/`.
It has no empty, `.` or `..` component and no NUL byte. No entry is a directory
prefix of another (`a` and `a/b` cannot coexist). A symlink's file is its target,
1 to 4096 bytes without NUL. Directories are implicit, so an empty directory is not
recorded. A tree's paths plus 64 bytes per entry total at most 1 MiB.

The **tree digest** is `sha256` over the ASCII line `hirsel-os/codebase/tree/1\n`
followed, for each entry in order, by the path bytes, one `0x00`, one kind byte
(`f` Regular, `x` Executable, `l` Symlink) and the 32 digest bytes of its file.
Clients compute it offline to check that a save or export holds exactly their tree.
The empty tree is
`f2d713378755574141937f258ca83888196d54889ed12358a1f29c126c46bf53`.

The public tree digest covers this flat listing. A proposal's `root` is the
native directory digest and `edition` identifies the exact saved version.
The browser binding's `proposal(id)` reads both. Equal content can recur in
different editions, each requiring its own review.

## Credentials

Every session binds an EdDSA JWT with `jwtbind`: issuer `keld`, audience
`codebase`, `exp` required, at most one hour of life, no clock leeway. The public
key set is the constant `ISSUER_JWKS` in `place/trust.hirsel`. The checked-in set is
empty, so a Place built from this tree refuses to serve. The operator writes the
deployment's Ed25519 public JWK Set into the disposable workspace copy before
publishing. The signing key stays outside every
workspace and child. The subject decides the role:

| Subject | Role | May |
|---|---|---|
| `owner` | Owner | read, upload, `create_target`, `open_change`, `write` and `propose` on any change, `land` |
| `agent:NAME` (1 to 58 bytes of NAME) | Agent | read, upload, `open_change`, `write` and `propose` on changes it opened |
| `reader:NAME` | Reader | read |

Any other subject, issuer or audience is refused at bind, before any entry runs.
Agents never land. Each entry checks the role again, so a refusal commits nothing.

The session issuer `keld-agents` has its own public verifier. Session subjects
are `agent:` or `reader:` followed by 40 lowercase hex digits derived from the
session Store. Codebase reserves both forms for this issuer and rejects them
under the operator issuer. Each agent can write only changes it opened.
A fork has a different Store and receives a new subject. The session signs a
60-second project ticket for each permitted connection. Dev passes no bearer
credential to Agents.

The stock Hirsel commands take hex JWT bytes through `--credential-env VAR`.
The [Codebase CLI](#native-codebase-cli) reads a compact JWT on private standard input.

Native clients (MCP, `hirsel call`, the Lash agent) send no `Origin` and are
admitted. A browser is admitted only from an exact origin listed in
`trusted_origins()` in `place/trust.hirsel`, which the operator sets with the key set to
the Dev UI's own origin. The checked-in list is empty: no browser origin.

## Writes

All writes use `transact_recovered`. Retrying the same stream position returns
the committed reply. On a new stream, read the target or change before retrying
creation. Files are content-addressed. Codebase replays the same author's
identical `write` by request key while the change remains editable. A repeated
`propose` of an unchanged proposed tip returns the same ID. A repeated `land`
with the original target, proposal and exact predecessor returns the accepted
head while it still holds. Changing
the predecessor on an accepted proposal returns `Stale`. The
[restart law](lib/laws.hirsel) reopens after proposal and again after the
unacknowledged owner commit, then verifies the head advanced once.

An `Error` reply commits nothing. `CodebaseError` is
`Forbidden | Invalid(String) | Missing(String) | Exists | Moved(Ref) | Stale | TooLarge | Store`.

| Entry | Argument | Result |
|---|---|---|
| `codebase/put_parts` | `PutParts{parts: List[PartBytes{file, index, chunk}]}`, 1 to 8 parts, 128 KiB in all | `()`. A part of an already sealed file is ignored |
| `codebase/put_file` | `FileSpec{digest, size}` | `Digest`, once every part has its exact size and the parts hash to `digest` |
| `codebase/create_target` | `NewTarget{name}` (1 to 128 bytes, no control characters) | `Ref` of the empty tree at generation 0. Owner only. `Exists` if present |
| `codebase/open_change` | `OpenChange{name, target}` | `Ref`. Base and tip are the target's current head |
| `codebase/write` | `Write{change, expected: Ref, onto: Option[Ref], edits: List[Edit]}`, at most 256 edits | `Saved(Ref)` or `Competing(ConflictRef{id, current, tree})` |
| `codebase/propose` | `Propose{change, expected: Ref}` | proposal id `u64`. `Moved(tip)` if the tip is not `expected` |
| `codebase/land` | `Land{target, expected: Ref, proposal: u64}` | new head `Ref`. Owner only |

`Edit` is `Put(path, kind, file)` or `Delete(path)`. A `Put` adds or replaces a path
with a sealed file. A `Delete` names a path that exists. At most one edit per path.

### Guarded write

`write` first builds the tree it was asked for:

- with `onto: None`, it applies `edits` to `expected.rev`;
- with `onto: Some(h)`, it applies `edits` to `h.rev`, the target head the writer
  rebased onto. The edits are then the change's whole difference from `h`.

If the change's tip equals `expected` and, with `onto`, the target head equals `h`,
the tree is stored, the change's tip becomes `Ref{tree, expected.generation + 1}`
and, with `onto`, its base becomes `h`. Otherwise the Place stores the tree, records
a Conflict naming the writer, the expected and current tip, `onto`, the current head
and the tree, and returns `Competing` with the conflict id and current tip. The
losing writer reads the winner, merges, and writes again against the current tip.
Its own tree stays readable by digest.

A write to a proposed change returns it to `Open` and marks its proposal
`Superseded`, so a later edit cannot enter an earlier review. A merged change
refuses writes with `Stale`.

### Proposal and landing

`propose` freezes the change's `base` and `tip` after checking the tip still equals
`expected`. Codebase records its edition, root and observed target. Keld marks
the public review superseded when its author saves again. The original
Codebase proposal stays readable.

`land` is the only way a target moves. It requires the Owner role and checks, in
one transaction:

1. the proposal exists, names this target and is `Pending` (a `Superseded`
   proposal is `Stale`);
2. the target's head equals `expected` exactly (revision and generation), else
   `Moved(current head)`;
3. the current change still names the frozen edition and its base and the
   proposal's observation match the current target. The owner passes that
   exact native reference to Codebase for the guarded landing.

Then the head becomes `Ref{proposal tip, head generation + 1}`, the proposal
becomes `Accepted(head)` with the lander's subject, and the change `Merged(id)`.
When the target moved after a proposal, the writer rebases with
`write(..., onto: Some(current head), edits)`, proposes again and the owner lands
that.

No entry accepts a verdict, signature or check result from its caller. Agents
author and propose. Only the Owner credential lands. Dev shows diagnostics for
the saved revision. Codebase has no authenticated receipt for execution of the
proposal's tests. Landing changes the target in Codebase only.

The [power cut test](lib/race.hirsel) exercises all six orders of two owner
approvals and a concurrent save of identical bytes on the first change. It
reopens the Store on a simulated disk after each durable transaction and
retries both approvals. A superseded proposal cannot win even when the file
digest is unchanged. The other proposal can still land.

## Reads

Reads are `query_as` views. Point reads answer `Lookup[T]`:
`Found(T) | Absent | Denied | Unreadable`. An absent key is still read, so a
subscriber sees it appear.

| Entry | Argument | Value |
|---|---|---|
| `codebase/read_head` | target name | `Lookup[Ref]` |
| `codebase/read_change` | change name | `Lookup[Change]` |
| `codebase/read_proposal` | id | `Lookup[Proposal]` |
| `codebase/read_conflict` | id | `Lookup[Conflict]` |
| `codebase/read_tree` | `Page{rev, after: Option[String]}` | `Lookup[Listing{entries, next: Option[String]}]`, at most 12 KiB of entries; pass `next` as `after` |
| `codebase/read_file` | digest | `Lookup[FileRec]` |
| `codebase/read_part` | `Part{file, index}` | `Lookup[Bytes]`, only for sealed files |
| `codebase/heads`, `codebase/changes`, `codebase/proposals`, `codebase/conflicts` | `()` | `Allowed`, with the table as covered rows for subscribers such as the Dev UI |

## Using it from Hirsel (the Lash agent)

Bind the library and call the entries with `runner.client`. The library exposes
types and callees only; `Tables` is opaque and no table handle or transaction body
is public.

```hdata
("codebase", Inherit)
```

The root manifest binds `codebase` to `dev/codebase/lib` by path. From
another workspace, `hirsel pack` the library (its name is scoped for this) and bind
the archive with `Published(package: "hirsel.ai/codebase", major: 1, root: "sha256:…",
locator: Archive("vendor/…"), authority: [])`.

Writes are `runner.client.transact_entry` (recovered) callees, used with
`runner.client.call(mut c, codebase.write_entry(), arg, deadline_ms)`:

```text
codebase.put_parts_entry()     -> Callee[PutParts,   Result[(), CodebaseError]]
codebase.put_file_entry()      -> Callee[FileSpec,   Result[Digest, CodebaseError]]
codebase.create_target_entry() -> Callee[NewTarget,  Result[Ref, CodebaseError]]
codebase.open_change_entry()   -> Callee[OpenChange, Result[Ref, CodebaseError]]
codebase.write_entry()         -> Callee[Write,      Result[WriteResult, CodebaseError]]
codebase.propose_entry()       -> Callee[Propose,    Result[u64, CodebaseError]]
codebase.land_entry()          -> Callee[Land,       Result[Ref, CodebaseError]]
```

Reads are `runner.client.query_as_entry` view entries, read once with
`runner.client.fence(mut c, entry, arg, tasks, within_ms)` (its `value`) or followed
with `runner.client.subscribe`:

```text
codebase.read_head_entry()     -> ViewEntry[String, Lookup[Ref]]
codebase.read_change_entry()   -> ViewEntry[String, Lookup[Change]]
codebase.read_proposal_entry() -> ViewEntry[u64,    Lookup[Proposal]]
codebase.read_conflict_entry() -> ViewEntry[u64,    Lookup[Conflict]]
codebase.read_tree_entry()     -> ViewEntry[Page,   Lookup[Listing]]
codebase.read_file_entry()     -> ViewEntry[Digest, Lookup[FileRec]]
codebase.read_part_entry()     -> ViewEntry[Part,   Lookup[Bytes]]
codebase.heads_entry()         -> Result[ViewEntry[(), Access], runner.RegisterError]
codebase.changes_entry()       -> Result[ViewEntry[(), Access], runner.RegisterError]
codebase.proposals_entry()     -> Result[ViewEntry[(), Access], runner.RegisterError]
codebase.conflicts_entry()     -> Result[ViewEntry[(), Access], runner.RegisterError]
```

`Callee` and `ViewEntry` are `runner.client`'s. A client opens with
`runner.client.client_at(...)` passing `runner.client.entry_keys(code.describe(codebase.register))`
and `runner.credential.fixed(jwt_bytes)` as the credential. Helpers for capture
are public too: `codebase.digest_of`, `codebase.tree_digest`, `codebase.part_count`,
`codebase.part_size`, `codebase.valid_path`, and the limits `CHUNK_MAX`,
`PARTS_PER_CALL`, `CALL_BYTES_MAX`, `EDITS_MAX`, `FILE_MAX`. Roles are
`codebase.auth.role(caller)`. The [served law](served/laws.hirsel) drives these
entries over loopback on a scratch Store. It loads a broken draft, saves a
fix, retains a competing edit and rejects approval of a superseded edition
even after the same source bytes return.

```sh
hirsel test dev/codebase/served --all --frozen \
  --exact local/codebase_served@1/served/the_served_place_binds_roles_and_lands_through_the_owner \
  --grant Clock --grant Random --grant Tasks --grant Fs --grant Net --grant Telemetry
```

## Native Codebase CLI

Build the client from the repository root with
`hirsel build dev/codebase/cli --frozen -o codebase`. Run it from a directory
containing only project snapshots. Paths are relative to that directory.

`digest` works offline. Every other command takes the project's WebSocket URL
and reads one short-lived compact Codebase JWT from non-interactive standard
input through EOF (16 KiB maximum). The native owner program issues these with
`compact codebase reader:dev` for queries and export or `compact codebase owner`
for owner operations. The Place enforces the
[role table](#credentials) for every operation. This client has no issuer key,
installation configuration, credential environment variable or automatic upgrade
to owner. Keep private deployment files outside the granted directory.

The URL must use `ws`, a local authority (`127.0.0.1`, `localhost`,
`*.localhost` or a created Place under the Hub's `*.apps.<operator suffix>`)
and the exact path `/hirsel`.
The client connects directly to
127.0.0.1 with the supplied HTTP authority so Front can select the project.
It uses the library's typed Runner entries for all calls and queries.

```text
codebase digest SNAPSHOT
codebase URL target NAME
codebase URL open CHANGE TARGET
codebase URL export REV NEW_SNAPSHOT
codebase URL capture SNAPSHOT CHANGE REV:GEN [ONTO_REV:ONTO_GEN]
codebase URL propose CHANGE REV:GEN
codebase URL land TARGET REV:GEN PROPOSAL_ID
codebase URL head TARGET
codebase URL change CHANGE
codebase URL proposal ID
codebase URL conflict ID
```

A snapshot is a strict Hirsel typed JSON array. Each item contains its UTF-8
path, explicit kind and padded base64 content. For example, this tree has an
empty executable and a symlink whose target bytes spell `tool`.

```json
[
  {"path":"tool","kind":"Executable","content":""},
  {"path":"link","kind":"Symlink","content":"dG9vbA=="}
]
```

`digest` and `capture` sort entries by path bytes and use the library's canonical
tree digest. The snapshot describes the **entire** desired tree. Omitted paths
are deleted. An empty array explicitly requests the empty tree. The client
accepts up to 48 MiB of JSON and 24 MiB of total file content per snapshot, in
addition to the Place limits. It rejects malformed paths, duplicates, directory
collisions and invalid link targets. `export` checks the pagination, ordering,
tree digest, file sizes, part sizes and file hashes before creating a new file.
It reopens the file and verifies the digest. A failed disk write can leave a
partial file. Existing files are never replaced.

`target`, `open`, `capture` and `land` print `REV:GEN`. Use the change tip as
the guard for capture and proposal, and the target head for landing. `propose`
prints the numeric proposal id. Point queries print the library's `Lookup` as
strict typed JSON, where bytes are base64 and 64-bit integers are decimal
strings. The revision text in command arguments is always 64 lowercase hex
digits.

`capture` compares the snapshot with the specified tip or explicit rebase head,
uploads absent files, checks sealing receipts and rereads the snapshot before
writing. It guards each batch on the preceding confirmed tip and checks both
the predicted tree digest and generation. Only the first batch carries a rebase.
It reads the change again to confirm the final tip and requested base. Without a
rebase an unchanged tree leaves a pending proposal intact. A competing write
prints the conflict id and current tip and exits 3. After any failed or
unconfirmed operation, read the change or head before continuing. Earlier
batches can already be visible.

## Limits and gaps

- Dev and Agents read verified revisions directly in memory. The [workbench](../web/README.md)
  checks drafts without exporting a snapshot or creating a local checkout.
  CLI snapshot exchange is independent of the editing workflow.
- Paths must be UTF-8. Mode bits other than the executable bit, empty directories,
  ownership and timestamps are not recorded.
- A capture of more than 256 edits is several guarded writes, so intermediate tips
  exist; each is a complete tree.
- Parts staged for a file that is never sealed stay in the Store.
- The Place uses 64 MiB of Place memory (`PLACE_BYTES`). `runner.wire_for_root`
  sizes eight sessions inside the 768 MiB program limit. A subscription reserves
  its registered read bound from Place room while open. It reserves 1 MiB for the
  covered tables and point lookups, and 16 MiB for `read_tree` to traverse
  directories. The covered tables list at most 1 MiB of rows.
- The Hub allows `jwtbind`. An installation still needs a deployment-specific
  public key set and the precise browser origin for that project.
