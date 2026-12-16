# Hirsel Dev web: workspace client interface

The Dev web UI is one ES module, `dev/web/dev.js`, with its stylesheet `dev/web/dev.css` and
helper modules beside it. It exports one function:

```js
import { mount } from "./dev.js";
const app = mount(element, client);   // renders into element, loads ./dev.css once
app.unmount();                         // removes listeners and aborts in-flight calls
```

`client` is supplied by the sibling binding module in `dev/bindings/`. The binding owns the
transport, credentials, bootstrap page and the mapping onto the Codebase Place
(`dev/codebase/API.md`), the Compiler service and Lash. The UI never imports the binding or any
data. It only calls the methods below and listens to the events below.

The shapes follow the Codebase entries closely so the binding is a thin translation. One mounted
UI works against one Codebase (one project).

Every method is `async`. Any method may take a final `{ signal }` (`AbortSignal`). The UI
aborts on unmount. An in-progress workspace check also receives a dedicated signal
when the user stops the check or leaves its change. The optional `progress` callback
receives `{ index, total, workspace }` as each workspace starts, counting from one.
An in-flight remote call may finish after a stop. Its result is discarded and no
further workspaces are submitted.

## Values

| Name | Type | Meaning |
|---|---|---|
| `Digest` | `string` | 64 lowercase hex characters (32 bytes). |
| `Ref` | `{ rev: Digest, generation: number }` | A revision together with its owner's move count, as in the Codebase. Two refs are equal only if both fields are equal. |
| `bytes` | `Uint8Array` | Exact file bytes. The UI never sends a string as file content. |
| byte offsets | `number` | UTF-8 byte offsets into a file at a stated revision, half-open `[start, end)`. |
| time | `string` | ISO 8601 instant. |
| `requestId` | `string` | Chosen by the UI (`crypto.randomUUID()`) per user action and reused on every retry of that action. The binding may use it to reconcile a lost reply. |

### Errors

A rejected promise carries `{ code, message, current? }`. `message` is shown verbatim, so it must
be readable and free of secrets.

| `code` | Codebase source | UI behaviour |
|---|---|---|
| `forbidden` | `Forbidden` | Shown inline. Not retried. |
| `invalid` | `Invalid(s)` | Shown inline with `message`. Not retried. |
| `missing` | `Missing(s)` | The change, revision, file or thread no longer resolves. |
| `exists` | `Exists` | A change with that name already exists. |
| `moved` | `Moved(Ref)` | The guarded ref moved. `current` is the new `Ref`. |
| `stale` | `Stale` | The change already landed. The UI re-reads it. |
| `too_large` | `TooLarge` | Shown with the paths involved when known. |
| `unavailable` | `Store`, transport, service not wired | Shown with a retry. |
| `unknown_outcome` | lost reply | Only effectful calls (`openChange`, `write`, `propose`, `land`, `startThread`, `send`). The UI retries the frozen request with the same `requestId`. |
| `cancelled` | UI abort | Not shown. |

Any other rejection, such as a `TypeError` from the transport, counts as `unknown_outcome` for
an effectful call and `unavailable` for a read.

## Session

```js
client.session() → { principal: string, project: string, operations: string[] }
```

`project` is the display name of the Codebase. `operations` lists what this principal may call.
The UI renders a control only when its operation is listed, so a reader sees no write controls
and an agent role sees no land control.

| Operation | Methods |
|---|---|
| `codebase.read` | `targets`, `changes`, `change`, `proposals`, `conflicts`, `revision`, `file` |
| `codebase.open_change` | `openChange` |
| `codebase.write` | `write` |
| `codebase.propose` | `propose` |
| `codebase.land` | `land` |
| `compiler.check` | `check` |
| `compiler.query` | `query` |
| `lash.read` | `threads`, `thread` |
| `lash.send` | `startThread`, `send`, `interrupt` |
| `lash.fork` | `forkThread` |
| `lash.remove` | `removeThread` |

## Codebase

```ts
type Target   = { name: string, head: Ref, proposal: number | null }
type Change   = { name: string, target: string, base: Ref, tip: Ref,
                  state: "open" | "proposed" | "landed", author: string, proposal: number | null }
type Proposal = { id: number, change: string, target: string, base: Ref, tip: Ref,
                  proposer: string, state: "pending" | "superseded" | "landed" }
type Conflict = { id: number, change: string, writer: string, expected: Ref, current: Ref,
                  onto: Ref | null, head: Ref, tree: Digest }
type Entry    = { path: string, kind: "file" | "executable" | "symlink", file: Digest, size: number }
```

```js
client.targets()                    → Target[]
client.changes()                    → Change[]
client.change(name: string)         → Change            // a fresh point read for recovery
client.proposals()                  → Proposal[]
client.conflicts()                  → Conflict[]
client.revision(rev: Digest)        → Entry[]          // sorted by UTF-8 path bytes; rejects missing
client.file(file: Digest)           → Uint8Array       // the whole content, chunks joined and verified
client.openChange({ name, target, requestId })                 → Ref
client.write({ change, expected, onto, writes, requestId })    → WriteResult
client.propose({ change, expected, requestId })                → number      // proposal id
client.land({ target, expected, proposal, requestId })         → Ref         // the new head
```

`write` takes:

```ts
type Write = { path: string, kind: Entry["kind"], bytes: Uint8Array }  // add or replace
           | { path: string, delete: true }
// expected: Ref (the tip the UI edited), onto: Ref | null (a target head, when rebasing)

type WriteResult = { outcome: "saved", tip: Ref }
                 | { outcome: "competing", conflict: number, tip: Ref }   // tip = the current tip
```

A recovered symbolic link keeps its kind and exact target bytes. Its target stays read-only
in the editor. A conflicting file kind or link target needs an explicit choice.
The binding uploads chunks and files and sends one Codebase `write`. Codebase semantics apply.
The tree is stored durably first. With `onto`, the writes apply to `onto.rev` and the change's
base becomes `onto`. A guard mismatch keeps the tree as a Conflict and returns `competing`. A
retried write whose tree is already the next tip returns `saved`.

**The UI verifies every save.** It computes the tree digest of the base tree plus the writes
offline, with the Codebase formula. It requires the exact digest and the next generation.
After a lost reply it reads `read_change` and also checks the requested base for a rebase.
It can resend the captured request only against the original unchanged tip. A missing or
unreadable change leaves the outcome unknown. A mismatch leaves the edits unsaved. A `competing` result opens conflict recovery. The edits stay in the UI, and the retained
tree is named by its conflict id.

**Review stays pinned.** The landing dialog keeps the change, target, proposal id, exact
tip and target generation it displayed. A changed proposal or target needs fresh review.
Retries preserve the original operation. Codebase itself guards the target and proposal.
While a landing is in flight, the editor is read only.

## Compiler

```ts
type CheckReport = {
  rev: Digest,
  members: { workspace?: string, package: string, coverage: "complete" | "partial" | "unavailable", reason?: string }[],
  diagnostics: Diagnostic[],
  truncated: boolean,
}
type Diagnostic = {
  severity: "error" | "warning" | "note",
  code?: string, message: string, package?: string,
  path: string, start: number, end: number,            // byte offsets at report.rev
  notes?: { message: string, path?: string, start?: number, end?: number }[],
  fixes?: { title: string, edits: { path: string, start: number, end: number, replacement: string }[] }[],
}
type Question = {
  kind: "Definition" | "References" | "Dependents" | "Authority",
  path: string, offset: number, symbol: string, transitive: boolean,
}
type SymbolReport = CheckReport & {
  workspace: string, snapshot: string,
  resolution: "Resolved" | "Unresolved" | "Ambiguous", definition: string | null,
  sites: { path: string, definition: string, start: number, end: number, external: boolean }[],
  authority: {
    kinds: string[], operations: string[], takes: string[], returns: string[],
    provided: string[], contained: string[], unresolved: string | null,
    witnesses: { kind: string, path: string }[],
  } | null,
}
client.check(rev: Digest) → CheckReport
client.query(rev: Digest, question: Question) → SymbolReport
```

The current file selects its nearest frozen workspace. Definition uses the byte offset at
the start of the editor selection. The other queries use the typed symbol or the selected
text. Dependents includes transitive callers. The workbench keeps a result with its
saved revision and disables navigation after the tip moves or the destination changes.
Pinned libraries outside the tree are visible as references only.

The UI applies the following rules to a report.

- It shows "no diagnostics" as clean only when every member is `complete` and `truncated` is
  false. Otherwise it names the members that were not covered and why.
- The check groups entries by workspace. It counts every member, the workspace declaration
  and each supplied library. A workspace refusal keeps each known entry visible as
  `unavailable`. If the lock itself cannot be read, a single unavailable row names the
  workspace. Other workspaces retain their results.
- It draws a diagnostic range, or applies a fix, only on a buffer that is byte-identical to that
  file at `report.rev`.
- It checks saved revisions only and says how many unsaved files a check leaves out.
- If `compiler.check` is not in `operations`, the panel says the compiler service is not
  connected. It never invents a result.

## Lash

```ts
type Thread = {
  id: string, change: string, title: string, state: "idle" | "working" | "failed",
  updatedAt: string, birth: string, version?: string
}
type Message = {
  id: string, thread: string, role: "user" | "agent" | "tool",
  state: "pending" | "streaming" | "done" | "failed", text: string, at: string,
  tool?: { name: string, summary: string, outcome?: "ok" | "error", ref?: Ref, path?: string },
  error?: string,
}
type Context = { change: string, tip: Ref, sentAt: string, selections: { path: string, start: number, end: number }[] }

client.threads(change: string)                          → Thread[]
client.thread(id: string)                               → { thread: Thread, messages: Message[] }
client.startThread({ change, text, context, requestId }) → { thread: Thread, messages: Message[] }
client.send({ thread, birth, text, context, requestId })        → Message       // the accepted user message
client.interrupt({ thread, birth })                            → void
client.forkThread({ thread, birth, version, requestId }) → { thread: Thread, messages: Message[] }
client.removeThread({ thread, birth })                  → void
```

`context.tip` is always a saved tip, the one the UI shows. Selections are byte ranges at that tip.
The UI only attaches selections from clean saved files. A tip change blocks sending until
the author removes the old ranges. A retry preserves the original ranges, tip, session birth,
timestamp, text and request identity. When the agent writes, it uses
the same Codebase `write`, so its work arrives as a `change` event.

An open managed thread has a birth and an exact decimal Store version. The version
shown for a fork stays fixed across retries, even if the source advances. A retry sends
the same two session names, birth and 16-byte request identity. A fork receives fresh
project access on its first explicit message. Removal always names the reviewed birth.
The manager requires the same birth for status, access grants, turns, stops and
transcript reads. A reused name cannot supply pages for the previous conversation.

## Events

```js
const unsubscribe = client.subscribe((event) => { ... });
```

| Event | Meaning |
|---|---|
| `{ type: "connection", state: "open" \| "reconnecting" \| "closed", detail?: string }` | Transport state. Emit the current state on subscribe. The masthead shows exactly this. |
| `{ type: "target", target: Target }` | A target head or its proposal changed. |
| `{ type: "change", change: Change }` | A change was opened or its tip, base, state or proposal moved, whoever moved it. |
| `{ type: "proposal", proposal: Proposal }` / `{ type: "conflict", conflict: Conflict }` | New or updated rows. |
| `{ type: "thread", thread: Thread }` | A thread was created or changed state. |
| `{ type: "threadError", id: string, birth: string, error }` | The session could not be refreshed. |
| `{ type: "message", birth: string, message: Message }` | A message was added or replaced. A message with the same `id` replaces the old one. While streaming, `text` holds the full text so far. |

Events are hints, not proof. When the UI opens a change, it resolves the tip once and pins it.
If an event names a newer tip, it shows a "moved" notice. It follows the new tip automatically
only when there are no unsaved edits and no write in flight. After a reconnect it re-reads
targets, changes and the open thread. A binding that cannot push may poll the queries and emit
the differences.

## What the UI keeps locally

- Unsaved edits live in memory on top of the pinned tip. Leaving with unsaved edits asks for
  confirmation. A write that ended in `unknown_outcome` keeps its frozen request and
  `requestId` until the user retries or sets it aside.
- Text round-trips exactly. The UI decodes UTF-8, keeps the BOM and re-encodes with the file's
  detected line ending. Files with mixed line endings open read-only and offer an explicit
  normalize action. Invalid UTF-8 and NUL bytes open as binary, read-only. Unchanged files are
  never written.
- Guarded `localStorage` holds only the theme, the split widths and the last open change.
