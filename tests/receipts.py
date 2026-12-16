"""Fault injection for the local bridge. Discard a single actual JSON-RPC response."""
from types import SimpleNamespace
import json

from places import Unconfirmed
from drive import Session


def lose_reply(client, operation, **arguments):
    """Send exactly once. Discard the matching envelope before the client decodes a fate."""
    lost = False
    expected = client.serial + 1

    def replies():
        nonlocal lost
        for line in client.proc.stdout:
            if json.loads(line).get("id") == expected:
                lost = True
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
        return
    raise AssertionError("The reply reached the caller")
