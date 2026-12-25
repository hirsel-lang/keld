# Local owner credentials

Run from the repository root with a trusted Hirsel installation. Each invocation
shows the requested action on stderr and reads one seed from the owner's terminal
with echo disabled. Both stdin and stderr must be terminals. The program has no
directory, environment, process or network grants. It never saves a key or starts
a service.

## Pin a verifier

Generate a distinct, uniformly random **32-character ASCII** value per service in
a password manager. Use a large printable alphabet such as letters and digits.
Keep each value private and label it with the installation and service. Hirsel
uses the 32 bytes literally as the Ed25519 seed. It checks the byte count but
cannot check randomness. Do not use a memorable password, a hex encoding of a
binary seed, or a seed shared across services.

```text
hirsel run owner --frozen -- jwks hub
```

Check the prompt before entering the seed. Install the resulting public JSON as
the Hub's admin JWKS. Repeat for each required verifier using its own service
name. The `agent` verifier also validates conversation credentials. The additional
`jwks session` command only exports the verifier for the separate Agents session
signing seed. That seed must match the bytes provisioned to Agents.

A service label identifies which seed to supply. This command has no key store.
The same input always yields the same public key. An incorrect seed produces a
different verifier. Compare the public output against the installed pin if in
doubt. This tool cannot read legacy binary key files. When moving to new seeds,
rotate the corresponding pins deliberately.

## Issue one credential

```text
hirsel run owner --frozen -- hex AUDIENCE SUBJECT
hirsel run owner --frozen -- compact AUDIENCE SUBJECT
hirsel run owner --frozen -- hex agent-mcp NAME
```

Each command requires private capture of stdout and refuses terminal output.
Use the seed matching that service's installed verifier. The single output line
is a bearer credential, valid for 900 seconds from issuance. The issuer is
`hirsel-os`, the algorithm is EdDSA and the key ID is `local`. No command accepts
a custom lifetime, additional audience, or arbitrary claims.

| Audience | Subjects | Output |
| --- | --- | --- |
| `hub` | `admin` | hex |
| `agent` | `personal` | hex or compact |
| `accounts` | `viewer`, `owner` | hex or compact |
| `codebase` | `reader:dev`, `owner` | hex or compact |
| `compiler` | `dev` | hex or compact |
| `compiler` | `installer` | hex |
| `mosaic` | `artist` | hex or compact |
| `agent-mcp` | the agent's name | hex |

For stock `hirsel call` or `hirsel mcp`, capture the hex line without its newline
in a variable supplied only to the client via `--credential-env VAR`. For example,
after a successful `hex hub admin` issuance, supply the result as `HUB_JWT_HEX`
to the following client. Use a trusted Hub URL and disable shell tracing.

```text
hirsel mcp --url HUB_URL --credential-env HUB_JWT_HEX
```

For an external conversation client, use `hex agent-mcp NAME` with the
`agent` seed and limit the client to `--allow main/app_tools --allow main/app_call`.
Use the agent's exact name (1–64 lowercase letters, digits, underscores or hyphens).
The credential reaches only that agent, and only the apps you allowed it. A deleted
agent's name is never used again, so an old credential can't reach a new agent.
Keep the broader `agent personal` credential
with the owner.

## Browser connections

Use the following commands with stdout redirected to a fresh private file
outside the checkout. Disable tracing and set a restrictive umask first.
ORIGIN is the exact browser origin without a trailing slash. Supply full
Wire URLs ending in `/hirsel`. Use HTTPS and WSS except on loopback.
Each prompt identifies the service, role and address before reading its seed.

```text
hirsel run owner --frozen -- profile conversation ORIGIN AGENTS_URL ACCOUNTS_URL [--project NAME] [--surface SURFACE_ORIGIN] [--accounts ACCOUNTS_ORIGIN]
hirsel run owner --frozen -- profile inbox ORIGIN CODEBASE_URL [--project NAME] [--surface SURFACE_ORIGIN]
hirsel run owner --frozen -- profile surface ORIGIN CODEBASE_URL [--project NAME] [--conversation CONVERSATION_ORIGIN]
hirsel run owner --frozen -- profile surface-owner ORIGIN CODEBASE_URL [--project NAME] [--conversation CONVERSATION_ORIGIN]
hirsel run owner --frozen -- profile accounts ORIGIN ACCOUNTS_URL [--conversation CONVERSATION_ORIGIN]
hirsel run owner --frozen -- profile mosaic ORIGIN MOSAIC_URL
hirsel run owner --frozen -- profile dev ORIGIN CODEBASE_URL [--project NAME] [--conversation CONVERSATION_ORIGIN]
hirsel run owner --frozen -- profile dev-owner ORIGIN CODEBASE_URL [COMPILER_URL] [--project NAME] [--conversation CONVERSATION_ORIGIN]
```

For Essentials, issue three separate files. Conversation receives a personal
Agents credential and an Accounts viewer credential. Inbox always uses a
Codebase reader. Surface also uses a reader unless you choose `surface-owner`
to land proposals. That choice issues a full Codebase owner credential.

Connect Inbox and Surface to the same Codebase. Supply the Surface browser
origin to Inbox and Conversation to open the corresponding change in Surface.
Use the same project label across the three views. Set `--project` on
Conversation only for a project already configured on the manager. This
exposes the per-message scope choices. The manager enforces the project and
scope. A link carries no credential, unsaved text or approval.

Accounts opens as a viewer. Mosaic uses the artist role. For the optional
Dev tools, choose `dev` for read-only access or `dev-owner` to edit and land
proposals, optionally with compiler queries. The program refuses shared
addresses and validates every URL before signing. Never publish or bundle a
connection file. Replace it when the 15-minute credentials expire.

## Open site

This offline tool cannot open an installed site. It has no authenticated HTTPS
page or private browser response path. No command takes an approval or emits a
handoff form.

The [test-only owner flow](open.hirsel) uses Hirsel's `platform.browser`
client with a synthetic page and operator. It reviews one exact selection,
confirms consent by readback and checks the initiating HTTPS origin before
requesting a handoff on the same grant. It renders a private, no-store POST
form once per approval and retains the session until close or expiry.
A lost close reply leaves termination uncertain. The test sends no form.

The [installed flow](../os/API.md#installed-sites) still needs a trusted
issuer to authenticate the action, prevent cross-site requests, keep the
grant server-side and deliver the response only to the initiating page.
The client checks session expiry. Front enforces the code's own lifetime
and single use.

## Verification

Run `hirsel test --all owner --frozen --rerun` with a toolchain providing
`platform@1/browser`. The workspace's `hirsel.test.lock` supplies the extra
test dependency. The offline executable still builds with `hirsel.lock`.
The native tests use a published Ed25519 test vector, virtual time and synthetic
inputs. They require no live credentials or services.
