# Connect an MCP client to an app

In Home, make a key that opens only the entries the client needs. For
example, give it `mosaic/paint` on Mosaic. Keep the key in a private file
outside the checkout. The client signs in at the Hub and receives a
credential that works only at the installed Place.

The following Bash example uses `jq` and a file named `mosaic.key` that
contains the key without a trailing newline. Set `KELD_ORIGIN` to the
HTTPS origin of the Hub. Keep shell tracing off and the reply private.

```bash
set -euo pipefail
KELD_ORIGIN=https://HUB_HOST
key_hex=$(od -An -tx1 mosaic.key | tr -d ' \n')
opened=$(KELD_KEY_HEX="$key_hex" hirsel call \
  --url "wss://${KELD_ORIGIN#https://}/hirsel" --origin "$KELD_ORIGIN" \
  --credential-env KELD_KEY_HEX -- main/open_app --arg 6d6f73616963 |
  jq -ce 'select(.tag == "Returned" and .value.tag == "Ok") | .value.value')
unset key_hex
app_url=$(jq -er '.origin | sub("^https://"; "wss://") + "/hirsel"' <<<"$opened")
app_hex=$(jq -er '.credential' <<<"$opened")
unset opened
KELD_APP_HEX="$app_hex" hirsel mcp --url "$app_url" --origin "$KELD_ORIGIN" \
  --credential-env KELD_APP_HEX --allow mosaic/paint
```

`6d6f73616963` is the UTF-8 name `mosaic` in hex. The Hub returns
`credential` as hex bytes ready for `--credential-env`. Repeat the exchange
after replacing the Place or rotating the key. An upgrade keeps the same
birth and origin.

MCP runs over standard input and output. Queries appear as resources.
Repeat `--allow` for each transaction or granted entry to expose as a tool.
The app enforces the full entry path and its own rules. A key can be
withdrawn in Home.

If a write returns `InDoubt` or `LocallyUnknown`, check the app’s state
before retrying. It may already have committed.
