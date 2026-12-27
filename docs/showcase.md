# Two homes, one drawing

Ada hosts Mosaic. Ben keeps his own view and hosts Calendar. Jo joins through
a displayed QR in a separate touch-enabled Chromium context. The browser
decodes the QR from pixels, rotates the viewport and reconnects. This covers
mobile browser behavior without a physical phone.

## Current coverage

To exercise the UI without running two hosts, follow the
[invitation browser check](../tests/journey-browser/README.md#check-the-invitation-ui-separately).
It reads a QR from the issuer's screen, rotates the guest viewport, handles
a partial response and checks a touch stroke in the actual Mosaic view.
The issuers and board use test data, so this check earns no journey events.

The [host adapter](../tests/journey-hosts/README.md) runs Install on two
disposable Fleet founders. Each must install its own optional App, pair an
owner and preserve its selections across Host restart. A pass requires a
receipt from both machines. Join still needs a live browser handoff.
The [guest adapter](../tests/journey-hosts/guest/README.md),
[stroke checks](../tests/journey-strokes/README.md) and edit driver have
separate exercises. They do not establish a continuous run on the same board.

## Run the journey

Follow the [native setup](../journey/README.md) to install the browser
dependencies and build the driver and two-host executable.
From the Keld checkout, capture the complete run with

```sh
node tests/acceptance.mjs > out/receipt.ndjson 2> out/journey.log
```

With no arguments the dispatcher invokes `out/keld-journey run` with its
default seed of 1. It passes through the native NDJSON and exit status.
The six scenes are Install, Join, Draw, Edit, Leave and Recover. Each uses
the earlier scenes' results. A failed or unavailable prerequisite blocks
the dependent scenes. For example, if the adapter is missing, Install is
unavailable and the driver reports the independent invitation probe separately.
Even a successful probe leaves the journey exit status at 1.

## Edit an installed project

The [edit driver](../tests/journey-edit/README.md) exercises the installed
Conversation, Inbox and Surface views with a deterministic local model.
It needs authorized sessions, a real proposal and an isolated preview.
The [bundle instructions](../bundle/README.md) build the three Hirsel UI
views. An independent source review leaves deployment checks outstanding.

## Diagnose a scene

Run through Draw on fresh installations with seed 42, then replay its
receipt through the public client. Reduce a reproducible product failure
to the smallest set of injected faults for those operations.

```sh
node tests/acceptance.mjs scene draw 42 > out/draw.ndjson
node tests/acceptance.mjs replay < out/draw.ndjson
node tests/acceptance.mjs reduce < out/draw.ndjson > out/reduced.ndjson
```

Keep the sanitized receipt. Leave invitation links, QR pixels, browser
profiles, credentials and Stores out of reports. The [driver contract](../journey/README.md#evidence-and-diagnosis)
describes the recorded observations and how replay detects divergence.

## Inspect a run

The [Hirsel UI viewer](../journey-viewer/README.md) reads the same sanitized
receipt on standard input. Select a timeline event to see which participants
reported an observation and whether the authorized and durable reads agreed.
Use its PNG output for headless machines.

## Independent checks

Run either check explicitly from the checkout with `HIRSEL` set to the
installed binary or `hirsel` on PATH. Each uses its own temporary directory
and returns its own result.

```sh
node tests/acceptance.mjs frozen
node tests/acceptance.mjs customization
```

* `frozen` imports the vendor archive into an isolated package store and
  inspects both Apps for selected members, creation limits, room types and
  resolved authority. The composed App requires [assembled assets](../bundle/README.md).
* `customization` copies the [sample releases and checks](../tests/customize)
  outside the workspace. It checks the local greeting edit through a supplier
  update, verifies the preview cases, rejects an altered proposal and checks
  the accepted source and preserved consumer files.
