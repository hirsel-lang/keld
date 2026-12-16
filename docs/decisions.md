# Design decisions

## 16 December 2026

**A headless root.** Boot one owner-controlled Hub. The Hirsel CLI exposes its typed entries over MCP. The owner chooses which operations to make available to a client. A desktop, development environment and package browser can be removed independently of the Hub.

**One installation path.** A local project and a package selection both supply a pinned source tree and any required package frames or assets. The host checks, tests and admits the tree under an approved class. The Hub selects the template for a specific instance. A protected upgrade refers to the instance and its current activation. A stale selection needs a new review. A failed or uncertain operation must remain visible.

**One owner for each change.** A session refers to a project and a named change. Codebase retains the exact base and draft. A checkout can disappear after capture. Empty files, binary data and broken source remain recoverable. The compiler supplies evidence about a specific revision. A partial set of search results never proves that a caller is absent.

**Permissions follow the caller.** A public address identifies an instance. A credential authorizes a particular caller. App content receives a separate browser origin. Open application classes have no access to the agent provider key or the root administrator account.

**The development environment is an application.** It uses the same operations available to other authorized clients. Session memory belongs to Lash, project history belongs to Codebase and the browser holds the current layout. A disconnected view cannot claim an edit was saved.
