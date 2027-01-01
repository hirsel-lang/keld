# Accounts

Accounts is an independent Place for a single operator and their agents.
The owner chooses a provider model and a limit of 1–1,000 model requests.
One message may need several requests. Billing is handled by the provider.
A reservation uses a slot even if the outcome is lost. No retry runs automatically.

## Roles

| Caller | Operations |
| --- | --- |
| Operator, subject `owner` | Read status, review and change the allowance, register a completed plan grant and list its models |
| Operator, subject `viewer` | Read status |
| Session issuer, subject `agent:` followed by a 40-digit lowercase hex ID | Request a generation against an exact offer |

The operator signs short-lived tokens for the audience `accounts`. The session
issuer has separate verifier keys and a 120-second maximum lifetime. The account
ledger serializes reservations and consent changes. It saves the selected model,
remaining request budget, generation and hashed attempt identities. It stores
neither prompts nor replies. Only one serving process may own this directory.

An allowance change compares the submitted generation with the saved one. Pause
blocks new reservations. It cannot retract work that Accounts already reserved.
Resume changes the generation again and keeps the usage count. Disconnect drops
the allowance. The owner must explicitly allow a model again to enable spending.

## Running without a provider

The checked-in [manifest](place/hirsel.hdata) selects the [offline entry](place/main.hirsel).
A viewer can inspect the ledger. Changing it or sending a model request
requires a separately provisioned service running the provider entry. The
Keld App does not start Accounts or grant model access.

Configure the operator and session public keys in [trust](place/trust.hirsel).
An empty seed permits only native clients. For browser access, supply a JSON
array of one or two reviewed origins as the seed. Issue `hex accounts viewer`
with the [owner program](../owner/README.md#issue-one-credential) for a
native status request. A Hub key cannot open this service.

The OpenRouter entry requires a sealed OpenRouter key restricted to TLS at
`openrouter.ai`. No browser page or agent session receives the key.

## How generation spends a slot

The [provider worker](place/provider.hirsel) owns the configured source and
processes requests one at a time. The ledger can still accept changes during a
slow request. Accounts checks the offer and request identity before preparing
the source, then checks them again when it saves the reservation. A failed
lookup, cancellation observed during preparation, or a disconnect committed
before reservation costs no slot. The reservation is the cutoff. A later
disconnect cannot guarantee that no provider bytes will be sent.

If a reply disappears, the agent must treat the outcome as unknown. Accounts
keeps the reservation through restart and refuses the same request under that
allowance. Changing the provider credential doesn't reset the counter.

The [rotation](place/generation_tests.hirsel) and [renewal](place/renewal_tests.hirsel)
tests use synthetic issuer replies and the real generation and allowance
operations. They exercise cancellation, rejected issuer replies and lost
responses. The subscription test uses simulated TLS peers for rotation,
model discovery and a usage-limit refusal. No test needs a live account.

## Reviewing a model allowance

Review the requested model and limit against the current allowance before applying them.
Review makes no provider request, checks no provider entitlement and grants
no spending permission. Replacing an allowance starts a fresh count immediately.

Wire exposes these operations in `main`.

| Operation | Input | Effect |
| --- | --- | --- |
| `status` | `()` | Read the saved allowance |
| `review` | `{expected, action}` | Check an owner change and return the current status without applying it |
| `configure` | `{expected, action}` | Apply an owner change and return the updated status |

Use the generation from `status.offer` for `expected`. Actions are
`Allow(model, calls)`, `Pause`, `Resume` and `Disconnect`. Both review and configure check the
generation. If it changed, read the status and review again.

A refusal (`Conflict`, `Invalid` or `Unauthorized`) applied nothing. Any other
configure failure, including a lost reply, is unconfirmed. Read the status
before another change. While the generation is unchanged the edit may still
apply. Once it moves, the edit can no longer apply. Matching settings alone
do not identify the client that made the change.

Keld sign-in does not authorize model use. There is no automatic provider selection or fallback.


## ChatGPT plan service

The separate `chatgpt` entry in [Accounts](place/main.hirsel) takes a 32-byte
`Secret` scoped to `aead(aes256-gcm)` for storage. It needs no OpenRouter key.
The default program stays offline. A service has one payer type. An agent
receives only a model ID and allowance generation.

A trusted owner must finish the [open-source sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
outside this service. Verify the callback state, PKCE exchange and ID token
signature, issuer, audience, expiry and nonce. Send the resulting
[Registration](lib/subscription.hirsel) directly from that trusted process
to `register_plan` over a protected connection. Never put it in browser
storage, deployment seeds, a session, logs or command-line arguments.

The record includes the verified issuer and subject, issued client ID,
stable `ext_agent_host_id`, ID token, Bearer access token, rotating refresh
token, space-separated granted `scope` and absolute `issued_ms` and
`expires_ms` in Unix milliseconds. The service requires `openid profile
email offline_access resource.invoke chatgpt.tokens.use.direct`. Reauthorization
must preserve the client, host and verified identity and carry a newer issue time.
The owner receives a 32-byte registration reference. Pass it to `plan_models`
and use a returned `chatgpt/<reference hex>/<slug>` in `Allow`. Registration
and listing grant no inference allowance.

The worker encrypts each record with a fresh nonce and authenticates its
reference. It serializes refresh and dispatch, records a pending rotation
before exchange and saves the replacement before using it. An interrupted
rotation requires reauthorization. A terminal refresh refusal clears the tokens.
Lash supplies the model catalog and Responses transports. Accounts claims
each effect before generation. A lost generation stays claimed. An interrupted
claim is treated as paused on startup. A usage limit pauses all sessions on
that registration, even across a model change. Use `Resume` on that registration
and submit new input with the new offer. No earlier request is replayed.
