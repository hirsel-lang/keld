# Optional Hirsel Dev workbench

Dev includes the specialist editor, compiler views, recovery and review. Surface shares the review selection, comparison and landing modules under [web/lib](../../web/lib). The default apps omit the editor. Vanilla ES modules, no build step, no dependencies at runtime.
The interface it needs from the binding is in [API.md](API.md).

```js
import { mount } from "./dev.js";
const app = mount(element, client, { conversationView, review });   // element needs a definite height, e.g. 100dvh
```

| Path | Role |
|---|---|
| `dev.js` | `mount` provides the shell, panes, splitters, narrow switcher, dialogs, keys, status bar |
| `workspace.js` | The model holds workspace state and requests repaints |
| `views/` | Masthead, navigator, center (source, review, recovery), side (compiler), editor |
| `lib/` | Line diff, merge3 and the Hirsel tokenizer |
| [web/lib](../../web/lib) | Text and bytes, tree digests, DOM helpers, proposal selection, comparison and guarded landing |
| `dev.css` | All styles, scoped under `.hd`, with light and dark themes |
| `test/` | Tests and the test-only fixture client. Nothing outside `test/` imports from it. |

## Check work in progress

Open a change and edit a Hirsel file. **Check Draft** sends the unsaved
Hirsel edits and the affected saved workspaces to the attached compiler.
It uses the saved manifests and locks. Save changes to those files first.
No checkout, Codebase write or agent message is involved. Reloading the
page loses unsaved edits.

Select a diagnostic to jump to the edited text. Applying a suggested fix
leaves the edit in memory and clears the draft result. **Save** records
the change against the expected Codebase tip. Choose **Check saved tip**
for a fresh report on the saved revision before proposing it.

## Review a proposal

Open **Pending review** on the workbench, or choose **Reviews** from an
open change. An agent's **Review in Dev** link selects the matching proposal
after you connect. If the link is stale, select the current proposal yourself.
Inspect the diff and the target head. **Check this tip** sends the saved
revision to the attached compiler. The results describe diagnostics and
coverage. Test execution is a separate step.

Only a Codebase owner sees **Land**. Review the proposal number, proposer,
head and check status in the dialog before confirming. The target moves in
Codebase. Building and activating a release require separate review.

## Tests

From the repository root, run `npm ci` and `npm test`. The workspace tests use happy-dom to mount the workbench. [Conversation and Dev](../../tests/conversation-ui-browser.mjs) exercise separate tabs with test services in Chromium. [Self-hosting](../../tests/selfhost.mjs) exercises the installed application.
