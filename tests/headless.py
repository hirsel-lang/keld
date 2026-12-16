"""Run each half of the headless proof in a separate boot of the same private Hub."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

from installed import ROOT, owner, workbench

sys.path.insert(0, str(ROOT / "os"))
import smoke


def example(step):
    """Render the two releases without creating another workspace in the source tree."""
    root = ROOT / "tests/site"
    source = (root / "main.hirsel").read_bytes()
    if step == "upgrade":
        assert source.count(b"version") == 2 and source.count(b'"site"') == 1
        source = source.replace(b"version", b"release").replace(b'"site"', b'"second"')
    with tempfile.TemporaryDirectory() as work:
        directory = Path(work)
        for name in ("hirsel.hcfg", "hirsel.lock"):
            (directory / name).write_bytes((root / (name + ".in")).read_bytes())
        (directory / "main.hirsel").write_bytes(source)
        return smoke.tree(directory, ".")


def verify_version(reach, second):
    origin = workbench.reach_origin(reach)
    entry, expected = ("main/release", "second") if second else ("main/version", "site")
    command = [os.environ["HIRSEL"], "call", "--url", workbench.wire(origin), "--", entry]
    cut = json.loads(subprocess.check_output(command))
    assert cut["tag"] == "Cut" and cut["complete"] is True and cut["value"] == expected, cut
    print(entry, "answered", expected, "at", origin, flush=True)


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
        if opts.tree is None and opts.package != ".":
            cli.error("--package needs --tree")
        source = smoke.tree(opts.tree, opts.package) if opts.tree else example(opts.step)
        if opts.step == "install":
            assert not record.exists()
            saved = smoke.install(*args, source, None)
            workbench.save(record, saved)
            if not opts.tree:
                verify_version(saved["reach"], False)
        else:
            smoke.upgrade(*args, json.loads(record.read_text()), source,
                          verify=None if opts.tree else verify_version)
    print("Headless", opts.step, "passed", flush=True)


if __name__ == "__main__":
    main()
