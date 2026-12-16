# Design decisions

## 16 December 2026

**A headless root.** Boot one owner-controlled Hub. The Hirsel CLI exposes its typed entries over MCP. The owner chooses which operations to make available to a client. A desktop, development environment and package browser can be removed independently of the Hub.

**One installation path.** A local project and a package selection both supply a pinned source tree and any required package frames or assets. The host checks, tests and admits the tree under an approved class. The Hub selects the template for a specific instance. A protected upgrade refers to the instance and its current activation. A stale selection needs a new review. A failed or uncertain operation must remain visible.

**One owner for each change.** A session refers to a project and a named change. Codebase retains the exact base and draft. A checkout can disappear after capture. Empty files, binary data and broken source remain recoverable. The compiler supplies evidence about a specific revision. A partial set of search results never proves that a caller is absent.

**Permissions follow the caller.** A public address identifies an instance. A credential authorizes a particular caller. App content receives a separate browser origin. Open application classes have no access to the agent provider key or the root administrator account.

**The development environment is an application.** It uses the same operations available to other authorized clients. Session memory belongs to Lash, project history belongs to Codebase and the browser holds the current layout. A disconnected view cannot claim an edit was saved.

**Boot and trust.** The owner keeps a separate signing key for each service. Only public verifiers and explicitly trusted browser origins belong in a release. Local startup uses a private deployment directory so credentials never need to enter the source checkout. A browser keeps user credentials in memory.

**Browser and agent contracts.** The workbench reads named rows from generated Hirsel subscriptions and checks every file and tree digest. Every write includes a revision and generation. An agent edits a change it owns and can propose that change. The project owner controls landing. Browser reads and programmatic calls share the same Codebase types and authorization.

**Separate programs.** The browser, Codebase and agent manager can be upgraded independently. The agent manager receives only the session operations its reviewed class allows. A fork names a particular source instance and retained cut. A retry supplies the original request identity. Provider access belongs to the reviewed session program.

**Publication lasts longer than a wire call.** The Hub returns a ticket and builds in a bounded task. A separate call reads the result. Losing the ticket across a restart leaves an unknown outcome. The operator checks the active instance before making another change.

**Capture before handoff.** The import tool checks that the directory is readable and unchanged during upload. A completed save and an export each have to match the digest computed independently from the directory. A missing directory cannot be mistaken for an empty project.

**Forks and retries.** The session binds Codebase access to the Store that received it. A copied access row carries no authority on a fork, even when a session name is reused. A turn receipt binds the request key to the submitted text. A different message needs a new key.
