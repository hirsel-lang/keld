# Hirsel Dev web

The workbench UI. Vanilla ES modules, no build step, no dependencies at runtime.
The interface it needs from the binding is in [API.md](API.md).

```js
import { mount } from "./dev.js";
const app = mount(element, client, { agentsView });   // element needs a definite height, e.g. 100dvh
```

| Path | Role |
|---|---|
| `dev.js` | `mount` provides the shell, panes, splitters, narrow switcher, dialogs, keys, status bar |
| `workspace.js` | The model holds workspace state and requests repaints |
| `views/` | Masthead, navigator, center (source, review, recovery), side (compiler), editor |
| `lib/` | Text round-trip and byte offsets, tree digest, line diff and merge3, Hirsel tokenizer, DOM helpers |
| `dev.css` | All styles, scoped under `.hd`, with light and dark themes |
| `test/` | Tests and the test-only fixture client. Nothing outside `test/` imports from it. |

## Tests

From the repository root, run `npm ci` and `npm test`. The workspace tests use happy-dom to mount the workbench. The browser test exercises the installed application in Chromium.
