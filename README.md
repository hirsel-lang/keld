# Keld

Keld runs small apps on your own Hirsel host. You hold a key, and you make
keys for other people. A key lists which entries of which apps it opens.
The app behind an entry decides anything finer.

| Part | What it does |
| --- | --- |
| [Hub](os/API.md) | Keeps the list of keys, installs apps and serves Keld's web pages |
| [Mosaic](mosaic/app.hirsel) | A shared drawing board, installed as an app |
| [Calendar](calendar/README.md) | A shared calendar, installed as an app |

The [App definition](app.hirsel) is the Hub and the apps it creates. Its pages
are one static site under [web/pages](web/pages), built with Hirsel UI. A page
signs in with a Hub key and exchanges it for a credential specific to one
installed Place. Each app has its own `app.hirsel` and installs separately.
The apps share the workspace lock and [access library](os/access) with the Hub.

## Not yet in the App

These services run separately and use signed credentials. Installing Keld
alone does not connect their pages or give a Keld key access to them.

| Service | Where |
| --- | --- |
| Agents: conversations that can change projects | [agents](agents/API.md) |
| Accounts: model sign-in and allowances. This build cannot sign in to a provider or run a live model | [accounts](accounts/README.md) |
| Codebase and Analysis: projects, reviews and compiler answers | [codebase](dev/codebase/API.md), [analysis](dev/analysis/API.md) |

The [owner program](owner/README.md) issues those separate credentials.

## Run it

Run the Hub and its apps on the same Linux host. The Hub delivers the key
list over a private Wire link between processes. Visitors can use another
machine. Use one Hirsel kit for everything. Import the [vendored packages](vendor/README.md)
once into a store beneath the checkout, then build the pages and the Hub.

```sh
STORE=.hirsel/keld-store CODE=.hirsel/code
hirsel vendor import . --archive vendor/keld.hpkg-set --package-store "$STORE"
node web/build.mjs "$STORE"
HUB=$(hirsel build os/hub --emit recipe --frozen --code-store "$CODE" --package-store "$STORE")
```

[Install Keld](os/API.md#install-keld) makes your first key and deploys
the App. Then [install an app](os/API.md#install-an-app) and open the Hub's address in
a browser.

Examples elsewhere assume the default package store. Add
`--package-store "$STORE"` before any program argument separator when using
another one.

## Share a board

In Home, choose **New key**, give it a name and select **Only some entries**.
Expand **Mosaic**. Choose `board` to let someone watch. Add `sketch` to let
them change up to 16 tiles per stroke, or `paint` for larger strokes. Give
`history` and `undo` separately. Make the key, copy it while it is visible,
and send it with your Hub address.

Choose **Take back** beside a name to cut off its access. To replace the
key you signed in with, first make another key with **Everything**, sign
in with it and then take back the old key.

## Checks

The [two-host check](tests/two-hosts/README.md) installs the
[guestbook](guestbook/app.hirsel) on one machine and visits it from another.

Choose the command for the changed package. The [verification guide](proofs/README.md)
lists simulations and browser checks. A test run must approve every grant its
package's tests declare, and one that lacks a grant names it.

```sh
hirsel test --all os/access --frozen --grant Tasks
hirsel test --all guestbook/place --frozen --grant Fs --grant Clock --grant Random --grant Telemetry --grant Tasks --grant Net
hirsel test --all calendar/place --frozen --grant Tasks
hirsel test --all os/hub --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all agents/manager --frozen --grant Clock --grant Random --grant Net
hirsel test --all accounts/place --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all dev/codebase/lib --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all dev/codebase/cli --frozen --grant Fs
hirsel test --all owner --frozen
hirsel test --all mosaic/place --frozen --grant Clock --grant Random --grant Tasks
npm ci && npm test
```

The served Codebase and session integration laws need the installed
Places harness. The [workspace law](dev/analysis/cli/inputs_test.hirsel)
needs the registered Compiler worker, checked images and read-only input grants.

## Limits

- A change to any page redeploys the Hub, because the Hub serves the pages.
- Every page has all the access of the key you sign in with. The browser keeps
  that key until you sign out.
- Each app checks the key's allowed entries locally. The Hub checks for key
  changes once a second and refreshes the app's list every ten seconds.
  If contact is lost, the list expires 30 seconds after the last refresh.
  A disconnected app then refuses visitors until it receives a fresh list.
- A [recovered transaction](os/API.md#naming-a-change) can replay its answer
  for the same caller and request. For an unrecovered write, keep the app's
  request ID and check the result before retrying. Mosaic deduplicates stroke
  requests and the guestbook deduplicates line IDs.
- The host needs a public address or a direct connection. Keld does not cross
  home routers by itself.
