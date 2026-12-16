"""Check the real delegated session class. No model request is made by this test."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets

from installed import drive, owner, workbench

OPERATIONS = ["create", "inspect", "fork", "remove", "sessions", "status", "transcript", "attach"]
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


def exercise(state):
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

        status = first.call("main/status", arg="work")
        assert status["active"] == NONE
        branch = {"from": "work", "name": "branch", "expected_source": original,
                  "version": status["version"], "request_id": secrets.token_hex(16)}
        denied(first, {"Invalid"}, "fork", **dict(branch, request_id="00"))
        receipt = first.call("main/fork", **branch)
        child = birth(first, "branch")
        assert child != original and receipt["place"] == child["text"]
        assert receipt["name"] == "branch" and len(bytes.fromhex(receipt["cut"])) == 101
        assert first.call("main/fork", **branch) == receipt
        assert set(first.call("main/sessions")) == {"work", "branch"}
        assert other.call("main/sessions") == ["work"]
        copy = first.call("main/status", arg="branch")
        assert copy["active"] == NONE and copy["next_pos"] == status["next_pos"]
        denied(first, {"Conflict"}, "fork", **dict(branch, name="different"))
        print("Retained cut, stable fork receipt, changed intent and visible child passed", flush=True)
        first.call("main/remove", name="work", expected=original)
        first.call("main/remove", name="work", expected=original)
        assert first.call("main/sessions") == ["branch"]
        replacement = start(first, "work")
        assert replacement != original and replacement != child
        denied(first, {"Unauthorized"}, "remove", name="work", expected=original)
        assert birth(first, "work") == replacement
        assert birth(first, "branch") == child and birth(other, "work") == neighbor
        first.call("main/remove", name="work", expected=replacement)
        first.call("main/remove", name="branch", expected=child)
        other.call("main/remove", name="work", expected=neighbor)
        assert first.call("main/sessions") == [] and other.call("main/sessions") == []
        print("Independent branch, same-name replacement and clean removal passed", flush=True)


if __name__ == "__main__":
    exercise(Path(os.environ["OS_STATE"]))
