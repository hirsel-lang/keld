# Keld

Keld is a single-user workspace that can change its own source. The Hub serves Agents, Accounts, Codebase and Analysis at one HTTPS origin. Anyone with the Keld key can spend the connected plan, land software and replace the running application. Keep the key to yourself.

The [App](app.hirsel) builds the native [engine](engine/hirsel.hdata). The [web server](web/server/server.mjs) uses Node's built-in libraries for HTTP, OAuth, MCP and conversation storage. The engine opens the Codebase Store for each operation. Accounts alone supplies tokens to Lash's fixed ChatGPT transport. The model sees files, diagnostics and tool results. It has no shell or token tool. Software you install can change these boundaries.

## First use

1. Open the published tailnet address. Paste the key from `~/.config/keld/key` and select **Sign in**. The tab remembers the key until sign-out or closing.
2. Open **Accounts → Continue with ChatGPT → Open ChatGPT sign-in**. Authorize Keld. Your browser navigates to a loopback address on your device. Copy that entire address even when the page cannot load. Paste it in **Callback link** within five minutes and select **Connect**. A failed or used callback requires a new sign-in.
3. In **Agents**, enter a name, choose a model and send a message. Reuse the name for follow-up turns. **Pause** in Accounts stops new model calls for every agent. An interrupted or uncertain request is never resent automatically.
4. **Codebase** shows the main branch and accepts patches directly. **Deployments** shows the last build, active edition, upstream and backup results. An agent sees its deployment result in its conversation and receives installation status on its next turn.

## Connect an MCP client

Set `KELD_URL` to your HTTPS origin. On a device with the key file, connect Codex with one command.

```sh
codex mcp add keld --url "$KELD_URL/mcp" --bearer-token-env-var KELD_KEY
```

Start that client with `KELD_KEY` populated from the key file. For example, `KELD_KEY="$(< ~/.config/keld/key)" codex`. Other Streamable HTTP clients can use the same endpoint and bearer key. Use `agents`, `talk` and `conversation` to work with an agent. For direct edits use `read_head`, `read_tree`, `read_file`, `open_change`, `apply_patch` and `land`. Use the saved edition as the next expected tip. A conflict leaves main intact. Call `deployment` to inspect activation. `analyze` runs the [semantic query engine](dev/analysis/API.md) against an exact edition.

## Back up source to GitHub

Create a GitHub App under your organization.

| Setting | Value |
| --- | --- |
| App name | Keld Source Backup (choose a unique suffix if taken) |
| Homepage | https://github.com/hirsel-lang/keld |
| Callback and setup URLs | Leave empty |
| Expire user authorization tokens | On |
| Enable Device Flow | On |
| Request user authorization during installation | Off |
| Webhook active | Off |
| Repository permissions | Contents read and write, Metadata read-only |
| Organization and account permissions | None |
| Events | None |
| Installation audience | Any account if users will install on their own repositories |

Install it only on a dedicated, initialized repository with an unprotected default branch. A README is enough. Select **Accounts**, save the public client ID, select **Connect GitHub**, enter the displayed code at GitHub and select **I’ve authorized Keld**. Pick the repository. Public destinations require an explicit choice. No client secret, webhook or private key is used. Keep the repository private unless you intend to publish the entire source.

The first backup walks main from installation forward. Each landing adds one commit with the complete source tree. No conversation, Store, key or other host file enters the snapshot. Avoid putting secrets in source. A remote move stops backup. Keld never force-pushes, merges from the backup or uses it to decide what to deploy. Fix the destination or select another repository and use **Back up now**. A failed backup leaves the landing intact.

## Install or restore on Linux

Use Node 25, systemd user services, tar, curl, flock, rsync, SSH, the [pinned Hirsel kit](hirsel.rev), and a build-pool selector executable that prints one SSH host with a shared Hirsel cache. The selector and kit paths stay outside the source. Keep a copy of the kit and installation binaries for recovery. Build on a worker with that kit.

```sh
mkdir -p .hirsel/install
hirsel vendor import . --archive vendor/keld.hpkg-set --package-store .hirsel/packages
hirsel build app.hirsel --member keld --frozen --package-store .hirsel/packages -o .hirsel/app
cp .hirsel/app/keld/keld .hirsel/install/engine
hirsel build updater --frozen --package-store .hirsel/packages -o .hirsel/install/updater
hirsel build dev/analysis/cli --frozen --package-store .hirsel/packages -o .hirsel/install/analysis
node --test tests/installation.test.mjs
```

For a new installation use an upstream source tarball with its exact commit SHA and the binaries built from that tree. For a restore download the backup's default branch tarball from GitHub or supply a source tar archive with one top-level directory. On a fresh host with the installation files, restore with this command.

```sh
node host/install.mjs backup.tar.gz "$KIT" .hirsel/install "$BUILD_POOL"
```

Append the matching upstream SHA only for a new upstream installation. A restored backup has no verified upstream base, so automatic upstream import stays idle until a baseline is established. Restore creates fresh credentials and an empty conversation history. It will refuse to replace a Store. Publish the loopback service on one unused HTTPS port with `tailscale serve --bg --https=8944 http://127.0.0.1:18944`. Other routes stay untouched.

## Operation

Source authority is Codebase main in `~/.local/share/keld/store`. The user units are `keld.service`, `keld-update.service` and `keld-update.timer`. The [Hirsel updater](updater/main.hirsel) runs independently every 15 seconds. The installed [host helpers](host/manage.mjs) export the exact edition, check web modules, import frozen dependencies and build changed native inputs on the selected worker. Only sources, compiler and package inputs go to that worker. The updater activates the release, checks its edition over HTTP and restores the previous executable and web assets if startup fails. Restarting the updater recovers an interrupted activation. The updater and its installed helpers stay pinned outside application releases.

Rollback covers binaries and web files. **Data is shared across releases.** It does not undo Store migrations, account rotations, messages, external effects or source landings. An incompatible schema change can prevent the earlier binary from opening the Store. Plan a separate data recovery before changing stored shapes.

Every five minutes Keld checks the public upstream main commit over HTTPS. It imports the upstream tree as a change based on the last upstream edition, rebases with Codebase's three-way merge and builds before a guarded landing. Conflicts and failed builds keep their changes for inspection. Resolve them in a new change on main. The last successfully imported upstream edition remains the merge base.

Mosaic, Calendar, Guestbook, Loops and the sharing example are outside this installation. Keld is [MIT licensed](LICENSE). See [package notices](vendor/README.md).
