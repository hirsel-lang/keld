# Design decisions

## 30 December 2026

**One key list, checked inside each Place.** The Hub exchanges the sign-in key for a credential tied to one birth and sends that Place a versioned list of rules over its private Wire link. Each Place authenticates callers, watches changes and reads the rule for the exact entry alongside the application data. If refreshes stop, access expires after 30 seconds. Only the Hub has network access.

**One workspace.** The Hub and its installable apps share the access package and lock. Each app has a separate composition and publication, so updating Mosaic leaves Calendar alone.

## 28 December 2026

**One list of keys (Sam).** Each Place has API entries. A key gives access to one or more entries of one or more Places. The Place itself enforces how much access an entry gives, such as only the last week of rows or at most 16 cells in a stroke. People, agents and pages use the same keys, and the Hub keeps the one list. Remote people are not a separate kind of user.

**Pages are not part of an app (Sam).** An app is a Place that answers keys. Keld's pages are one static site that the Hub serves at its own address, and a page signs in with the visitor's key. A page can do what the visitor's key can do.

## 16 December 2026

**A headless root.** Boot one owner-controlled Hub. The Hirsel CLI exposes its typed entries over MCP. The owner chooses which operations to make available to a client.

**One installation path.** A local project and a package selection both supply a pinned source tree and any required package frames or assets. The host checks, tests and admits the tree under an approved class. The Hub selects the template for a specific instance. A protected upgrade refers to the instance and its current activation. A stale selection needs a new review. A failed or uncertain operation must remain visible.

**One owner for each change.** A session refers to a project and a named change. Codebase retains the base and saved tip, including empty files, binary data and broken source. Draft diagnostics apply only to the selected edits. Review uses the saved revision. A partial set of search results never proves that a caller is absent.

**Permissions follow the caller.** A public address identifies an instance. A credential authorizes a particular caller. Open application classes have no access to the agent provider key or the root administrator account.

**Project state.** The Agents service owns conversations backed by Lash. Codebase owns project history. The browser holds the current layout. A disconnected view cannot claim an edit was saved.

**Boot and trust.** The owner keeps a separate signing key for each service. Only public verifiers and explicitly trusted browser origins belong in a release. Local startup uses a private deployment directory so credentials never need to enter the source checkout. The standalone services use short-lived credentials. The Keld pages keep the Hub key in local storage until sign-out.

**Browser and agent contracts.** Surface reads named rows from generated Hirsel subscriptions and checks every file and tree digest. Every write includes a revision and generation. An agent edits a change it owns and can propose that change. The project owner controls landing. Browser reads and programmatic calls share the same Codebase types and authorization.

**Separate programs.** The browser, Codebase and agent manager can be upgraded independently. The agent manager receives only the session operations its reviewed class allows. A fork names a particular source instance and retained cut. A retry supplies the original request identity. Accounts owns the provider connection and allowance. Creating an agent requires no model account.

**Publication lasts longer than a wire call.** The Hub returns a ticket and builds in a bounded task. A separate call reads the result. Losing the ticket across a restart leaves an unknown outcome. The operator checks the active instance before making another change.

**Capture before handoff.** The import tool checks that the directory is readable and unchanged during upload. A completed save and an export each have to match the digest computed independently from the directory. A missing directory cannot be mistaken for an empty project. Check every batch against its expected digest and generation before sending another. Read back the tip and any requested base before reporting success. An unchanged capture leaves an existing proposal available for review.

**Forks and retries.** The session binds its access to one Store and run. A copied row carries no authority on a fork, even if a session name is reused. A turn receipt binds the request key to the message, offer, scope and operator-selected routes. A changed intent needs a new key.

**Two forms of code admission.** The owner can publish individual Places with a limited directory and a separate origin for each birth. Accounts, manager, session and compiler are pinned because they require specific grants. The manager alone creates sessions, and may list, fork and remove them. Only Accounts may receive a sealed provider key. A session can reach local services with short-lived tickets and receives a distinct project identity derived from its Store.

**Retried operations.** Bind upgrades to the birth, observed activation, target and explicit fates. Use the same request ID on a retry. Fork from an exact retained cut of the reviewed parent birth. Reusing an old session name does not authorize an old removal or make a fork the previous holder of its credential.

**Workspace evidence.** Supply the actual workspace declaration, member files and exact bytes of non-toolchain libraries. The compiler resolves the installed toolchain. Treat error recovery, incomplete coverage and a row limit as visible facts. Only a complete result for every member can establish absence.

**Queries from a session.** The session uses the compiler's typed query operation under a separate credential. It verifies the Codebase tree and every requested file at the selected revision. The session reads the frozen lock at the requested revision and derives the inventory with `source.lock_inventory`. A changed lock can only use roots already present at the compiler. The browser, session and installer use separate credentials.

**Complete coverage.** The compiler returns a row for each explicitly supplied pinned library. Count them alongside packages and workspace manifests. A missing row prevents a clean result even if the remaining packages report no errors. A refused workspace keeps all the entries known from its lock. An unreadable lock gets a workspace warning because the exact inventory is unknown. A diagnostics limit makes the report inconclusive even when all members were checked.

**Source locations.** Analysis reports byte positions in the selected revision. A library outside the project can contribute references without supplying a local file.

**A session proposes, an owner lands.** The authoring exercise uses a deterministic model to choose real Lash tools. With only agent access, it added a Hub law for a missing default fate and a desktop law for excluding private connection files. Each workspace returned complete diagnostics for the proposed revision. The head stayed unchanged through proposal and an independent test run. The browser then showed the exact two-file diff to the owner. After landing, the exported revision matched the proposal byte for byte. The services ran independently on loopback.

**Agents address each other by name (Sam, 22 December).** An agent created by another agent is an ordinary agent with the same owner. "Created by" is a label: stopping or deleting the creator leaves it running. Each agent has a name unique to its owner and a link built from it, and a deleted agent's name is never reused. People, the UI, outside clients and agents share one set of operations: create, send, ask, read, list, stop and fork. `ask` returns at once and the reply arrives later as a message that wakes the caller. Repeating a create, send or ask after a crash never makes a second agent or message. By default an agent can use these on all of its owner's agents. There is no settings switch: an owner who wants limits asks an agent to edit the rule, and that edit is proposed and landed like any other customization. An agent never reaches another user's agents. Lash owns the operations and tools; the Agents service hosts them. This replaced `lash.gateway.ask` and its helpers. The name is the whole address, so nothing outside the manager carries an agent's birth.

**Sessions in Agents.** A fork copies the conversation as of its last finished reply. A retry after a lost reply finds the fork the first attempt made. Removing a session does not remove its proposals or other sessions.

**Personal network sign-in.** Each view asks its own origin for its own short-lived credentials. A reconnect keeps the same project, identity and service origins. Surface opens Conversation with an optional saved revision and selection. No token, unsaved buffer or automatic send crosses that boundary. Model consent remains separate. An unavailable ChatGPT integration cannot fall back to another provider.

**Confirm exactly the displayed work.** A proposal can change while its confirmation dialog is open. Capture the proposal, saved tip and head generation when opening it. Reject a replacement, even if a newer head has the same digest. Require explicit review again. A retry of an unchanged operation retains its identity.
