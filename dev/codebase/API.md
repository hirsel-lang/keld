# Codebase Place API

The Codebase is an ordinary, optional Hirsel Place, published under the Hub's
`apps` class like any other application. It owns exact source trees, named changes
against project targets, guarded writes, proposals and landing. Web clients,
`hirsel call`, `hirsel mcp` and a Lash agent all use the same typed Runner entries
below. Nothing here parses or compiles source. The [analysis service](../analysis/API.md) answers compiler queries about those
immutable revisions.

## Packages

`dev/codebase` is a workspace of three members:

| Member | Package | Role |
|---|---|---|
| `lib/` | `hirsel.ai/codebase` | Request and result types, transactions, views, `register`, `schema` and the typed client entries. Reaches no capability. |
| `place/` | `local/codebase_place` | The published Place: hosted serving, bind, verifier and `trust.hirsel`. Its laws need only `Clock` and `Random`. |
| `served/` | `local/codebase_served` | Loopback transport laws (needs `Net`). Never published. |

Publish with `--package place`. The Hub's gate admits it because its tests take no
`Net`; the transport laws live only in `served/`.

## Objects

| Object | Key | Value | Mutability |
|---|---|---|---|
| Part | `Part{file: Digest, index: u64}` | 1 to 16 384 raw bytes | Fixed once its file is sealed |
| File | `sha256(content)` | `FileRec{size}` | Immutable |
| Revision | tree digest (below) | `Revision{entries}` | Immutable |
| Target | name, e.g. `main` | head `Ref` | Moved only by `land` |
| Change | name | `Change{target, base, tip, state, author}` | Moved only by guarded `write`, `propose`, `land` |
| Proposal | sequence id | frozen `{change, target, base, tip, proposer}`, `state`, `lander` | `Pending` until `Superseded` or `Accepted(head)` |
| Conflict | sequence id | a losing write and the durable tree it produced | Retained, never deleted |

`Digest` is 32 bytes (hex in JSON). `Ref{rev: Digest, generation: u64}` names a
revision together with the number of times its owner moved. Equal bytes reached
again after a move have a different generation, so a guard on a `Ref` detects it.

A file is uploaded as parts cut at every 16 384 bytes; part `i` holds bytes
`[16384·i, min(16384·(i+1), size))`. An empty file has no parts. A file holds at
most 16 MiB.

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

## Credentials

Every session binds an EdDSA JWT with `jwtbind`: issuer `hirsel-os`, audience
`codebase`, `exp` required, at most one hour of life, no clock leeway. The public
key set is the constant `ISSUER_JWKS` in `place/trust.hirsel`. The checked-in set is
empty, so a Place built from this tree refuses to serve. The operator writes the
deployment's Ed25519 public JWK Set into the disposable workspace copy before
publishing, as for `os/hub/trust.hirsel`. The signing key stays outside every
workspace and child. The subject decides the role:

| Subject | Role | May |
|---|---|---|
| `owner` | Owner | read, upload, `create_target`, `open_change`, `write` and `propose` on any change, `land` |
| `agent:NAME` (1 to 58 bytes of NAME) | Agent | read, upload, `open_change`, `write` and `propose` on changes it opened |
| `reader:NAME` | Reader | read |

Any other subject, issuer or audience is refused at bind, before any entry runs.
Agents never land. Each entry checks the role again, so a refusal commits nothing.

An owner connection includes a short-lived `agent:dev` credential for the session
tools. The browser sends that credential separately from the owner's access.
The session stores it with the identity of the Store in which it was attached.
A fork can copy this private row, but the session checks the Store identity
before dialing a service. A fork or a new birth needs its own attachment.
Credentials do not belong in prompts or transcripts. The project groups changes
by the signed agent subject, so sessions attached as `agent:dev` share that
subject's change permissions.

`--credential-env VAR` takes the token as hex:
`printf %s "$TOKEN" | xxd -p | tr -d '\n'`.

Native clients (MCP, `hirsel call`, the Lash agent) send no `Origin` and are
admitted. A browser is admitted only from an exact origin listed in
`trusted_origins()` in `place/trust.hirsel`, which the operator sets with the key set to
the Dev UI's own origin. The checked-in list is empty: no browser origin.

## Writes

All writes are `transact_recovered`. A retry on the same stream position returns
the committed reply. Each is also safe to repeat on a new stream after a lost reply:
parts and files are content-addressed, a repeated `write` whose tree is already the
change's next tip returns `Saved`, a repeated `propose` of an unchanged proposed tip
returns the same id, and a repeated `land` of an accepted proposal returns the head
it produced while that head still holds.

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
`expected`.

`land` is the only way a target moves. It requires the Owner role and checks, in
one transaction:

1. the proposal exists, names this target and is `Pending` (a `Superseded`
   proposal is `Stale`);
2. the target's head equals `expected` exactly (revision and generation), else
   `Moved(current head)`;
3. that head is the proposal's base, revision and generation, so the candidate was
   built on the exact head it replaces, else `Stale`.

Then the head becomes `Ref{proposal tip, head generation + 1}`, the proposal
becomes `Accepted(head)` with the lander's subject, and the change `Merged(id)`.
When the target moved after a proposal, the writer rebases with
`write(..., onto: Some(current head), edits)`, proposes again and the owner lands
that.

No entry accepts a verdict, signature or check result from its caller. Agents
author and propose. Only the Owner credential lands. Build and compiler evidence
will be read by the lander from the compiler service, by revision digest, once it
exists.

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
| `codebase/heads`, `codebase/changes`, `codebase/proposals`, `codebase/conflicts` | `()` | `Allowed`, with the whole table or sequence as covered rows for subscribers such as the Dev UI |

## Using it from Hirsel (the Lash agent)

Bind the library and call the entries with `runner.client`. The library exposes
types and callees only; `Tables` is opaque and no table handle or transaction body
is public.

```hcfg
("codebase", Path(package: "hirsel.ai/codebase", major: 1, path: "<rel>/dev/codebase/lib", authority: []))
```

A `Path` binding needs `lib/` to be a member of the consumer's workspace. From
another workspace, `hirsel pack` the library (its name is scoped for this) and bind
the archive with `Published(package: "hirsel.ai/codebase", major: 1, root: "sha256:…",
locator: Archive("vendor/…"), authority: [])`, as `dev/agent` does for Lash.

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
`codebase.auth.role(caller)`. `served/laws.hirsel` drives every write and the reads
through these entries over loopback.

## Using it from a script

After Dev setup, run `./run --state "$DEV" codebase` from the repository root
with any of the commands below. The operator reads the installed Codebase URL,
uses reader access for lookups and exports and opens the MCP bridge with only
the write operations the command needs. It returns lookups as JSON. The local
digest works without an installation. Keep your source and export directories
separate from the private installation.

For a separate Place, `tools/codebase.py` accepts `CODEBASE_URL` (for example
`ws://127.0.0.1:PORT/hirsel`) and the hex credential in `CODEBASE_CREDENTIAL`.
Both forms drive the installed `hirsel mcp` over stdio through `tools/drive.py`.

```sh
codebase.py digest DIR [--skip .git]            # offline tree digest of DIR
codebase.py target main                         # Owner: create an empty target
codebase.py open fix-save --target main         # prints the starting REV:GEN
codebase.py export REV DIR                      # write the exact tree, verify it
codebase.py capture DIR --change fix-save --expect REV:GEN [--onto REV:GEN] [--skip .git]
codebase.py propose fix-save --expect REV:GEN   # prints the proposal id
codebase.py land main --expect REV:GEN --proposal ID   # Owner
codebase.py head main | change NAME | proposal ID | conflict ID
```

`capture` reads every regular file, executable and symlink under `DIR`, refusing
special files and non-UTF-8 paths. It diffs them against the `--onto` (or
`--expect`) revision, uploads only files the Place lacks, and writes the edits as
guarded batches of at most 256 edits, each batch guarded on the tip the previous
one returned. It checks each batch against its expected digest and generation,
then reads the change again to confirm the final `REV:GEN` and any requested base.
Without `--onto`, an unchanged tree leaves a pending proposal intact. If a
later batch fails, inspect the change before continuing. Earlier batches can
already be visible. A `Competing` reply prints the conflict id and the current
tip and exits 3. `export` writes into an empty directory, checks each file's
`sha256`, and checks that both the listing and the written directory digest to the
revision.

Coordinating agents pass only change names and `REV:GEN` refs. A second agent runs
`export` on the tip it was given, edits, and `capture`s against that ref. Neither
needs the other's checkout or conversation.

Through MCP directly, `hirsel mcp --url URL --credential-env VAR --allow codebase/write
--allow codebase/put_parts ...` exposes each allowed write as a tool named `codebase.write`
and so on, and the reads as resources such as
`hirsel://place/codebase/read_tree{?args}`, where `args` is the URL-encoded JSON
argument.

## Limits and gaps

- Paths must be UTF-8. Mode bits other than the executable bit, empty directories,
  ownership and timestamps are not recorded.
- A capture of more than 256 edits is several guarded writes, so intermediate tips
  exist; each is a complete tree.
- Parts staged for a file that is never sealed stay in the Store.
- The Place uses 64 MiB of Place memory (`PLACE_BYTES`). `runner.wire_for_root`
  sizes eight sessions inside the 768 MiB program limit. A subscription reserves
  its registered read bound from Place room while open. It reserves 1 MiB for the
  covered tables and every lookup, and 2 MiB for `read_tree`. That 2 MiB is why a
  tree is capped at 1 MiB. The covered tables list at most 1 MiB of rows.
- The Hub allows `jwtbind`. An installation still needs a deployment-specific
  public key set and the precise browser origin for that project.
