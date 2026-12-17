"""Run a deterministic Lash turn against independent Codebase and compiler Places."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile

from installed import ROOT, owner, workbench
from places import access, codebase
from selfhost import read

SELECTOR = "local/agent_session@1/agent/test_codebase_tool_round"
CHANGE = "agent-laws"
# The session names itself by its Store identity; only the writer form may author.
SESSION_AUTHOR = re.compile(rb"agent:[0-9a-f]{40}")
# The selected run only; other runs in the manifest carry their own seeds.
RUN = f'("{SELECTOR}", TestRun(\n            place_seed:'.encode()

# Independent byte oracle for the two files written by the tools.
ADDITIONS = {
    "os/hub/laws.hirsel": b'''
@test
fn rejects_overrides_without_a_default() {
    let mut fates = places.Fates(all: None, entries: [])
    list.push(mut fates.entries, places.EntryFate(path: b"app/edit", fate: Release))
    assert(!explicit(fates))
    fates.all = Some(Cancel)
    assert(explicit(fates))
}
''',
    "dev/desktop/tests.hirsel": b'''
@test
fn private_profiles_are_never_static_files() {
    for path in [b"/profile.json", b"/session.json", b"/bindings/profile.json"] {
        let None = asset(path) else {
            fail("a connection file is not a public asset")
        }
    }
}
''',
}


def stage(directory, key):
    """Stage the session package with this test as its suite, its read-only links and the installed seed as a file Secret."""
    shutil.copytree(ROOT / "agents", directory, ignore=shutil.ignore_patterns(".*"))
    package = directory / "session"
    shutil.copyfile(ROOT / "tests/author.hirsel", package / "tests.hirsel")
    manifest = package / "hirsel.hcfg"
    body = manifest.read_bytes()
    path = str(key).encode()
    if body.count(RUN) != 1 or not key.is_absolute() or any(c in path for c in b'"\\\n'):
        raise ValueError("Expected one session test run and a plain key path")
    grant = (b'grant_change: Some(Add([ReadOnlyDir("links"), Secret(parameter: "session_key", source: File("' + path
             + b'"), policy: "seed(ed25519)")])),\n            ')
    manifest.write_bytes(body.replace(RUN, RUN.replace(b"place_seed:", grant + b"place_seed:")))
    return package


def session_key(state):
    """The installed seed stays in place; the launcher reads it straight into a Secret."""
    key = state / "session.key"
    owner.private_path(state, stat.S_ISDIR)
    owner.private_path(key, stat.S_ISREG)
    return key.absolute()


def links(places):
    return dict(codebase=workbench.wire(places["codebase"]), compiler=workbench.wire(places["compiler"]))


def authored(change):
    return SESSION_AUTHOR.fullmatch(bytes.fromhex(change["author"])) is not None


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
        package = stage(root / "agents", session_key(state))
        fixture = root / "input"
        fixture.mkdir(mode=0o700)
        workbench.save(fixture / "links.json", links(places))
        command = [os.environ.get("HIRSEL", "hirsel"), "test", str(package), "--frozen",
                   "--exact", SELECTOR, "--test-timeout", "300", "--fixture", f"links={fixture}",
                   "--test-cache", str(root / "test-cache")]
        subprocess.run(command, check=True)
    with access(state, places, "owner", []) as client:
        change = read(client, "change", CHANGE)
        assert change["base"] == before and change["state"]["tag"] == "Proposed"
        assert authored(change), change["author"]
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
        assert authored(change), change["author"]
        tip, offer = change["tip"], change["state"]["value"]
        assert tip["rev"] == codebase.local_digest(expected)
        proposed = read(client, "proposal", offer)
        assert proposed["tip"] == tip and proposed["state"]["tag"] == "Pending"
        assert proposed["proposer"] == change["author"]
        author = bytes.fromhex(change["author"]).decode("ascii")
    workbench.save(work / "review.json", dict(tip=tip, head=before, proposal=offer, author=author), replace=True)
    profile = work / "profile.json"
    minimal = {k: places[k] for k in ("project", "desktop", "codebase")}
    workbench.save(profile, workbench.sign_in(state, minimal, view="dev"))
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
