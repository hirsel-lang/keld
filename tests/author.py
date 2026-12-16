"""Run a deterministic Lash turn against independent Codebase and compiler Places."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from installed import ROOT, owner, workbench
from places import access, codebase
from selfhost import read
import analysis

SELECTOR = "local/dev_agent_session@1/dev/author_with_services"
CHANGE = "agent-laws"

# Independent byte oracle for the two files written by the tools.
ADDITIONS = {
    "os/hub/laws.hirsel": b'''
@test
fn rejects_empty_override_path() {
    let mut fates = places.Fates(all: Some(Release), entries: [])
    assert(explicit(fates))
    list.push(mut fates.entries, places.EntryFate(path: b"", fate: Cancel))
    assert(!explicit(fates))
}
''',
    "dev/desktop/tests.hirsel": b'''
@test
fn desktop_entry_routes_match() {
    for path in [b"/", b"/index.html"] {
        let entry = option.unwrap(asset(path))
        assert(entry.name == "index.html")
        assert(entry.content_type == "text/html; charset=utf-8")
    }
}
''',
}


def stage(directory):
    """Select the alternative test driver in a private copy. Keep production files intact."""
    shutil.copytree(ROOT / "dev/agent", directory, ignore=shutil.ignore_patterns(".*"))
    package = directory / "session"
    path = package / "tests.hirsel"
    common = path.read_text()
    # Share the session wiring and runner with the offline test. This test has its
    # own script and connects to an independent Codebase instead of seeding one.
    prelude = common[:common.index("// Each round asks")]
    runner = common[common.index("fn scripted("):common.index("fn signed(")]
    path.write_text(prelude + runner + (ROOT / "tests/author.hirsel").read_text())
    manifest = package / "hirsel.hcfg"
    program, tests = manifest.read_text().split("    tests: Some(Tests(")
    assert tests.count("test_codebase_tool_round") == 1 and tests.count("grants: [") == 1
    tests = tests.replace("test_codebase_tool_round", "author_with_services")
    tests = tests.replace("grants: [", 'grants: [\n            Env(["DEV_TEST_ATTACHMENT"]),')
    manifest.write_text(program + "    tests: Some(Tests(" + tests)
    return package


def encoded(body):
    return base64.b64encode(body).decode("ascii")


def attachment(state, places, source):
    def token(name):
        return encoded(owner.issue(owner.issuer(state, name), "hirsel-os", name, "agent:dev").encode())

    workspaces = []
    for path in ("os", "dev/desktop"):
        lock = (source / path / "hirsel.lock").read_bytes()
        dirs, roots = analysis.layout(lock)
        workspaces.append(dict(directory=path, lock=encoded(hashlib.sha256(lock).digest()), dirs=dirs, roots=roots))
    compiler = dict(url=workbench.wire(places["compiler"]), token=token("compiler"), workspaces=workspaces)
    return dict(url=workbench.wire(places["codebase"]), token=token("codebase"), analyzer=compiler)


def expected_tree(original):
    expected = dict(original)
    for path, addition in ADDITIONS.items():
        kind, data = original[path]
        assert kind == "Regular" and addition not in data
        expected[path] = kind, data + addition
    return expected


def exercise(state, places, source, output):
    original = codebase.scan(source, set())
    with access(state, places, "owner", []) as client:
        before = read(client, "head", "main")
        assert before["rev"] == codebase.local_digest(original)
        assert client.read("codebase/read_change", CHANGE)["tag"] == "Absent"
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        package = stage(root / "agent")
        env = dict(os.environ, DEV_TEST_ATTACHMENT=json.dumps(attachment(state, places, source), separators=(",", ":")))
        command = [env.get("HIRSEL", "hirsel"), "test", str(package), "--frozen",
                   "--exact", SELECTOR, "--test-cache", str(root / "test-cache")]
        subprocess.run(command, env=env, check=True)
    with access(state, places, "owner", []) as client:
        change = read(client, "change", CHANGE)
        assert change["base"] == before and change["state"]["tag"] == "Proposed"
        assert bytes.fromhex(change["author"]) == b"agent:dev"
        assert read(client, "head", "main") == before
        expected = expected_tree(original)
        rev = change["tip"]["rev"]
        assert rev == codebase.local_digest(expected)
        codebase.export(client, rev, output)
        assert codebase.scan(output, set()) == expected
        print("Verified both agent edits and the unchanged project head", rev, flush=True)


def review(state, places, source, work):
    """Pin the exact exported proposal before allowing the browser to act."""
    import sys

    original = codebase.scan(source, set())
    expected = expected_tree(original)
    assert codebase.scan(work / "proposal", set()) == expected
    with access(state, places, "owner", []) as client:
        before = read(client, "head", "main")
        assert before["rev"] == codebase.local_digest(original)
        change = read(client, "change", CHANGE)
        assert change["base"] == before and change["state"]["tag"] == "Proposed"
        assert bytes.fromhex(change["author"]) == b"agent:dev"
        tip, offer = change["tip"], change["state"]["value"]
        assert tip["rev"] == codebase.local_digest(expected)
        proposed = read(client, "proposal", offer)
        assert proposed["tip"] == tip and proposed["state"]["tag"] == "Pending"
    workbench.save(work / "review.json", dict(tip=tip, head=before, proposal=offer), replace=True)
    profile = work / "profile.json"
    minimal = {k: places[k] for k in ("project", "desktop", "codebase")}
    workbench.save(profile, workbench.sign_in(state, minimal))
    try:
        print("Browser ready", flush=True)
        if sys.stdin.readline().rstrip() != "verified":
            raise RuntimeError("The review did not complete")
    finally:
        profile.unlink(missing_ok=True)
    with access(state, places, "owner", []) as client:
        head = read(client, "head", "main")
        assert head["rev"] == tip["rev"] and head["generation"] == before["generation"] + 1
        assert read(client, "proposal", offer)["state"] == {"tag": "Accepted", "value": head}
        assert read(client, "change", CHANGE)["state"] == {"tag": "Merged", "value": offer}
        codebase.export(client, head["rev"], work / "landed")
        assert codebase.scan(work / "landed", set()) == expected
        print("The owner's review landed the exact proposed tree", head, flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path, help="exact source tree already landed on main")
    cli.add_argument("output", type=Path, help="new directory for the proposed tree")
    args = cli.parse_args()
    state = Path(os.environ["OS_STATE"])
    exercise(state, json.loads((state / "dev.json").read_text()), args.source, args.output)
