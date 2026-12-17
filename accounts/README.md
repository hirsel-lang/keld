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

From the HirselOS checkout, use Python 3.10 or later with
`python3 -m pip install 'PyJWT[crypto]>=2.7,<3'` in the operator environment.
Run `./run openai login` and choose **Continue with ChatGPT**. The first sign-in
registers HirselOS for the selected OpenAI account and workspace. Review the
request for ChatGPT plan access on OpenAI’s consent page. No API key or
client secret is required. The local browser callback expires after five minutes.

**If the browser is on a different computer**, run `./run openai login --remote`
on the trusted host where you want the session. Open the printed OpenAI link in
your browser. After approval, the browser may report that it cannot connect to
`127.0.0.1`. Copy the complete address from the address bar and paste it at the
waiting terminal prompt. Input is hidden. Keep the address out of chat, logs,
and shell commands. HirselOS validates it locally and never visits a pasted URL.

| Command | Effect |
| --- | --- |
| `./run openai status` | Show saved accounts and local sign-in state |
| `./run openai models` | List models available with plan consent, refreshing credentials when needed |
| `./run openai logout` | Revoke the renewable session if present and remove local tokens |

Use `--account work` with login, models or logout for a separate registration.
The default label is `personal`. Use the same `--state DIR` before `openai` on
each command to choose a private location. The operator writes credentials to an
owner-only file in `accounts-openai` under that state directory. Keep it private.
Logout retains the account and client association for the next sign-in.

The personal Accounts host can display the connection to a signed-in viewer.
Set `data-openai="true"` alongside `data-personal="true"` on the Accounts HTML
element only when the host serves `./openai.json` from `./run openai status --view`.
Use the same operator state as login. Require the authenticated personal owner,
a same-origin GET and `X-Hirsel-App: accounts`. Disable caching. This read-only
response contains one field, `connection`, with value `connected`, `identity` or
`disconnected`. It summarizes saved consent across local registrations. It does
not check current entitlement with OpenAI or authorize an agent. Never serve
the state directory or the full status output.

This uses [OpenAI's local client flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
Eligibility and consent are determined by OpenAI. You can [manage usage in ChatGPT](https://chatgpt.com/settings/usage).
The Hub, browser views and Agents do not receive OAuth tokens. Connecting an
account grants no model allowance and sends no prompts. Agent inference still
uses the separately configured OpenRouter provider.
