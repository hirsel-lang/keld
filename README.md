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
signs in with a key and has no other access. Every app is its own
folder with its own `app.hirsel`, workspace and lock, and is packed and
installed separately.

## Not yet in the App

These services work in their own packages but still use separate signed
credentials instead of keys. They join the App once they take keys, and their
pages show nothing until then.

| Service | Where |
| --- | --- |
| Agents: conversations that can change projects | [agents](agents/API.md) |
| Accounts: model sign-in and allowances. This build cannot sign in to a provider or run a live model | [accounts](accounts/README.md) |
| Codebase and Analysis: projects, reviews and compiler answers | [codebase](dev/codebase/API.md), [analysis](dev/analysis/API.md) |

The [owner program](owner/README.md) issues those separate credentials.

## Run it

Use one Hirsel kit for everything. Import the [vendored packages](vendor/README.md)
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

## Checks

The [two-host check](tests/two-hosts/README.md) installs the
[guestbook](guestbook/app.hirsel) on one machine and visits it from another.

Choose the command for the changed package. The [verification guide](proofs/README.md)
lists simulations and browser checks. A test run must approve every grant its
package's tests declare, and one that lacks a grant names it.

```sh
hirsel test --all os/hub --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all agents/manager --frozen --grant Clock --grant Random --grant Net
hirsel test --all accounts/place --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all dev/codebase/lib --frozen --grant Clock --grant Random --grant Tasks --grant Fs
hirsel test --all dev/codebase/cli --frozen --grant Fs
hirsel test --all owner --frozen
(cd mosaic && hirsel test --all place --frozen --grant Clock --grant Random --grant Tasks)
npm ci && npm test
```

The served Codebase and session integration laws need the installed
Places harness. The [workspace law](dev/analysis/cli/inputs_test.hirsel)
needs the registered Compiler worker, checked images and read-only input grants.

## Limits

- A change to any page redeploys the Hub, because the Hub serves the pages.
- Every page has all the access of the key you sign in with. The browser keeps
  that key until you sign out.
- An app can change data only through entries registered with
  `transact_unrecovered`. Hirsel does not yet carry the other kind to an installed app,
  so an app that needs safe retries numbers its own requests, as Mosaic does.
- The host needs a public address or a direct connection. Keld does not cross
  home routers by itself.
