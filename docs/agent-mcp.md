# Connect an MCP client to an app

In Home, make a key for the client and select the app entries it may use.
Give the client the app’s Wire URL from Keld and the Hub’s HTTPS origin.
Set `KELD_KEY_HEX` in the client's environment to the hexadecimal encoding
of the key’s UTF-8 bytes. Keep the key out of the command line.

For example, to let the client paint in Mosaic, configure it to run

```sh
hirsel mcp --url wss://APP_HOST/hirsel --origin https://HUB_HOST \
  --credential-env KELD_KEY_HEX --allow mosaic/paint
```

Replace the two hosts with your installation’s hosts. The command speaks
MCP over stdin and stdout. Queries appear as resources. Repeat `--allow`
for each transaction or granted entry to expose as a tool. The key must
already open that entry. Change or revoke it in Home.

If a call returns `InDoubt` or `LocallyUnknown`, read the app’s state
before deciding what to do. The change may already have happened.
