"""Send exact sealed SDK inventories and real libraries through the Hub without creating an app."""
import argparse
from hashlib import sha256
import os
from pathlib import Path

from installed import as_owner, drive, hub, ROOT
import bundle


def verify(client, release, store):
    manifest, blobs = bundle.assets([("web", release)])
    expected = {entry["path"] for entry in manifest["files"]}
    assert {"web/index.html", "web/web/dev.js", "web/bindings/entry.js",
            "web/sdk/client/live.js", "web/sdk/codebase/entries.js"} <= expected
    frames = bundle.locked_packages((ROOT / "dev/desktop/hirsel.lock").read_bytes(), store)
    before = client.call("main/list_apps", after=hub.NONE, limit=64)
    roots = [{"root": root, "len": len(data)} for root, data in frames.items()]
    hub.transfer(client, "packages", {"roots": roots}, frames)
    print("Staged", len(frames), "canonical libraries", flush=True)
    ready = hub.transfer(client, "assets", manifest, blobs)
    assert len(bytes.fromhex(ready["handle"])) == 16
    print("Staged", len(expected), "SDK and workbench assets across", len(blobs), "distinct blobs", flush=True)
    # Exact per-path byte charging when an upload uses one blob twice.
    size = 8 * 1024 * 1024
    value = b"v" * size
    digest = sha256(value).hexdigest()
    paths = [{"path": "web/" + name, "digest": digest, "len": size} for name in ("left", "right")]
    excess = paths + [{"path": "web/z", "digest": sha256(b"z").hexdigest(), "len": 1}]
    try:
        client.call("main/begin_assets", roots=["web"], files=excess)
    except drive.Refused as error:
        assert error.outcome == {"tag": "Full", "value": {"tag": "AssetBytes", "value": 2 * size}}, error
    else:
        raise AssertionError("The host admitted a byte above the reviewed ceiling")
    full = hub.transfer(client, "assets", {"roots": ["web"], "files": paths}, {digest: value})
    assert len(bytes.fromhex(full["handle"])) == 16 and full != ready
    assert client.call("main/list_apps", after=hub.NONE, limit=64) == before
    print("The 16 MiB boundary passed, 16 MiB plus one byte was refused, catalog unchanged", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("web", type=Path)
    cli.add_argument("--store", required=True, type=Path)
    args = cli.parse_args()
    operations = ["begin_packages", "begin_assets", "finish_packages", "finish_assets", "need", "put", "list_apps"]
    with as_owner(Path(os.environ["OS_STATE"]), os.environ["HUB_URL"], operations) as session:
        verify(session, args.web, args.store)
