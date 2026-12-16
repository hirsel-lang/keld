"""Local native fixtures. Run from a private scratch directory with a matching installed kit."""

from contextlib import contextmanager
import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "dev/codebase/tools")]

import bundle
import codebase
from drive import bridge, Refused, Unconfirmed
from owner import issue, issuer
import workbench


@contextmanager
def serving(project, log, *flags, inputs=(".",)):
    program = os.environ.get("HIRSEL", "hirsel")
    host = Path(os.environ["HIRSEL_PLACE_TEST_HOST"]) / "platform_main"
    command = [program, "dev", *inputs, "--json", "--no-reload", "--platform-host", str(host), *flags]
    with log.open("x") as out, subprocess.Popen(command, cwd=project, stdin=subprocess.DEVNULL,
                                               stdout=subprocess.PIPE, stderr=out, text=True) as proc:
        try:
            for line in proc.stdout:
                print(line.rstrip(), file=out, flush=True)
                message = json.loads(line)
                payload = message.get("payload") or {}
                if payload.get("state") == "Failed" or message["kind"] == "refusal":
                    raise RuntimeError(f"Native fixture failed to start. Read {log}")
                if payload.get("service") == "public":
                    address = payload["address"]
                    if not re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]*", address):
                        raise RuntimeError("The fixture must serve on loopback")
                    yield "http://" + address
                    break
            else:
                raise RuntimeError(f"No public address, exit {proc.wait()}. Read {log}")
        finally:
            if proc.poll() is None:
                name = subprocess.run(["ps", "-o", "comm=", "-p", str(proc.pid)], text=True,
                                      capture_output=True).stdout.strip()
                if name == "hirsel":
                    proc.send_signal(signal.SIGINT)
            for line in proc.stdout:
                print(line.rstrip(), file=out)
            result = proc.wait()
        if result:
            raise RuntimeError(f"dev exit {result}. Read {log}")


@contextmanager
def project(state, browser, resume=False):
    key = issuer(state, "codebase", create=not resume)
    workspace = state / "codebase-src"
    if not resume:
        workbench.stage(ROOT / "dev/codebase", workspace,
                        {"place/trust.hirsel": workbench.trust(key, browser)})
    elif (workspace / "place/trust.hirsel").read_bytes() != workbench.trust(key, browser):
        raise ValueError("The installed verifier or browser origin has changed")
    log = state / f"codebase-{os.getpid()}.log"
    with serving(workspace / "place", log) as url:
        yield {"project": "Hirsel OS", "desktop": browser, "codebase": url}


@contextmanager
def access(state, places, user, operations):
    token = issue(issuer(state, "codebase"), "hirsel-os", "codebase", user)
    os.environ["CODEBASE_CREDENTIAL"] = token.encode().hex()
    try:
        with bridge(workbench.wire(places["codebase"]), "CODEBASE_CREDENTIAL",
                    ["codebase/" + op for op in operations]) as client:
            yield client
    finally:
        del os.environ["CODEBASE_CREDENTIAL"]


LINKS = {"alias": ("Symlink", b"run"), "run": ("Executable", b"#!/bin/sh\nexit 0\n")}
INDEPENDENT = {"notes": ("Regular", b"An independent edit.\r\n")}


def prepare_rebase(client):
    base = client.call("codebase/create_target", name="tools")
    for name, tree in (("retain-modes", LINKS), ("add-notes", INDEPENDENT)):
        assert client.call("codebase/open_change", name=name, target="tools") == base
        digests = {path: codebase.upload(client, data) for path, (_, data) in tree.items()}
        reply = client.call("codebase/write", change=name, expected=base, onto={"tag": "None"},
                            edits=codebase.edits_for([], tree, digests))
        assert reply["tag"] == "Saved" and reply["value"]["rev"] == codebase.local_digest(tree)
    proposal = client.call("codebase/propose", change="add-notes", expected=reply["value"])
    head = client.call("codebase/land", target="tools", proposal=proposal, expected=base)
    assert head["rev"] == codebase.local_digest(INDEPENDENT)


def check_rebase(client, state):
    head = codebase.found(client.read("codebase/read_head", "tools"), "head")
    change = codebase.found(client.read("codebase/read_change", "retain-modes"), "change")
    assert change["base"] == head and head["rev"] == codebase.local_digest(INDEPENDENT)
    assert change["tip"]["rev"] == codebase.local_digest(INDEPENDENT | LINKS)
    assert change["tip"]["generation"] == 2
    codebase.export(client, change["tip"]["rev"], state / "rebased")
    assert codebase.scan(state / "rebased", set()) == INDEPENDENT | LINKS
    print("Rebase preserved the link, executable, independent CRLF bytes and target", flush=True)


def seed(state, places):
    """Populate real Codebase rows over MCP, with a binary, an executable and a deletion."""
    with access(state, places, "owner", ["create_target", "open_change", "put_parts", "put_file",
                                          "write", "propose", "land"]) as client:
        base = client.call("codebase/create_target", name="main")
        assert base["rev"] == codebase.local_digest({})
        assert codebase.found(client.read("codebase/read_head", "main"), "main") == base
        assert client.call("codebase/open_change", name="import", target="main")["rev"] == base["rev"]
        print("Created target and named change", flush=True)
        tree = {"app.hirsel": ("Regular", (ROOT / "os/app.hirsel").read_bytes()),
                "hub/main.hirsel": ("Regular", (ROOT / "os/hub/main.hirsel").read_bytes()),
                "hub/lifecycle.hirsel": ("Regular", (ROOT / "os/hub/lifecycle.hirsel").read_bytes()),
                "hub/publication.hirsel": ("Regular", (ROOT / "os/hub/publication.hirsel").read_bytes()),
                "run": ("Executable", (ROOT / "run").read_bytes()),
                "notes": ("Regular", b""),
                "raw": ("Regular", bytes(range(256))*66)}
        digests = {name: codebase.upload(client, data) for name, (_, data) in tree.items()}
        tip = codebase.found(client.read("codebase/read_change", "import"), "import")["tip"]
        write = client.call("codebase/write", change="import", expected=tip, onto={"tag": "None"},
                            edits=codebase.edits_for([], tree, digests))
        assert write["tag"] == "Saved" and write["value"]["rev"] == codebase.local_digest(tree)
        first = write["value"]
        data = tree.pop("raw")[1]
        assert codebase.fetch(client, digests["raw"]) == data
        start = codebase.listing(client, first["rev"])
        write = client.call("codebase/write", change="import", expected=first, onto={"tag": "None"},
                            edits=codebase.edits_for(start, tree, digests))
        assert write["tag"] == "Saved" and write["value"]["rev"] == codebase.local_digest(tree)
        proposal = client.call("codebase/propose", change="import", expected=write["value"])
        head = client.call("codebase/land", target="main", proposal=proposal, expected=base)
        assert head["rev"] == write["value"]["rev"]
        codebase.export(client, head["rev"], state / "export")
        assert codebase.scan(state / "export", set()) == tree
        client.call("codebase/open_change", name="application-policy", target="main")
        prepare_rebase(client)
        print("Guarded write, binary readback, delete, proposal, landing and exact export passed", flush=True)
    with access(state, places, "agent:dev", ["land"]) as agent:
        try:
            agent.call("codebase/land", target="main", proposal=proposal, expected=base)
        except Refused as error:
            assert error.outcome["tag"] == "Forbidden", error
        else:
            raise AssertionError("The agent could land")
    return head


def private_dir(name):
    os.umask(0o077)
    state = Path(name).absolute()
    if state.resolve().is_relative_to(ROOT):
        raise ValueError("Choose a private scratch directory outside the checkout")
    state.mkdir(mode=0o700, parents=True)
    return state


if __name__ == "__main__":
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("work")
    options.add_argument("--browser", action="store_true", help="coordinate with the separate browser runner")
    options.add_argument("--resume", action="store_true", help="use an existing seeded native place")
    args = options.parse_args()
    state = Path(args.work).absolute() if args.resume else private_dir(args.work)
    with project(state, "http://127.0.0.1:31217", args.resume) as places:
        if args.resume:
            with access(state, places, "owner", []) as client:
                before = codebase.found(client.read("codebase/read_head", "main"), "head")
                assert before["rev"] == codebase.local_digest(codebase.scan(state / "export", set()))
        else:
            before = seed(state, places)
        if args.browser:
            profile = state / "profile.json"
            workbench.save(profile, workbench.sign_in(state, places))
            try:
                print("Browser ready", flush=True)
                if sys.stdin.readline().rstrip() != "verified":
                    raise RuntimeError("The browser test did not complete")
            finally:
                profile.unlink(missing_ok=True)
            with access(state, places, "owner", []) as client:
                change = codebase.found(client.read("codebase/read_change", "application-policy"), "change")
                assert change["tip"]["rev"] != before["rev"]
                assert change["tip"]["generation"] == before["generation"] + 1
                assert codebase.found(client.read("codebase/read_head", "main"), "head") == before
                codebase.export(client, change["tip"]["rev"], state / "review")
                original = codebase.scan(state / "export", set())
                original["app.hirsel"] = ("Regular", b"// A reviewed application policy.\n" +
                                         original["app.hirsel"][1])
                assert codebase.scan(state / "review", set()) == original
                check_rebase(client, state)
                print("Independent MCP readback of browser edit and unchanged head passed", flush=True)
