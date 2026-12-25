# Accounts

Accounts is an independent Place for a single operator and their agents.
The owner chooses a provider model and a limit of 1–1,000 model requests.
One message may need several requests. Billing is handled by the provider.
A reservation uses a slot even if the outcome is lost. No retry runs automatically.

## Roles

| Caller | Operations |
| --- | --- |
| Operator, subject `owner` | Read status, review and change the allowance |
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

The checked-in [manifest](place/hirsel.hdata) selects the pinned [offline entry](place/main.hirsel).
It needs only its directory, clock, randomness, tasks and the Hub birth seed. Install the public
verifier keys and the exact view origins before launch.
A viewer can inspect status without providing a key. The enabled entry requires a
sealed OpenRouter key restricted to TLS at `openrouter.ai`. No browser page or
agent session receives the key.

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
responses. The configured source still uses one static key. Verification of
issuer identity, protected renewal and durable recovery of a replacement
credential require the upstream protected operations.

The browser uses the generated Place SDK and separate, audience-bound access.
Use the [owner program](../owner/README.md#browser-connections) to issue a
short-lived connection file.

### Protected credentials on hold

Network confirmed that the synthetic grant `Cred:c=synthetic-v1` at
`2bb691b7` does not support model generation. `use_access` proves only
issuer acceptance. Neither credential role may be sent to TLS. Generation
requires a bounded request and response contract approved by Runtime.

Keep Runtime `e837d3ef` and Compiler `e2a66f5e` on hold. Runtime supplied
`dad3929f9746788d11d00edcc7f0b43942eb5bc3` for local synthetic histories
only. Accounts must check generation advances exactly once, freshness after
reopen and refusal before issue during recording. Runtime still owes generated
test evidence before the consumer can qualify the typed path. This does
not authorize generation or live sign-in.

## Reviewing a model allowance

Each Accounts Place uses the single OpenRouter account configured on its host.
In Accounts, enter a model ID and a request limit and choose **Review**.
The Place checks the selection against the current allowance and returns the
saved usage. Review makes no provider request, checks no provider entitlement
and grants no spending permission. **Confirm and enable** applies the reviewed
selection. Replacing an allowance starts a fresh count immediately.

The generated SDK exposes these operations in `main`.

| Operation | Input | Effect |
| --- | --- | --- |
| `status` | `()` | Read the saved allowance |
| `review` | `{expected, action}` | Check an owner change and return the current status without applying it |
| `configure` | `{expected, action}` | Apply an owner change and return the updated status |

Use the generation from `status.offer` for `expected`. Actions are
`Allow(model, calls)`, `Pause`, `Resume` and `Disconnect`. The browser reviews
an allowance before confirmation. API clients can submit `configure` directly.
Both operations check the generation. If it has changed, read the status and
review again. The review shows the saved model and usage that confirming replaces.

A refusal (`Conflict`, `Invalid` or `Unauthorized`) applied nothing. Any other
configure failure, including a lost reply, is unconfirmed. The browser never
resends it. It reads the status instead, including after it reconnects. While
the generation is unchanged the edit may still apply. Once the generation moves
the edit can no longer apply. The browser reports whether the new allowance
matches the edit, but cannot tell whether it came from this page. A confirmed
edit at the same generation settles it as not applied. While Accounts is
offline or reconnecting, the page labels the last read status and turns off
changes. Refresh reconnects a closed connection. Only a host with provider access accepts owner changes. The
disconnected and offline entries can show a saved allowance but cannot edit
it or send requests.

Hirsel OS sign-in does not authorize model use. ChatGPT sign-in and plan access
are unavailable. There is no automatic provider selection or fallback.
