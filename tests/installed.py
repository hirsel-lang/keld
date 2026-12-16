"""Run one stage against the same local Hub and check the catalog across restarts."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

from places import ROOT, serving, workbench
import drive
import distribution
import hub
import owner
from roundtrip import expect, process


@contextmanager
def as_owner(state, url, operations):
    key = owner.issuer(state, "hub")
    os.environ["HUB_JWT_HEX"] = owner.issue(key, "hirsel-os", "hub", "admin").encode().hex()
    try:
        with drive.bridge(url, "HUB_JWT_HEX", ["main/" + op for op in operations]) as client:
            yield client
    finally:
        del os.environ["HUB_JWT_HEX"]


def fixture(args):
    workspace = owner.prepare(args.state, dev=args.dev)
    flags = ["--port", str(args.port)]
    if args.approve_classes:
        flags.extend(["--approve-classes", args.approve_classes])
    log = args.state / f"installed-{os.getpid()}.log"
    print("Serving log", log, flush=True)
    inputs = distribution.dev_args(args.state) if args.dev else ["."]
    with serving(workspace, log, *flags, inputs=inputs) as address:
        url = workbench.wire(address)
        assert url == f"ws://127.0.0.1:{args.port}/hirsel", url
        with as_owner(args.state, url, ["list_apps"]) as session:
            page = session.call("main/list_apps", after=hub.NONE, limit=64)
            assert page["services"] == (["agent", "compiler"] if args.dev else []), page["services"]
            print("Catalog", len(page["children"]), "applications,", page["services"], flush=True)
        print("Hub ready", flush=True)
        if sys.stdin.readline().rstrip() != "verified":
            raise RuntimeError("The installed application check did not complete")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path)
    parser.add_argument("--dev", action="store_true")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--approve-classes")
    parser.add_argument("--host-only", action="store_true")
    parser.add_argument("--consumer", type=Path)
    argv = sys.argv[1:]
    split = argv.index("--command") if "--command" in argv else len(argv)
    args = parser.parse_args(argv[:split])
    args.command = argv[split+1:]
    args.state = args.state.absolute()
    os.umask(0o077)
    if args.host_only:
        return fixture(args)
    if not args.consumer or not args.command:
        parser.error("Provide a bounded consumer runner and a client command")
    cmd = [args.consumer, "--", sys.executable, "-B", ROOT / "tests/installed.py",
           args.state, "--host-only", "--port", str(args.port)]
    if args.approve_classes:
        cmd.extend(["--approve-classes", args.approve_classes])
    if args.dev:
        cmd.append("--dev")
    with process(cmd, os.environ) as child:
        expect(child, "Hub ready")
        owner.private_path(args.state, stat.S_ISDIR)
        env = dict(os.environ, HUB_URL=f"ws://127.0.0.1:{args.port}/hirsel", OS_STATE=str(args.state))
        subprocess.run(args.command, env=env, check=True)
        print("verified", file=child.stdin, flush=True)


if __name__ == "__main__":
    main()
