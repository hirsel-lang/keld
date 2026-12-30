# Credentials for standalone services

This tool signs credentials for Agents, Accounts, Codebase and Analysis.
The Hub and its installed apps use [Keld keys](../os/API.md#keys).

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
hirsel run owner --frozen -- jwks compiler
```

Check the prompt before entering the seed. Pin the resulting public JSON in
the [compiler service](../dev/analysis/place/trust.hirsel). Repeat for each
required verifier using its own service name. The `agent` verifier also validates conversation credentials. The additional
`jwks session` command only exports the verifier for the separate Agents session
signing seed. That seed must match the bytes provisioned to Agents.

A service label identifies which seed to supply. This command has no key store.
The same input always yields the same public key. An incorrect seed produces a
different verifier. Compare the public output against the installed pin if in
doubt. When rotating a seed, update the corresponding pin.

## Issue one credential

```text
hirsel run owner --frozen -- hex AUDIENCE SUBJECT
hirsel run owner --frozen -- compact AUDIENCE SUBJECT
hirsel run owner --frozen -- hex agent-mcp NAME
```

Each command requires private capture of stdout and refuses terminal output.
Use the seed matching that service's installed verifier. The single output line
is a bearer credential, valid for 900 seconds from issuance. The issuer is
`keld`, the algorithm is EdDSA and the key ID is `local`. No command accepts
a custom lifetime, additional audience, or arbitrary claims.

| Audience | Subjects | Output |
| --- | --- | --- |
| `agent` | `personal` | hex or compact |
| `accounts` | `viewer`, `owner` | hex or compact |
| `codebase` | `reader:dev`, `owner` | hex or compact |
| `compiler` | `dev` | hex or compact |
| `compiler` | `installer` | hex |
| `agent-mcp` | the agent's name | hex |

For stock `hirsel call` or `hirsel mcp`, capture the hex line without its newline
in a variable supplied only to the client via `--credential-env VAR`. To inspect
an allowance, issue `hex accounts viewer`, then pass the result in
`ACCOUNTS_JWT_HEX` to a trusted Accounts address with shell tracing off.

```text
hirsel call --url ACCOUNTS_URL --credential-env ACCOUNTS_JWT_HEX -- main/status
```

For an external conversation client, use `hex agent-mcp NAME` with the
`agent` seed and limit the client to `--allow main/app_tools --allow main/app_call`.
Use the agent's exact name (1–64 lowercase letters, digits, underscores or hyphens).
The credential reaches only that agent, and only the apps you allowed it. A deleted
agent's name is never used again, so an old credential can't reach a new agent.
Keep the broader `agent personal` credential
with the owner.

## Verification

Run `hirsel test owner --frozen` with the workspace package store. The tests
use a published Ed25519 test vector and virtual time. They need no live
credentials or running services.
