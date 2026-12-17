"""Grant, use and revoke two Mosaic paint permissions for an external MCP client.

Run against an isolated general Agents installation with Mosaic opted in, no Codebase and
no provider. Set OS_STATE and HUB_URL as for tests/agent.py. The Mosaic board must be fresh.
Run begin, restart the same Hub, then run recover with the same private checkpoint.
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
import stat
import subprocess
import time

from agent import birth, denied, hub_revision, manager, start
from installed import ROOT, as_owner, drive, hub, owner, workbench

MOSAIC = "mosaic"
PLACE_KEY = "mosaic-place"
NARROW, WIDE = "sketch_small", "paint_full"
SKETCH_CELLS = 16
OWNER = ["create", "inspect", "remove", "sessions", "permissions", "consent", "app_tools"]
EXTERNAL = {"main.app_tools", "main.app_call"}
# Expected history in this fresh Store, independent of the agent's replies.
PAINTS = [
    ("Agent (full paint)", range(17), 0, 3),
    ("Agent (small sketch)", [0], 3, 5),
    ("Agent (small sketch)", [1], 3, 7),
    ("Agent (small sketch)", [2], 3, 9),
]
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


def installation(state):
    url = os.environ["HUB_URL"]
    with as_owner(state, url, ["reconcile"]) as session:
        return workbench.reviewed_reach(session, state, url, PLACE_KEY)


def records(reader, slot):
    cut = reader.cut("mosaic/" + slot)
    assert cut["basis"] == "live" and cut["value"] == {"tag": "Allowed"}, slot
    values = []
    for row in cut["rows"]:
        assert row["slot"] == slot and row["value"]["tag"] == "Some", slot
        values.append(row["value"]["value"])
    return values


def check_board(reader, count):
    """Check every cell, version and pixel transition via independent live queries."""
    board = records(reader, "board")
    history = records(reader, "strokes")
    assert len(history) == count and 0 <= count <= len(PAINTS), (len(history), count)
    cells = bytearray(24 * 18)
    requests = []
    for version, row in enumerate(sorted(history, key=lambda r: r["version"]), 1):
        device, indices, before, after = PAINTS[version - 1]
        assert row["version"] == version and row["device"] == device, version
        assert row["undoes"] == row["undone_by"] == hub.NONE
        assert row["pixels"] == [{"at": i, "from": before, "to": after} for i in indices], version
        assert len(bytes.fromhex(row["request"])) == 16 and row["request"] not in requests
        requests.append(row["request"])
        for i in indices:
            cells[i] = after
    assert board == ([{"version": count, "cells": cells.hex()}] if count else []), count
    return requests


def readback(state, reach, count):
    token = owner.mcp_credential(owner.issuer(state, MOSAIC), MOSAIC, "artist")
    url = workbench.wire(workbench.reach_origin(reach))
    with drive.bridge(url, "MOSAIC_JWT_HEX", [], credential=token) as reader:
        return check_board(reader, count)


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


def refused(client, request, tool, arguments, reason="Unauthorized"):
    denied(client, {reason}, "app_call", request=request, tool=tool, arguments=arguments)


def begin(state):
    run = secrets.token_hex(6)
    revision = hub_revision(state)
    reach = installation(state)
    readback(state, reach, 0)
    rows = manifest(reach["place"]["text"])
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
               choice=dict(app=MOSAIC, birth=wide["birth"], key=WIDE, expected=v0, allow=True))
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
                   choice=dict(app=MOSAIC, birth=narrow["birth"], key=NARROW, expected=v0 + 2, allow=False))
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

            readback(state, reach, 0)
            request = "wide-" + run
            stroke, version = painted(settle(client, request, wide["tool"], big), len(wide_cells))
            assert (stroke, version) == (0, 1)
            again = settle(client, request, wide["tool"], big)
            assert painted(again, len(wide_cells)) == (stroke, version)
            refused(client, request, wide["tool"], strokes(wide_cells, 0, 4), "Conflict")
            refused(client, request, narrow["tool"], big, "Conflict")
            readback(state, reach, 1)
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
            readback(state, reach, 2)
            assert painted(settle(client, "sibling-" + run, narrow["tool"], strokes(wide_cells[1:2], 3, 7)), 1) == \
                (stroke + 2, version + 2)
        requests = readback(state, reach, 3)
        assert hub_revision(state) == revision
        return dict(run=run, revision=revision, reach=reach, session=session, sibling=sibling,
                    prior=sorted(prior), revoked=revoked, requests=requests)


def recover(state, proof):
    assert hub_revision(state) != proof["revision"], "Restart the same isolated Hub first"
    reach = installation(state)
    assert reach == proof["reach"]
    run, session, sibling = proof["run"], proof["session"], proof["sibling"]
    name, place = session["name"], session["expected"]
    other, neighbor = sibling["name"], sibling["expected"]
    revoked = proof["revoked"]
    available = {p["key"]: p for p in revoked["available"]}
    narrow, wide = available[NARROW], available[WIDE]
    assert readback(state, reach, 3) == proof["requests"]
    with manager(state, "personal", OWNER) as user:
        assert birth(user, name) == place and birth(user, other) == neighbor
        assert catalog(user, session) == revoked
        assert catalog(user, sibling)["allowed"] == []
        with external(state, name, place["text"]) as client:
            assert [t["tool"] for t in client.call("main/app_tools")] == [narrow["tool"]]
            refused(client, "wide-" + run, wide["tool"], strokes(range(17), 0, 3))
            refused(client, "late-" + run, wide["tool"], strokes([2], 3, 8))
            assert painted(settle(client, "sibling-" + run, narrow["tool"], strokes([1], 3, 7)), 1) == (2, 3)
        assert readback(state, reach, 3) == proof["requests"]
        with external(state, other, neighbor["text"]) as client:
            assert client.call("main/app_tools") == []
            refused(client, "other-" + run, narrow["tool"], strokes([2], 3, 8))
        with external(state, name, neighbor["text"]) as client:
            try:
                client.call("main/app_tools")
            except drive.Refused as error:
                assert error.outcome["tag"] in {"Unauthorized", "NotFound"}, error.outcome
            else:
                raise AssertionError("A mismatched birth listed tools")
        with external(state, name, place["text"]) as client:
            assert painted(settle(client, "after-" + run, narrow["tool"], strokes([2], 3, 9)), 1) == (3, 4)
        print("Another session and a mismatched birth reached no grant", flush=True)

        requests = readback(state, reach, 4)
        assert requests[:3] == proof["requests"]
        # A new grant must not inherit requests made under withdrawn authority.
        fresh = consent(user, session, wide, revoked["version"], True)
        assert keyed(fresh)[WIDE]["grant"] == fresh["version"] == revoked["version"] + 1
        assert keyed(fresh)[NARROW] == keyed(revoked)[NARROW]
        with external(state, name, place["text"]) as client:
            assert {t["tool"] for t in client.call("main/app_tools")} == {narrow["tool"], wide["tool"]}
            refused(client, "wide-" + run, wide["tool"], strokes(range(17), 0, 3), "Conflict")
        withdrawn = consent(user, session, wide, fresh["version"], False)
        assert withdrawn["allowed"] == revoked["allowed"]
        consent(user, session, narrow, withdrawn["version"], False)
        assert catalog(user, session)["allowed"] == []
        with external(state, name, place["text"]) as client:
            assert client.call("main/app_tools") == []
            refused(client, "ended-" + run, narrow["tool"], strokes([3], 3, 2))
        assert readback(state, reach, 4) == requests
        user.call("main/remove", **session)
        replacement = start(user, name)
        assert replacement != place
        assert catalog(user, {"name": name, "expected": replacement})["allowed"] == []
        with external(state, name, place["text"]) as client:
            denied(client, {"Unauthorized"}, "app_tools")
        user.call("main/remove", name=name, expected=replacement)
        user.call("main/remove", **sibling)
        assert set(user.call("main/sessions")) == set(proof["prior"])
        print("Revoked the remaining key and removed both sessions", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    if not __debug__:
        cli.error("Run with assertions enabled")
    cli.add_argument("step", choices=["begin", "recover"])
    cli.add_argument("checkpoint", type=Path)
    args = cli.parse_args()
    state = Path(os.environ["OS_STATE"]).absolute()
    if args.step == "begin":
        if args.checkpoint.resolve().is_relative_to(ROOT) or args.checkpoint.exists() or args.checkpoint.is_symlink():
            cli.error("Use a fresh checkpoint outside the source tree")
        owner.private_path(args.checkpoint.parent, stat.S_ISDIR)
        workbench.save(args.checkpoint, begin(state))
        print("Verified three durable strokes and selective revocation. Restart this Hub before recovery.")
    else:
        owner.private_path(args.checkpoint, stat.S_ISREG)
        recover(state, json.loads(args.checkpoint.read_bytes()))
