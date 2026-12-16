"""Capture the product, compare the browser's change independently and export it."""
from __future__ import annotations

import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import sys
from types import SimpleNamespace

from places import access, codebase, private_dir, project, workbench


EDIT = "improve-discovery"
ALLOWED = ["create_target", "open_change", "put_parts", "put_file", "write", "propose", "land"]


def discovery(tree):
    """Independent expected bytes. The browser edits strings in its own buffers."""
    result = tree.copy()

    def edit(path, old, new):
        kind, data = result[path]
        assert data.count(old) == 1, (path, old)
        result[path] = kind, data.replace(old, new)

    path = "os/hub/lifecycle.hirsel"
    edit(path, b"    children: List[places.Child]\n", b"    children: List[places.Child],\n    services: List[String]\n")
    edit(path, b"fn inventory(apps: places.Places,", b"fn inventory(m: Manager,")
    edit(path, b"    let children = places.list(apps, page.after,", b"""    let mut names: List[String] = list.new()
    for item in m.services {
        list.push(mut names, clone(item.name))
    }
    let children = places.list(m.apps, page.after,""")
    edit(path, b"children: take children))", b"children: take children, services: take names))")
    edit(path, b"inventory(m.apps, revision, p)", b"inventory(m, revision, p)")
    edit("dev/web/views/nav.js", b"    rows = paths.filter((p) => p.toLowerCase().includes(q))",
         b"    const terms = q.split(/\\s+/);\n    rows = paths.filter((p) => terms.every(term => p.toLowerCase().includes(term)))")
    return result


def read(s, table, key):
    return codebase.found(s.read("codebase/read_" + table, key), table)


def start(s, source):
    tree = codebase.scan(source, set())
    wanted = codebase.local_digest(tree)
    old = s.read("codebase/read_head", "main")
    base = (s.call("codebase/create_target", name="main") if old["tag"] == "Absent"
            else codebase.found(old, "main"))
    assert base["rev"] == codebase.local_digest({}), "Use an empty development project"
    opened = s.call("codebase/open_change", name="initial-import", target="main")
    args = SimpleNamespace(dir=source, skip=[], change="initial-import", expect=codebase.show(opened), onto=None)
    codebase.capture(s, args)
    saved = read(s, "change", args.change)["tip"]
    assert saved["rev"] == wanted
    proposal = s.call("codebase/propose", change=args.change, expected=saved)
    before = s.call("codebase/land", target="main", proposal=proposal, expected=base)
    assert before["rev"] == wanted and read(s, "head", "main") == before
    assert len(codebase.listing(s, wanted)) == len(tree)
    opened = s.call("codebase/open_change", name=EDIT, target="main")
    assert opened["rev"] == wanted
    print("Imported and independently hashed", len(tree), "files", wanted, flush=True)
    return before


def concurrent(s, head):
    name = "retained-edit"
    base = s.call("codebase/open_change", name=name, target="main")
    assert base["rev"] == head["rev"]
    path = "dev/web/views/nav.js"

    def write(value):
        digest = codebase.upload(s, value)
        return s.call("codebase/write", change=name, expected=base, onto={"tag": "None"},
                      edits=[{"tag": "Put", "values": [path, {"tag": "Regular"}, digest]}])

    saved = write(b"// first draft\n")
    assert saved["tag"] == "Saved" and write(b"// first draft\n") == saved
    other = b"// independent competing draft\n"
    refusal = write(other)
    assert refusal["tag"] == "Competing", refusal
    lost = refusal["value"]
    item = read(s, "conflict", lost["id"])
    assert item["expected"] == base and item["current"] == saved["value"] and item["tree"] == lost["tree"]
    retained = next(e for e in codebase.listing(s, item["tree"]) if e["path"] == path)
    assert codebase.fetch(s, retained["file"]) == other
    assert read(s, "change", name)["tip"] == saved["value"]
    assert read(s, "head", "main") == head
    print("Idempotent replay and competing writer preserved", lost["id"], item["tree"], flush=True)


def verify(s, work, source, before):
    tree = codebase.scan(source, set())
    assert before["rev"] == codebase.local_digest(tree)
    after = read(s, "head", "main")
    frozen = read(s, "change", EDIT)
    assert frozen["state"]["tag"] == "Merged" and frozen["base"] == before
    proposal = read(s, "proposal", frozen["state"]["value"])
    assert proposal["state"] == {"tag": "Accepted", "value": after}
    assert proposal["tip"] == frozen["tip"] and proposal["tip"]["rev"] == after["rev"]
    assert after["generation"] == before["generation"] + 1
    expected = discovery(tree)
    assert after["rev"] == codebase.local_digest(expected), after
    out = work / "candidate"
    codebase.export(s, after["rev"], out)
    assert codebase.scan(out, set()) == expected
    assert codebase.scan(source, set()) == tree
    print("Compared every byte and file kind in", out, "against the declared edits", flush=True)
    concurrent(s, after)


def exercise(state, places, work, source, action):
    if action == "contested":
        import contested
        return contested.review(state, places, source, work)
    if action == "review":
        import author
        return author.review(state, places, source, work)
    profile = work / "profile.json"
    initial = work / "original.json"
    if action == "edit":
        with access(state, places, "owner", ALLOWED) as client:
            before = start(client, source)
        workbench.save(initial, before)
    else:
        before = json.loads(initial.read_text())
    if action in ("verify", "reopen"):
        with access(state, places, "reader:dev", []) as client:
            after = read(client, "head", "main")
            export = work / ("landed" if action == "reopen" else "candidate")
            assert after["rev"] == codebase.local_digest(codebase.scan(export, set()))
            if action == "reopen":
                reviewed = read(client, "change", "agent-laws")
                assert reviewed["state"]["tag"] == "Merged" and reviewed["tip"]["rev"] == after["rev"]
                assert after["generation"] == before["generation"] + 2
    workbench.save(profile, workbench.sign_in(state, places, reader=action == "reopen"))
    try:
        print("Browser ready", flush=True)
        if sys.stdin.readline().rstrip() != "verified":
            raise RuntimeError("The browser test did not complete")
    finally:
        profile.unlink(missing_ok=True)
    if action in ("verify", "reopen"):
        with access(state, places, "reader:dev", []) as client:
            assert read(client, "head", "main") == after
            print("Confirmed the rebuilt workbench left main unchanged", after, flush=True)
    else:
        with access(state, places, "owner", ALLOWED) as client:
            verify(client, work, source, before)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("work", type=Path)
    cli.add_argument("source", type=Path)
    cli.add_argument("--action", choices=["edit", "resume", "verify", "reopen", "review", "contested"], default="edit")
    cli.add_argument("--installed", type=Path, help="private state with a Dev installation and fresh Codebase")
    args = cli.parse_args()
    create = args.action == "edit" or (args.installed and args.action == "contested")
    work = private_dir(args.work) if create else args.work.resolve(strict=True)
    host = args.installed or work
    scope = (nullcontext(json.loads((host / "dev.json").read_text())) if args.installed
             else project(host, "http://127.0.0.1:31217", args.action != "edit"))
    with scope as places:
        exercise(host, places, work, args.source, args.action)
