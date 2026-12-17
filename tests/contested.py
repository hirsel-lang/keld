"""Exercise an owner confirmation while a separate author replaces its proposal."""
import secrets
import sys

from places import access, codebase, workbench
from owner import issue, issuer
from receipts import confirm_reply, lose_reply
from selfhost import read

PATH = "review-check.txt"
FIRST = b"A reviewed first draft.\n"
SECOND = b"A replacement needs fresh review.\n"
OTHER = b"A competing draft that must survive.\n"


def review(state, places, source, work):
    name = "review-check-" + secrets.token_hex(4)
    tree = codebase.scan(source, set())
    assert PATH not in tree
    author = "agent:reviewer"
    with access(state, places, author, ["open_change", "put_parts", "put_file", "write"]) as s:
        base = read(s, "head", "main")
        assert base["rev"] == codebase.local_digest(tree)
        assert s.call("codebase/open_change", name=name, target="main") == base
        file = codebase.upload(s, FIRST)
        request = dict(change=name, expected=base, onto={"tag": "None"},
                       edits=[{"tag": "Put", "values": [PATH, {"tag": "Regular"}, file]}])
        lost = lose_reply(s, "codebase/write", **request)
    with access(state, places, "owner", ["put_parts", "put_file", "write"]) as s:
        # Confirm durability on a different connection before replay.
        first = read(s, "change", name)["tip"]
        assert first["generation"] == base["generation"] + 1
        assert first["rev"] == codebase.local_digest(tree | {PATH: ("Regular", FIRST)})
        other = codebase.upload(s, OTHER)
        race = s.call("codebase/write", **dict(request, edits=[
            {"tag": "Put", "values": [PATH, {"tag": "Regular"}, other]}]))
        assert race["tag"] == "Competing"
        conflict = race["value"]["id"]
    with access(state, places, author, ["write", "propose"]) as s:
        replay = s.call("codebase/write", **request)
        confirm_reply(lost, replay)
        assert replay == {"tag": "Saved", "value": first}
        proposal = s.call("codebase/propose", change=name, expected=first)
        assert read(s, "head", "main") == base
        print("Lost write reply confirmed on a second connection and replayed once", flush=True)

    direct = {key: places[key] for key in ("project", "desktop", "codebase")}
    login = workbench.sign_in(state, direct, view="dev")
    agent = workbench.sign_in(state, direct, view="dev")
    agent["codebase"]["token"] = issue(issuer(state, "codebase"), "hirsel-os", "codebase", author)
    profile = work / "profile.json"
    writer = work / "editor.json"
    workbench.save(work / "race.json", {"change": name, "proposal": proposal, "author": author}, replace=True)
    workbench.save(profile, login)
    try:
        workbench.save(writer, agent)
        try:
            print("Browser ready", flush=True)
            if sys.stdin.readline().rstrip() != "verified":
                raise RuntimeError("The concurrent review did not complete")
        finally:
            writer.unlink(missing_ok=True)
    finally:
        profile.unlink(missing_ok=True)

    with access(state, places, "owner", []) as s:
        assert read(s, "head", "main") == base
        assert read(s, "proposal", proposal)["state"] == {"tag": "Superseded"}
        current = read(s, "change", name)
        assert current["state"]["tag"] == "Proposed" and current["state"]["value"] != proposal
        new = read(s, "proposal", current["state"]["value"])
        assert new["state"] == {"tag": "Pending"} and new["base"] == base
        assert new["tip"]["rev"] == codebase.local_digest(tree | {PATH: ("Regular", SECOND)})
        assert new["tip"]["generation"] == first["generation"] + 1
        item = read(s, "conflict", conflict)
        assert item["expected"] == base and item["current"] == first
        assert item["tree"] == codebase.local_digest(tree | {PATH: ("Regular", OTHER)})
        kept = next(e for e in codebase.listing(s, item["tree"]) if e["path"] == PATH)
        assert codebase.fetch(s, kept["file"]) == OTHER
        print("Head unchanged, first proposal superseded, replacement pending, competing bytes intact", flush=True)
