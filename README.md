# Keld

Keld is a single-user workspace that can change its own source. Its [Hirsel App](app.hirsel) serves a browser and MCP through one Hub with an optional password. Each agent has its own durable Lash session. Accounts holds logins and sends model requests. Codebase owns the installation’s source and history.

When changing Keld, use Hirsel’s implementation wherever it exists. Add what every Keld needs here and send missing general-purpose language, runtime or single-host features to Hirsel with a small example. Leave individual preferences for people to add to their own installations.

## First use

1. Open the published tailnet address. If the installer set a password, enter it and select **Sign in**. Otherwise the workspace opens directly. The sidebar shows the running Keld edition and Hirsel commit.
2. Open **Accounts → Continue with ChatGPT → Open ChatGPT sign-in**. Authorize Keld. Your browser navigates to a loopback address on your device. Copy that entire address even when the page cannot load. Paste it in **Callback link** within five minutes and select **Connect**. A failed or used callback requires a new sign-in.
3. In **Agents**, enter a name, choose a model and send a message. Reuse the name for follow-up turns. **Pause** in Accounts stops new model calls for every agent. An interrupted or uncertain request is never resent automatically.
4. **Codebase** shows the main branch and accepts patches directly. **Deployments** shows the deploy answer, upstream status and backup results. An agent sees its deployment result in its conversation and receives installation status on its next turn.

## Connect an MCP client

Set `KELD_URL` to your HTTPS origin. Start Codex with this command.

```sh
codex -c "mcp_servers.keld.url='$KELD_URL/mcp'"
```

With a password, export its base64-encoded UTF-8 bytes as `KELD_PASSWORD` and add `-c 'mcp_servers.keld.bearer_token_env_var="KELD_PASSWORD"'`. Other Streamable HTTP clients use the same endpoint and optional bearer token. Use `agents`, `talk` and `conversation` to work with an agent. For direct edits use `read_head`, `read_tree`, `read_file`, `open_change`, `apply_patch` and `land`. Use the saved edition as the next expected tip.

`open_change` and `read_change` select the draft for `find`, `read` and `edit`. Each agent has its own selection. MCP clients share a selection until the Hub restarts. Use `read_change` to resume after deployment. Use `find` by name, exact text or regex, then `read` for current text and versions. Send those versions with the edits. An old version returns the current reading. File patches and definition edits save to the same draft. Use its edition as `rev` to read the saved file. A conflict leaves main intact. Call `deployment` to inspect activation.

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

Install it only on a dedicated, initialized repository with an unprotected default branch. A README is enough. Select **Accounts**, save the public client ID, select **Connect GitHub**, enter the displayed code at GitHub and select **I’ve authorized Keld**. Pick the repository. Public destinations require an explicit choice. No client secret, webhook or private key is used.

The first backup walks main from installation forward. Each landing adds one commit with the complete source tree. No conversation, Store, key or other host file enters the snapshot. A remote move stops backup. Keld never force-pushes, merges from the backup or uses it to decide what to deploy. Fix the destination or select another repository and use **Back up now**. A failed backup leaves the landing intact.

## Run it

Use Linux with systemd, curl, tar and the [Hirsel toolchain](hirsel.rev). Set `HOST_HIRSEL` to an absolute, root-owned Hirsel executable that the service account can run. Set `ORIGIN` to the public hostname. Run the following in a source release, with the absolute path to a matching tar archive in `$ARCHIVE` containing one enclosing directory. The founding command uses passwordless sudo on this host.

```sh
umask 077
mkdir -p ~/.config/keld ~/.local/share/keld ~/.config/systemd/user
hirsel vendor import . --archive vendor/keld.hpkg-set --package-store .hirsel/packages
hirsel build install --package-store .hirsel/packages -o ~/.local/share/keld/deploy
cp install/keld-deploy.{service,timer} ~/.config/systemd/user/
printf '%s\n' "$(command -v hirsel)" > ~/.config/keld/compiler
printf '%s\n' "$HOST_HIRSEL" > ~/.config/keld/host-compiler
printf '%s\n' "$ORIGIN" > ~/.config/keld/origin
cd ~/.config/keld
sudo ~/.local/share/keld/deploy found
~/.local/share/keld/deploy activate "$ARCHIVE"
sudo ~/.local/share/keld/deploy register
~/.local/share/keld/deploy seed "$ARCHIVE" "$UPSTREAM_SHA"
systemctl --user daemon-reload
systemctl --user enable --now keld-deploy.timer
```

Enter a password when prompted or leave it empty. Without a password, anyone who can reach the address controls Keld. To set, change or remove the password later, run `~/.local/share/keld/deploy password` from `~/.config/keld`.

Choose storage once, before Hirsel founds the Fleet.

1. **S3.** Enter the endpoint, region and bucket. Supply the two key pairs when prompted or seal them beforehand as `fleet_control_write` and `fleet_bucket` in the host vault. Other machines can join and the data survives losing this disk. On Scaleway use a dedicated project because IAM applies project-wide. Create a private bucket and restrict separate controller and worker applications to their Fleet prefixes using a bucket policy (FLT-3 and FLT-6). The current host requires versioning and a lifecycle rule keeping noncurrent versions at least seven days and removing expired delete markers.
2. **This disk.** No outside account is needed. Losing this disk loses the data, a second machine cannot join and changing to S3 requires founding a new Fleet.

The installer binds the HTTP socket to the loopback interface before the host starts. Publish port 18945 through a TLS terminator on the same machine for your hostname. The Hub’s local listener uses 18946 and the operator uses loopback UDP 18947. The installer pairs the user’s deploy command with the host. The host owns the Fleet in `/var/lib/hirsel`.

To restore, use an archive downloaded from the backup repository at the desired commit. On a newly founded installation omit `"$UPSTREAM_SHA"` from the seed command. Reconnect accounts after restoring source. To activate an archive for an existing Codebase without seeding a project, use `~/.local/share/keld/deploy activate "$ARCHIVE" "$EDITION"`.

## Changing a running installation

A landing immediately changes Codebase main. The [deploy service](install/main.hirsel) materializes that exact edition and passes Hirsel’s member recipes to `hirsel deploy`. The user’s normal compiler and cache settings apply. Hirsel owns startup and activation. Its deploy answer goes to **Deployments**, the MCP `deployment` tool and the agent that landed the change. A failed compile leaves the previous release serving. Hirsel rollback changes code and keeps Store data, so an earlier release needs to be able to open the saved rows.

Every five minutes the service checks the upstream main revision over HTTPS. It imports the snapshot on the last upstream edition and asks Codebase to merge the result into local main. A conflict stays on the named change. An installation restored without an upstream revision takes its first upstream snapshot as the base for future merges.
