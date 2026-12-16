# Accounts

Accounts is an independent Place for a single operator and their agents.
The owner chooses a provider model and a limit of 1–1,000 model requests.
One message may need several requests. Billing is handled by the provider.
A reservation uses a slot even if the outcome is lost. No retry runs automatically.

## Roles

| Caller | Operations |
| --- | --- |
| Operator, subject `owner` | Read status and change the allowance |
| Operator, subject `viewer` | Read status |
| Session issuer, subject `agent:` followed by a 40-digit lowercase hex ID | Request a generation against an exact offer |

The operator signs short-lived tokens for the audience `accounts`. The session
issuer has separate verifier keys and a 120-second maximum lifetime. The account
ledger serializes reservations and consent changes. It saves the selected model,
remaining request budget, generation and hashed attempt identities. It stores
neither prompts nor replies. Only one serving process may own this directory.

An allowance change compares the generation the owner actually reviewed. Pause
blocks new reservations. It cannot retract work already accepted by the provider.
Resume changes the generation again and keeps the usage count. Disconnect drops
the allowance. A new review is required to enable it again.

## Running without a provider

The disconnected entry in [place/main.hirsel](place/main.hirsel) needs only its
directory, clock, randomness and tasks. A deployment selects this entry, removes
provider grants and installs the public verifier keys and the exact view origins.
A viewer can inspect status without providing a key. The enabled entry requires a
sealed OpenRouter key restricted to TLS at `openrouter.ai`. No browser page or
agent session receives the key.

The browser uses the generated Place SDK and separate, audience-bound access.
On personal deployments it asks its own origin for a new short-lived connection
when the SDK reconnects. A change of identity, service or project ends renewal.
Standalone installations use the operator's connection file.

## ChatGPT

[Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart) requires an
eligible integration. A self-hosted web server alone cannot service a same-device
loopback callback from another computer. Until a supported client is registered
and connected, this view reports the plan as unavailable. Signing into a private
network does not authorize model use.
