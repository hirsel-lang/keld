"""Run one stage against the same local Hub and check the catalog across restarts."""
from __future__ import annotations

import argparse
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


TEMPLATES = {"hub/agents": "agent", "hub/sessions": "session", "hub/compilers": "analysis", "hub/accounts": "accounts"}


def prepared(output, target, recipe):
    hub_key, param = target.split("/")
    rows = [json.loads(line)["payload"] for line in output.splitlines()]
    assert rows and rows[-1]["outcome"]["kind"] == "ClassPrepared", rows
    assert not any(row.get("state") or row.get("event") in ("child", "address") for row in rows)
    events = [row for row in rows if row.get("event") == "class-prepared"]
    assert events == [{"event": "class-prepared", "member": hub_key, "class": param, "recipe": recipe}], events


def prepare(args):
    template = TEMPLATES[args.prepare_class]
    if template not in distribution.templates(distribution.selection(args.state)):
        raise ValueError(f"The prepared composition has no {args.prepare_class} class")
    receipt = json.loads((args.state / f"{template}.recipe.json").read_bytes())
    assert receipt["template"] == template
    command = [ROOT / "run", "--state", args.state, "start", "--agents", "--json", "--port", str(args.port),
               "--approve-classes", args.approve_classes, "--prepare-class", args.prepare_class]
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
    print(result.stdout, end="", flush=True)
    result.check_returncode()
    prepared(result.stdout, args.prepare_class, receipt["recipe"])
    print("Confirmed only", args.prepare_class, "was prepared. No process served.", flush=True)


def as_owner(state, url, operations):
    token = owner.mcp_credential(owner.issuer(state, "hub"), "hub", "admin")
    return drive.bridge(url, "HUB_JWT_HEX", ["main/" + op for op in operations], credential=token)


def services(state, agents):
    if not agents:
        return []
    return ["agent", *(["compiler"] if distribution.selection(state)["dev"] else []), "accounts"]


def fixture(args):
    workspace = owner.prepare(args.state, agents=args.agents)
    flags = [*owner.launch_limits(args.state, args.agents), "--port", str(args.port)]
    if args.approve_classes:
        flags.extend(["--approve-classes", args.approve_classes])
    log = args.state / f"installed-{os.getpid()}.log"
    print("Serving log", log, flush=True)
    inputs = distribution.launch_args(args.state) if args.agents else ["."]
    with serving(workspace, log, *flags, inputs=inputs) as address:
        url = workbench.wire(address)
        assert url == f"ws://127.0.0.1:{args.port}/hirsel", url
        with as_owner(args.state, url, ["list_apps"]) as session:
            page = session.call("main/list_apps", after=hub.NONE, limit=64)
            assert page["services"] == services(args.state, args.agents), page["services"]
            print("Catalog", len(page["children"]), "applications,", page["services"], flush=True)
        print("Hub ready", flush=True)
        if sys.stdin.readline().rstrip() != "verified":
            raise RuntimeError("The installed application check did not complete")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path)
    parser.add_argument("--agents", action="store_true", help="serve the prepared Agents composition")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--approve-classes")
    parser.add_argument("--prepare-class", choices=TEMPLATES)
    parser.add_argument("--host-only", action="store_true")
    parser.add_argument("--consumer", type=Path)
    argv = sys.argv[1:]
    split = argv.index("--command") if "--command" in argv else len(argv)
    args = parser.parse_args(argv[:split])
    args.command = argv[split+1:]
    args.state = args.state.absolute()
    os.umask(0o077)
    if args.prepare_class:
        if not (args.agents and args.approve_classes) or args.host_only or args.command:
            parser.error("Class preparation needs --agents, --approve-classes and no launch or client")
        return prepare(args)
    if args.host_only:
        return fixture(args)
    if not args.consumer or not args.command:
        parser.error("Provide a bounded consumer runner and a client command")
    cmd = [args.consumer, "--", sys.executable, "-B", ROOT / "tests/installed.py",
           args.state, "--host-only", "--port", str(args.port)]
    if args.approve_classes:
        cmd.extend(["--approve-classes", args.approve_classes])
    if args.agents:
        cmd.append("--agents")
    with process(cmd, os.environ) as child:
        expect(child, "Hub ready")
        owner.private_path(args.state, stat.S_ISDIR)
        env = dict(os.environ, HUB_URL=f"ws://127.0.0.1:{args.port}/hirsel", OS_STATE=str(args.state))
        subprocess.run(args.command, env=env, check=True)
        print("verified", file=child.stdin, flush=True)


if __name__ == "__main__":
    main()
