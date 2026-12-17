# External MCP agents

`./run agent-mcp` lets an MCP client use the apps you have allowed for one of
your Agents sessions. It runs the installed `hirsel mcp` stdio bridge against
the Agents service. The client gets the same allowed tools, grants and tool
execution as the native agent in that session, and nothing else.

## Start it

The owner starts the command for a chosen client and session. Configure the
client to launch it over stdio:

```
./run agent-mcp --session NAME --birth BIRTH
```

- `NAME` is the session name. `BIRTH` is the session's current birth as Agents
  shows it. If the session was removed and recreated, it has a new birth and
  the old one no longer works.
- In Agents, open an agent's Apps dialog and expand "Use from an MCP client".
  It shows this command for that agent's current name and birth, ready to
  copy, and only offers it when both are in canonical form. Run it from the
  HirselOS checkout. If you installed with `./run --state DIR`, pass the same
  `--state DIR` before `agent-mcp`.
- The Agents address comes from the local installation record (`dev.json` in
  the state directory). It cannot be overridden.
- The command signs a short-lived credential with the local Agents signer:
  issuer `hirsel-os`, audience `agent-mcp`, subject
  `sha256("personal\n" + NAME + "\n" + BIRTH)` as lowercase hex, valid for
  15 minutes. The credential reaches the bridge only through its environment.
  It never appears in arguments, tool listings or messages. When it expires,
  restart the command.

The Agents service decides everything else. It accepts this credential only
for the two operations below and only for the session it names. The
credential carries no owner, Hub, Dev, Accounts or provider authority. The
client cannot choose a model, a host, a route or a grant, and it cannot run
commands.

## Operations

`main/app_tools(())` returns `Result[List[AppTool], Failure]`, where
`AppTool { tool: String, description: String, input: String }`. It lists the
tools you currently allow in the session. `input` is the tool's JSON Schema as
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
  `request`, `tool` and `arguments` until it returns another outcome. Polling
  is safe: the same request never runs twice.
- `Unknown`: the outcome cannot be confirmed. Stop. Do not retry, and never
  resend the action with a new `request`, because it may already have taken
  effect. Ask the owner to check the app in HirselOS.

Changing permissions in Agents takes effect for the next call, and the next
`app_tools` listing shows the change.
