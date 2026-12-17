"""Grant, use and revoke two Mosaic paint permissions for an external MCP client.

Run against an isolated general Agents installation with Mosaic opted in, no Codebase and
no provider. Set OS_STATE and HUB_URL as for tests/agent.py. The Mosaic board must be fresh.
No model request is made.
"""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time

from agent import birth, denied, manager, start
from installed import ROOT, as_owner, drive, hub, owner, workbench

MOSAIC = "mosaic"
PLACE_KEY = "mosaic-place"
NARROW, WIDE = "sketch_small", "paint_full"
SKETCH_CELLS = 16
OWNER = ["create", "inspect", "remove", "sessions", "permissions", "consent", "app_tools"]
EXTERNAL = {"main.app_tools", "main.app_call"}
REFUSALS = {"Unauthorized", "NotFound", "Conflict", "Invalid"}
POLL_S = 60
PAINTED = re.compile(r"Painted (\d+) cells as stroke (\d+)\. The board is now at version (\d+)\.")


def manifest(installation):
    """The reviewed rows the operator provisions, joined with the installed birth."""
    data = json.loads((ROOT / "mosaic/agent-tools.json").read_bytes())
    assert data["app"] == MOSAIC, data["app"]
    rows = {}
    for p in data["permissions"]:
        assert p["key"] not in rows, p["key"]
        rows[p["key"]] = dict(app=MOSAIC, birth=installation, key=p["key"], action=p["action"],
                              name=p["name"], description=p["description"], tool=p["tool"],
                              input=json.dumps(p["input"], separators=(",", ":")))
    assert rows[NARROW]["action"] == rows[WIDE]["action"] == "paint", rows
    assert rows[NARROW]["tool"] != rows[WIDE]["tool"]
    return rows


def installed_birth(state):
    with as_owner(state, os.environ["HUB_URL"], ["describe"]) as session:
        observed = session.call("main/describe", key=hub.name(PLACE_KEY))
    assert observed["active"] is True, observed
    return observed["child"]["value"]["reach"]["place"]["text"]


def comparable(row):
    return {**row, "input": json.loads(row["input"])}


def keyed(catalog):
    return {row["permission"]["key"]: row for row in catalog["allowed"]}


def catalog(user, session):
    return user.call("main/permissions", **session)


def consent(user, session, row, expected, allow):
    choice = dict(app=row["app"], birth=row["birth"], key=row["key"], expected=expected, allow=allow)
    return user.call("main/consent", session=session, choice=choice)


@contextmanager
def external(state, name, place):
    """The installed CLI mints its own credential. Nothing from the browser reaches it."""
    env = {k: v for k, v in os.environ.items() if not re.search(r"JWT|CREDENTIAL|TOKEN", k)}
    command = [str(ROOT / "run"), "--state", str(state), "agent-mcp", "--session", name, "--birth", place]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          encoding="utf-8", env=env) as proc:
        client = drive.Session(proc)
        try:
            client.initialize()
            yield client
        finally:
            proc.stdin.close()
        assert proc.wait() == 0, "The agent MCP bridge did not exit cleanly"


def subject(name, place):
    return sha256(f"personal\n{name}\n{place}".encode()).hexdigest()


def foreign(state, name, place, operations):
    """A valid external credential used against owner-only operations."""
    places = json.loads((state / "dev.json").read_text())
    token = owner.mcp_credential(owner.issuer(state, "agent"), "agent-mcp", subject(name, place))
    return drive.bridge(workbench.wire(places["agent"]), "AGENT_JWT_HEX",
                        ["main/" + op for op in operations], credential=token)


def strokes(cells, before, after):
    pixels = [{"at": at, "from": before, "to": after} for at in cells]
    return json.dumps({"pixels": pixels}, separators=(",", ":"))


def settle(client, request, tool, arguments):
    """Poll with the identical request. An unknown outcome is never retried under a new id."""
    deadline = time.monotonic() + POLL_S
    while True:
        outcome = client.call("main/app_call", request=request, tool=tool, arguments=arguments)
        if outcome["tag"] == "Waiting":
            assert time.monotonic() < deadline, f"{request} still waiting after {POLL_S} s"
            time.sleep(0.25)
            continue
        assert outcome["tag"] != "Unknown", f"Outcome of {request} unknown. Inspect Mosaic before any new request."
        return outcome


def painted(outcome, cells):
    assert outcome["tag"] == "Returned", outcome
    match = PAINTED.fullmatch(outcome["value"])
    assert match and int(match[1]) == cells, outcome
    return int(match[2]), int(match[3])


def refused(client, request, tool, arguments):
    try:
        outcome = settle(client, request, tool, arguments)
    except drive.Refused as error:
        assert error.outcome["tag"] in REFUSALS, error.outcome
        return error.outcome["tag"]
    assert outcome["tag"] == "Denied", outcome
    return outcome["value"]


def exercise(state):
    run = secrets.token_hex(6)
    installation = installed_birth(state)
    rows = manifest(installation)
    narrow, wide = rows[NARROW], rows[WIDE]
    with manager(state, "personal", OWNER) as user:
        prior = set(user.call("main/sessions"))
        name, other = "apps-" + run, "apps-other-" + run
        place, neighbor = start(user, name), start(user, other)
        session = {"name": name, "expected": place}
        sibling = {"name": other, "expected": neighbor}

        first = catalog(user, session)
        assert first["allowed"] == [], first
        assert sorted(map(comparable, first["available"]), key=lambda r: r["key"]) == \
            sorted(map(comparable, rows.values()), key=lambda r: r["key"])
        v0 = first["version"]
        with external(state, name, place["text"]) as client:
            assert client.call("main/app_tools") == []
            refused(client, "before-" + run, narrow["tool"], strokes([0], 0, 1))

        granted = consent(user, session, narrow, v0, True)
        assert granted["version"] == v0 + 1
        denied(user, {"Conflict"}, "consent", session=session,
               choice=dict(app=MOSAIC, birth=installation, key=WIDE, expected=v0, allow=True))
        assert keyed(catalog(user, session)).keys() == {NARROW}
        both = consent(user, session, wide, v0 + 1, True)
        assert both["version"] == v0 + 2
        grants = {key: row["grant"] for key, row in keyed(both).items()}
        assert grants == {NARROW: v0 + 1, WIDE: v0 + 2}, grants
        for key, row in keyed(both).items():
            assert row["active"] is True and comparable(row["permission"]) == comparable(rows[key]), row
        assert catalog(user, sibling)["allowed"] == []
        print("Owner consented to two keys on one paint action; a stale version was refused", flush=True)

        denied(user, {"Unauthorized"}, "app_tools")
        with foreign(state, name, place["text"], ["permissions", "consent"]) as intruder:
            denied(intruder, {"Unauthorized"}, "permissions", **session)
            denied(intruder, {"Unauthorized"}, "consent", session=session,
                   choice=dict(app=MOSAIC, birth=installation, key=NARROW, expected=v0 + 2, allow=False))
        assert catalog(user, session)["version"] == v0 + 2

        wide_cells = list(range(SKETCH_CELLS + 1))
        big = strokes(wide_cells, 0, 3)
        with external(state, name, place["text"]) as client:
            listed = client.request("tools/list", {})["tools"]
            assert {tool["name"] for tool in listed} == EXTERNAL, listed
            tools = client.call("main/app_tools")
            assert sorted(map(comparable, tools), key=lambda r: r["tool"]) == sorted(
                ({"tool": r["tool"], "description": r["description"], "input": json.loads(r["input"])}
                 for r in (narrow, wide)), key=lambda r: r["tool"]), tools

            limit = f"This permission paints at most {SKETCH_CELLS} cells per stroke; this stroke changes {len(wide_cells)}."
            assert settle(client, "narrow-" + run, narrow["tool"], big) == {"tag": "Denied", "value": limit}

            request = "wide-" + run
            stroke, version = painted(settle(client, request, wide["tool"], big), len(wide_cells))
            again = settle(client, request, wide["tool"], big)
            assert painted(again, len(wide_cells)) == (stroke, version)
            refused(client, request, wide["tool"], strokes(wide_cells, 0, 4))
            refused(client, request, narrow["tool"], big)
            print("Narrow key refused the large stroke, wide key painted it once, the identical request deduplicated",
                  flush=True)

            stale = (f"Nothing was painted: cells [{wide_cells[0]}] no longer hold the expected colour "
                     f"at board version {version}. Read the board and try again.")
            assert settle(client, "stale-" + run, narrow["tool"], strokes(wide_cells[:1], 0, 5)) == \
                {"tag": "Denied", "value": stale}
            assert painted(settle(client, "over-" + run, narrow["tool"], strokes(wide_cells[:1], 3, 5)), 1) == \
                (stroke + 1, version + 1)

        revoked = consent(user, session, wide, v0 + 2, False)
        assert revoked["version"] == v0 + 3
        assert {key: row["grant"] for key, row in keyed(revoked).items()} == {NARROW: v0 + 1}
        with external(state, name, place["text"]) as client:
            tools = client.call("main/app_tools")
            assert [comparable(t) for t in tools] == [
                {"tool": narrow["tool"], "description": narrow["description"], "input": json.loads(narrow["input"])}]
            refused(client, "revoked-" + run, wide["tool"], strokes(wide_cells[1:2], 3, 6))
            refused(client, request, wide["tool"], big)
            assert painted(settle(client, "sibling-" + run, narrow["tool"], strokes(wide_cells[1:2], 3, 7)), 1) == \
                (stroke + 2, version + 2)
        print("Revoked the wide key; its call changed nothing and the surviving sibling still paints", flush=True)

        with external(state, other, neighbor["text"]) as client:
            assert client.call("main/app_tools") == []
            refused(client, "other-" + run, narrow["tool"], strokes(wide_cells[2:3], 3, 8))
        with external(state, name, neighbor["text"]) as client:
            try:
                client.call("main/app_tools")
            except drive.Refused as error:
                assert error.outcome["tag"] in {"Unauthorized", "NotFound"}, error.outcome
            else:
                raise AssertionError("A mismatched birth listed tools")
        with external(state, name, place["text"]) as client:
            assert painted(settle(client, "after-" + run, narrow["tool"], strokes(wide_cells[2:3], 3, 9)), 1) == \
                (stroke + 3, version + 3)
        print("Another session and a mismatched birth reached no grant", flush=True)

        consent(user, session, narrow, v0 + 3, False)
        assert catalog(user, session)["allowed"] == []
        user.call("main/remove", **session)
        user.call("main/remove", **sibling)
        assert set(user.call("main/sessions")) == prior
        print("Revoked the remaining key and removed both sessions", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--installed", type=Path)
    args = cli.parse_args()
    exercise((args.installed or Path(os.environ["OS_STATE"])).absolute())
