"""Fault injection for the local bridge. Discard a single actual JSON-RPC response."""
from hashlib import sha256
from types import SimpleNamespace
import json

from drive import Session, Unconfirmed
from owner import encoded


def confirm_reply(witness, value):
    # A new connection can deliver the same application receipt at a later Store version.
    fate = {"deliveryVersion": witness["deliveryVersion"], "tag": "Returned",
            "value": {"tag": "Ok", "value": value}}
    digest = sha256(encoded(fate).encode()).hexdigest()
    assert digest == witness["digest"], "The recovered result differs from the lost reply"


def lose_reply(client, operation, **arguments):
    """Send once. Drop a successful receipt only, leaving refusals visible to the caller."""
    lost = None
    expected = client.serial + 1

    def replies():
        nonlocal lost
        for line in client.proc.stdout:
            msg = json.loads(line)
            if msg.get("id") == expected:
                result = msg.get("result", {})
                outcome = result.get("structuredContent", {})
                if (result.get("isError") or outcome.get("tag") != "Returned"
                        or outcome.get("value", {}).get("tag") != "Ok"):
                    yield line
                    return
                lost = {"deliveryVersion": outcome["deliveryVersion"],
                        "digest": sha256(encoded(outcome).encode()).hexdigest()}
                return
            yield line

    fault = Session(SimpleNamespace(stdin=client.proc.stdin, stdout=replies()))
    fault.serial = client.serial
    try:
        fault.call(operation, **arguments)
    except Unconfirmed as error:
        if not lost:
            raise
        assert isinstance(error.__cause__, EOFError)
        assert fault.serial == expected
        return lost
    finally:
        client.serial = fault.serial
    raise AssertionError("The reply reached the caller")
