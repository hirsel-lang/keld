# Journey observer

Open one sanitized [journey receipt](../journey/README.md) from standard input.
The viewer reads through EOF. It needs no host adapter, Store or browser session.

Run these commands from the Keld root with Hirsel 0.6 on x86-64 Linux. The
window uses Wayland and Vulkan. The two PNG modes draw the same view through
the Hirsel UI reference renderer without opening a display.

```sh
mkdir -p out
hirsel build journey-viewer/app --locked --release \
  --approve sha256:c8aa47ad370626e8358a3116006c9ab62617e83e93390c83f5e8812bfe7e1747 \
  -o out/keld-viewer
out/keld-viewer < out/receipt.ndjson
out/keld-viewer png < out/receipt.ndjson > out/journey.png
out/keld-viewer narrow < out/receipt.ndjson > out/journey-narrow.png
```

The approval covers the pinned Linux window and GPU interfaces. The viewer
reads the bundled [Geist fonts](fonts/OFL.txt) from `journey-viewer/fonts`.
[Hirsel UI](https://github.com/hirsel-lang/ui/tree/5c5a8f32c36f0bd12c2f29c4ffc9e94ba28ed320)
is pinned in this workspace's manifest and lock.

## Read the timeline

Select a scene to see its latest event. Select a line to move all three
participant panels, the checkpoint count and the board evidence to that point
in the scene. The scene list keeps the final results. Select **Show event**
to return to the first recorded divergence. Line numbers count from the
beginning of the file, including driver and probe rows.

- Only `jo-joined` with Jo named and `browser-readback` with explicit participants
  supply browser evidence. Jo's label describes the intended emulation profile.
  A narrow PNG renders the observer at 390 × 844 and scale 2. It cannot prove
  that Chromium ran or that a touch reached the application.
- The driver reports a matched public and durable read as `readback`.
  A `mismatch` exposes the expected, public and durable versions and cell
  digests. A stroke row describes one submitted operation. Its presence alone
  cannot establish a durable change.
- Missing scenes, incomplete sequences and blocked dependencies stay distinct.
  The invitations probe has its own outcome. A scene needs all ordered
  checkpoints and an explicit passing result to show **Passed**.

Use one seed per file, up to 128 lines of 32 KiB each. Invalid rows hide the
receipt and identify the line without echoing its contents. The viewer
projects known fields and ignores extra payloads. Keep invitations, QR images,
raw logs and credentials out of the input.

## Focused check

```sh
hirsel test journey-viewer/app --all --locked \
  --exact local/journey_viewer@1/tests/synchronized_evidence -j 4 --test-timeout 300
```

The test drives the UI by pointer and accessible label, audits both layouts,
checks rendered pixels, and exercises event navigation, invalid input and
missing evidence with local test rows.
