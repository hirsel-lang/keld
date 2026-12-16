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
    """Send exactly once. Discard the matching envelope before the client decodes a fate."""
    lost = None
    expected = client.serial + 1

    def replies():
        nonlocal lost
        for line in client.proc.stdout:
            msg = json.loads(line)
            if msg.get("id") == expected:
                outcome = msg["result"]["structuredContent"]
                lost = {"deliveryVersion": outcome["deliveryVersion"],
                        "digest": sha256(encoded(outcome).encode()).hexdigest()}
                return
            yield line

    fault = Session(SimpleNamespace(stdin=client.proc.stdin, stdout=replies()))
    fault.serial = client.serial
    try:
        fault.call(operation, **arguments)
    except Unconfirmed as error:
        assert lost and isinstance(error.__cause__, EOFError)
        assert fault.serial == expected
        client.serial = expected
        return lost
    raise AssertionError("The reply reached the caller")
