"""Run each half of the headless proof in a separate boot of the same private Hub."""
import argparse
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

from installed import ROOT, owner, workbench

sys.path.insert(0, str(ROOT / "os"))
import smoke


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("step", choices=["install", "upgrade", "refusals"])
    cli.add_argument("--tree", type=Path)
    cli.add_argument("--package", default=".")
    opts = cli.parse_args()
    state = Path(os.environ["OS_STATE"])
    address = urlsplit(os.environ["HUB_URL"])
    assert address.hostname == "127.0.0.1" and address.scheme == "ws"
    args = [os.environ["HIRSEL"], address.netloc, owner.issuer(state, "hub")]
    record = state / "headless.json"
    if opts.step == "refusals":
        smoke.refusals(*args, None)
    else:
        source = smoke.tree(opts.tree, opts.package)
        if opts.step == "install":
            assert not record.exists()
            workbench.save(record, smoke.install(*args, source, None))
        else:
            smoke.upgrade(*args, json.loads(record.read_text()), source)
    print("Headless", opts.step, "passed", flush=True)


if __name__ == "__main__":
    main()
