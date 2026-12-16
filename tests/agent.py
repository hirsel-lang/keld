"""Check the real delegated session class. No model request is made by this test."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import sys

from installed import as_owner, drive, owner, workbench
from receipts import confirm_reply, lose_reply

OPERATIONS = ["create", "inspect", "fork", "remove", "sessions", "status", "transcript", "attach", "cancel"]
NONE = {"tag": "None"}


@contextmanager
def manager(state, subject, operations):
    places = json.loads((state / "dev.json").read_text())
    token = owner.issue(owner.issuer(state, "agent"), "hirsel-os", "agent", subject)
    previous = os.environ.get("AGENT_JWT_HEX")
    os.environ["AGENT_JWT_HEX"] = token.encode().hex()
    try:
        with drive.bridge(workbench.wire(places["agent"]), "AGENT_JWT_HEX",
                          ["main/" + op for op in operations]) as client:
            yield client
    finally:
        if previous is None:
            del os.environ["AGENT_JWT_HEX"]
        else:
            os.environ["AGENT_JWT_HEX"] = previous


def denied(client, allowed, entry, **args):
    try:
        client.call("main/" + entry, **args)
    except drive.Refused as error:
        assert error.outcome["tag"] in allowed, error.outcome
        return
    raise AssertionError(f"{entry} unexpectedly accepted")


def birth(client, name):
    observation = client.call("main/inspect", arg=name)
    assert type(observation["activation"]) is int
    return observation["place"]


def start(client, name):
    opened = client.call("main/create", name=name, system=NONE)
    identity = birth(client, name)
    assert opened == {"name": name, "place": identity["text"]}
    return identity


def begin_fork(state):
    run = secrets.token_hex(6)
    with manager(state, "first-" + run, OPERATIONS) as first, manager(state, "second-" + run, OPERATIONS) as other:
        assert first.call("main/sessions") == [] and other.call("main/sessions") == []
        original = start(first, "work")
        assert start(first, "work") == original
        assert first.call("main/sessions") == ["work"] and other.call("main/sessions") == []
        denied(other, {"NotFound", "Unauthorized"}, "inspect", arg="work")
        neighbor = start(other, "work")
        assert neighbor != original
        denied(other, {"Unauthorized"}, "remove", name="work", expected=original)
        assert birth(other, "work") == neighbor
        print("Tenant partition, inspected birth, replayed create and guarded remove passed", flush=True)

        source = {"name": "work", "expected": original}
        status = first.call("main/status", **source)
        assert status["active"] == NONE
        branch = {"from": "work", "name": "branch", "expected_source": original,
                  "version": status["version"], "request_id": secrets.token_hex(16)}
        denied(first, {"Invalid"}, "fork", **dict(branch, request_id="00"))
        lost = lose_reply(first, "main/fork", **branch)
        with manager(state, "first-" + run, ["inspect", "sessions"]) as observer:
            child = birth(observer, "branch")
            assert set(observer.call("main/sessions")) == {"work", "branch"}
        assert child not in (original, neighbor)
        return dict(run=run, branch=branch, child=child, neighbor=neighbor,
                    next_pos=status["next_pos"], lost=lost)


def replay(first, proof):
    branch = proof["branch"]
    receipt = first.call("main/fork", **branch)
    confirm_reply(proof["lost"], receipt)
    assert receipt["name"] == "branch" and receipt["place"] == proof["child"]["text"]
    assert len(bytes.fromhex(receipt["cut"])) == 101
    assert birth(first, "branch") == proof["child"]
    return receipt


def recover_fork(state, proof, *, restarted=False):
    run, branch = proof["run"], proof["branch"]
    original = branch["expected_source"]
    source = {"name": "work", "expected": original}
    child, neighbor = proof["child"], proof["neighbor"]
    with manager(state, "first-" + run, OPERATIONS) as first, manager(state, "second-" + run, OPERATIONS) as other:
        assert birth(first, "work") == original and birth(first, "branch") == child
        assert set(first.call("main/sessions")) == {"work", "branch"}
        assert other.call("main/sessions") == ["work"] and birth(other, "work") == neighbor
        if not restarted:
            replay(first, proof)
        copy = first.call("main/status", name="branch", expected=child)
        assert copy["active"] == NONE and copy["next_pos"] == proof["next_pos"]
        first.call("main/remove", name="work", expected=original)
        first.call("main/remove", name="work", expected=original)
        assert first.call("main/sessions") == ["branch"]
        receipt = replay(first, proof)
        assert replay(first, proof) == receipt
        denied(first, {"Conflict"}, "fork", **dict(branch, name="different"))
        denied(first, {"Conflict"}, "fork", **dict(branch, version=branch["version"] + 1))
        assert first.call("main/sessions") == ["branch"]
        print("Recovered the exact lost fork and retained cut after source removal", proof["lost"], flush=True)
        replacement = start(first, "work")
        assert replacement != original and replacement != child
        assert replay(first, proof) == receipt
        denied(first, {"Unauthorized"}, "remove", name="work", expected=original)
        denied(first, {"Conflict"}, "status", **source)
        denied(first, {"Conflict"}, "transcript", session=source, limit=1, **{"from": 0})
        denied(first, {"Conflict"}, "cancel", session=source, run=0)
        denied(first, {"Conflict"}, "attach", session=source,
               access={"url": "ws://localhost:9000/hirsel", "token": "00", "compiler": NONE})
        assert first.call("main/status", name="work", expected=replacement)["last"] == NONE
        assert birth(first, "work") == replacement
        assert birth(first, "branch") == child and birth(other, "work") == neighbor
        first.call("main/remove", name="work", expected=replacement)
        first.call("main/remove", name="branch", expected=child)
        other.call("main/remove", name="work", expected=neighbor)
        assert first.call("main/sessions") == [] and other.call("main/sessions") == []
        print("Independent branch, same-name replacement and clean removal passed", flush=True)


def hub_revision(state):
    with as_owner(state, os.environ["HUB_URL"], ["list_apps"]) as session:
        return session.call("main/list_apps", after=NONE, limit=1)["revision"]


def browser(state, path):
    from places import access, private_dir
    from selfhost import read

    work = private_dir(path)
    places = json.loads((state / "dev.json").read_text())
    change = "session-check-" + secrets.token_hex(4)
    profile = workbench.sign_in(state, places)
    pair = json.dumps([profile["codebase"]["url"], change], separators=(",", ":")).encode()
    prefix = "dev_" + sha256(pair).hexdigest()[:24] + "_"
    name = prefix + secrets.token_hex(16)
    with access(state, places, "owner", ["open_change"]) as project:
        head = read(project, "head", "main")
        assert project.call("codebase/open_change", name=change, target="main") == head
    with manager(state, "dev", ["sessions", "create", "inspect"]) as user:
        prior = set(user.call("main/sessions"))
        assert not any(n.startswith(prefix) for n in prior)
        original = start(user, name)
    workbench.save(work / "session.json", dict(change=change, name=name, birth=original["text"]))
    login = work / "profile.json"
    workbench.save(login, profile)
    try:
        print("Browser ready", flush=True)
        if sys.stdin.readline().rstrip() != "verified":
            raise RuntimeError("The session check did not complete")
    finally:
        login.unlink(missing_ok=True)
    with manager(state, "dev", ["sessions", "inspect", "status", "remove"]) as user:
        assert set(user.call("main/sessions")) == prior | {name}
        assert birth(user, name) == original
        status = user.call("main/status", name=name, expected=original)
        assert status["last"] == NONE and status["active"] == NONE
        user.call("main/remove", name=name, expected=original)
        assert set(user.call("main/sessions")) == prior
    with access(state, places, "owner", []) as project:
        assert read(project, "head", "main") == head
        assert read(project, "change", change)["tip"] == head
    print("MCP confirmed the surviving parent, original project and no model turn", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--browser", type=Path, help="directory for the session check and temporary login")
    mode.add_argument("--park-fork", type=Path, help="save the original request and stop before recovery")
    mode.add_argument("--recover-fork", type=Path, help="recover a parked fork after restarting the same Hub")
    cli.add_argument("--installed", type=Path)
    args = cli.parse_args()
    state = args.installed or Path(os.environ["OS_STATE"])
    if args.browser:
        browser(state, args.browser)
    elif args.park_fork:
        if args.park_fork.exists():
            cli.error("Use a new path for the pending fork")
        revision = hub_revision(state)
        proof = begin_fork(state)
        assert hub_revision(state) == revision
        workbench.save(args.park_fork, dict(proof, hub=revision))
        print("Dropped the fork reply and confirmed the branch through a new connection", flush=True)
    elif args.recover_fork:
        proof = json.loads(args.recover_fork.read_bytes())
        assert hub_revision(state) != proof["hub"], "Restart the Hub before recovering the fork"
        recover_fork(state, proof, restarted=True)
    else:
        recover_fork(state, begin_fork(state))
