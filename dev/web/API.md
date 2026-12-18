# Hirsel Dev web: workspace client interface

The Dev web UI is one ES module, `dev/web/dev.js`, with its stylesheet `dev/web/dev.css` and
helper modules beside it. It exports one function:

```js
import { mount } from "./dev.js";
const app = mount(element, client, { conversationView, review });  // both options are optional
app.unmount();                         // removes listeners and aborts in-flight calls
```

`client` is supplied by the sibling binding module in `dev/bindings/`. The binding owns the
transport, credentials, bootstrap page and the mapping onto the Codebase Place
(`dev/codebase/API.md`) and the Compiler service. The UI never imports the binding or any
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
| `missing` | `Missing(s)` | The change, revision or file no longer resolves. |
| `exists` | `Exists` | A change with that name already exists. |
| `moved` | `Moved(Ref)` | The guarded ref moved. `current` is the new `Ref`. |
| `stale` | `Stale` | The change already landed. The UI re-reads it. |
| `too_large` | `TooLarge` | Shown with the paths involved when known. |
| `unavailable` | `Store`, transport, service not wired | Shown with a retry. |
| `unknown_outcome` | lost reply | Only effectful calls (`openChange`, `write`, `propose`, `land`). The UI retries the frozen request with the same `requestId`. |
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
| `compiler.draft` | `checkDraft` |
| `compiler.query` | `query` |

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

**Review stays pinned.** The landing dialog keeps the change, target, proposal id, proposer,
compiler result, exact tip and target generation it displayed. A changed proposal,
target or compiler result needs fresh review. The binding sends the same native
proposal, target and predecessor on an explicit retry. The UI request ID is local.
After a lost reply Dev waits for matching change and proposal rows. It disables
resubmission while disconnected or refreshing. If a new compiler report arrives
before a retry, the owner sees it in a fresh confirmation for the original request.
While a landing is in flight, the editor is read only.

A saved check captures the base and tip generations, proposal number and proposer before
reading the revision. Replacing a proposal invalidates the report even when the new tree
has identical bytes. Another change can advance independently. A change to an asset also
changes the Codebase tree, even when the compiler snapshot stays the same.

The owner may still review an unchecked tip. Once a saved check starts in the open
change, a new landing needs a current report with complete coverage and no dropped rows.
Recovery of an uncertain landing stays tied to its original request.

## Compiler

```ts
type CheckReport = {
  rev: Digest,
  workspaces: { workspace: string, lock: Digest, snapshot: Digest, compiler: string, target: string }[],
  members: { workspace?: string, package: string, coverage: "complete" | "partial" | "unavailable", reason?: string }[],
  diagnostics: Diagnostic[],
  truncated: boolean,
}
type Diagnostic = {
  severity: "error" | "warning" | "note",
  code?: string, message: string, package?: string,
  path: string, start: number, end: number,            // byte offsets in the checked snapshot
  external?: boolean,
  notes?: { message: string, path?: string, start?: number, end?: number }[],
  fixes?: { title: string, edits: { path: string, start: number, end: number, replacement: string }[] }[],
}
type Question = {
  kind: "Definition" | "References" | "Dependents" | "Authority",
  path: string, offset: number, symbol: string, transitive: boolean,
}
type SymbolReport = Omit<CheckReport, "workspaces"> & {
  workspace: string, snapshot: Digest, compiler: string, target: string,
  resolution: "Resolved" | "Unresolved" | "Ambiguous", definition: string | null,
  sites: { path: string, definition: string, start: number, end: number, external: boolean }[],
  authority: {
    kinds: string[], operations: string[], takes: string[], returns: string[],
    provided: string[], contained: string[], unresolved: string | null,
    witnesses: { kind: string, path: string }[],
  } | null,
}
client.check(rev: Digest) → CheckReport
client.checkDraft(rev: Digest, writes: Write[]) → CheckReport
client.query(rev: Digest, question: Question) → SymbolReport
```

Each workspace answer retains the lock file digest, compiler snapshot, compiler identity and
resolved target. Hover over the coverage group to inspect them. Checks include test sources.
On eviction Dev resubmits the same bytes, edits and roots once. A second eviction leaves
the affected workspace unavailable.

The current file selects its nearest frozen workspace. Definition uses the byte offset at
the start of the editor selection. The other queries use the typed symbol or the selected
text. Dependents includes transitive callers. The workbench keeps a result with its
saved revision and disables navigation after the tip moves or the destination changes.
Pinned libraries outside the tree are visible as references only.

`checkDraft` captures the selected bytes before reading the verified base
revision. It supplies additions, replacements and deletions as a single
edit batch per affected frozen workspace. Only Hirsel sources participate.
Manifest or lock changes, duplicate paths, unsupported source kinds and
edits outside declared members prevent a draft check. At most 256 writes
and 768 KiB of edited content are accepted. Each workspace must also fit
the browser input limit with its saved sources and edits combined.

For drafts, `report.rev` identifies the saved base. The workbench keeps the
draft report separate from the saved report used for review. Editing, saving,
recovery or a competing tip invalidates the draft and discards late answers.
Retrying a draft always calls `checkDraft`. No compiler operation writes to
Codebase or executes project tests.

The UI applies the following rules to a report.

- It shows "no diagnostics" as clean only when every member is `complete` and `truncated` is
  false. Otherwise it names the members that were not covered and why.
- The check groups entries by workspace. It counts every member, the workspace declaration
  and each supplied library. A workspace refusal keeps each known entry visible as
  `unavailable`. If the lock itself cannot be read, a single unavailable row names the
  workspace. Other workspaces retain their results.
- It draws ranges on matching saved bytes or the current draft. All files in a
  fix must still match the active report and be editable.
- It labels draft results and says how many unsaved files a saved check leaves out.
- If `compiler.check` is not in `operations`, Dev shows no compiler panel and no CHECK. It never
  invents a result.

## Asking an agent

Dev has no agent client and holds no agent credential. When the operator's connection file
names a Conversation page, the binding passes it as `mount(element, client, { conversationView })`. Dev
then offers ASK AN AGENT (the saved tip) and ASK ABOUT SELECTION (one byte range in a clean
saved file). Each opens `conversationView` in a new tab with `noopener,noreferrer` and this fragment,
the contract of `conversation/web/model.js` `parseContext`:

```
#context=encodeURIComponent(JSON.stringify({
  change: string,
  tip: { rev: string, generation: string },          // the pinned saved tip, generation in decimal
  selections: { path: string, start: number, end: number }[],   // UTF-8 byte offsets at that tip
}))
```

The link carries no source text, unsaved edits, credential or request. Conversation signs in on
its own and sends nothing until the person writes there. The actions are disabled while a
save is unconfirmed, during a rebase or recovery, and before the saved tip has loaded. A
selection in a file with unsaved edits cannot be sent. Unsaved edits in other files bring up
a warning first, because the agent reads only the saved tip. Without `conversationView` neither
action appears.

## Opening an explicit review link

Conversation opens Surface by default. When opening Dev directly, the binding takes the optional `#review=` fragment before login, removes it
from the address bar and passes it to the workbench as `review`. The
[Conversation contract](../../agents/API.md#reviewing-an-agents-change) names the
change, tip digest, generation and optional proposal number. Dev requires
exact browser integers. It rechecks the proposal against the change, base,
target and saved tip. A stale or invalid link leaves the workbench at the
queue. No fragment can supply a server address, credential, verdict or
approval. Opening a review performs reads only.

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

Events are hints, not proof. When the UI opens a change, it resolves the tip once and pins it.
If an event names a newer tip, it shows a "moved" notice. It follows the new tip automatically
only when there are no unsaved edits and no write in flight. After a reconnect it re-reads
targets and changes. A binding that cannot push may poll the queries and emit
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
