# External MCP agents

In Conversation, open the agent's app access dialog and expand **Use from an MCP client**.
The command names that agent. A deleted agent's name is never used again, so an old
command can't reach a different agent. Set AGENTS_URL to the trusted Agents Wire URL on
the owner's host. Use a private terminal with tracing off. Run from the
Keld root with the frozen packages available.

```sh
AGENT_MCP_JWT_HEX="$(hirsel run owner --frozen -- hex agent-mcp NAME)" \
  hirsel mcp --url "$AGENTS_URL" --credential-env AGENT_MCP_JWT_HEX \
  --allow main/app_tools --allow main/app_call
```

The [owner program](../owner/README.md) reads the Agents seed from a
terminal. For a client that starts the bridge over stdio, issue the credential
separately and supply it only to the bridge process as AGENT_MCP_JWT_HEX.
Never give the client the seed. Issue a new credential after 15 minutes.
The manager checks issuer `keld`, audience `agent-mcp` and the agent's name
in the subject on every connection.

The Agents service decides everything else. It accepts this credential only
for the two operations below and only for the agent it names. The
credential carries no owner, Hub, Codebase, Analysis, Accounts or provider authority. The
client cannot choose a model, a host, a route or a grant, and it cannot run
commands.

## Operations

`main/app_tools(())` returns `Result[List[AppTool], Failure]`, where
`AppTool { tool: String, description: String, input: String }`. It lists the
tools you currently allow this agent. `input` is the tool's JSON Schema as
text.

`main/app_call({request, tool, arguments})` returns
`Result[session.agent.Outcome, Failure]`.

- `request`: an ID the client chooses, 1 to 128 UTF-8 bytes. Use a new ID for
  each new action.
- `tool`: a name returned by `app_tools`.
- `arguments`: a JSON object encoded as text, 1 to 16384 UTF-8 bytes, matching
  the tool's schema.

## Outcomes

- `Returned(text)`: finished. `text` is the app's result.
- `Denied(text)`: finished without effect. The permission is missing or was
  revoked, the installation changed, or the app refused the arguments.
- `Waiting`: still running. Call `app_call` again with the identical
  `request`, `tool` and `arguments` until it returns another outcome. Keep the same request ID throughout.
- `Unknown`: the outcome cannot be confirmed. Stop. Do not retry, and never
  resend the action with a new `request`, because it may already have taken
  effect. Ask the owner to check the app in Keld.

Changing permissions in Agents takes effect for the next call, and the next
`app_tools` listing shows the change.
