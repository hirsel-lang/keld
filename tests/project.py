"""Run the installed operator against a fresh loopback Codebase with a multi-batch tree."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess

from places import ROOT, codebase, private_dir, project, workbench


def exercise(work, state, source):
    def execute(*args):
        return subprocess.check_output([ROOT / "run", "--state", state, "codebase", *args],
                                       cwd=work, text=True).strip()

    def read(name, key):
        return codebase.found(json.loads(execute(name, key)), key)

    directory = work / "tree"
    if source:
        shutil.copytree(source, directory, symlinks=True)
    else:
        directory.mkdir()
    more = directory / "boundary-cases"
    more.mkdir()
    (more / "binary").write_bytes(b"\x00\xff\n\r" * 8000)
    (more / "shell").write_bytes(b"#!/bin/sh\nexit 0\n")
    (more / "shell").chmod(0o755)
    (more / "pointer").symlink_to("shell")
    for n in range(257 - len(codebase.scan(directory, set()))):
        (more / str(n)).write_bytes(b"")
    expected = codebase.scan(directory, set())
    count = len(expected)
    assert count > codebase.EDITS_PER_WRITE
    digest = execute("digest", directory)
    assert digest == codebase.local_digest(expected)
    base = execute("target", "main")
    assert execute("open", "import", "--target", "main") == base
    capture = ["capture", directory, "--change", "import", "--expect"]
    tip = execute(*capture, base)
    assert codebase.ref(tip) == {"rev": digest, "generation": (count + 255) // 256}
    proposal = execute("propose", "import", "--expect", tip)
    print("Captured", count, "entries at", tip, "and proposed", proposal, flush=True)

    # Repeating the capture without edits must not supersede the pending proposal.
    assert execute(*capture, tip) == tip
    change = read("change", "import")
    assert change["tip"] == codebase.ref(tip)
    assert change["state"] == {"tag": "Proposed", "value": int(proposal)}
    assert read("head", "main") == codebase.ref(base)
    final = execute("land", "main", "--proposal", proposal, "--expect", base)
    assert read("head", "main") == codebase.ref(final) == {"rev": digest, "generation": 1}
    out = work / "export"
    print(execute("export", digest, out), flush=True)
    assert codebase.scan(out, set()) == expected
    assert execute("digest", out) == digest
    print("The proposal survived a no-op capture. Landed and exported every byte and kind.", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("work", type=Path, help="new private directory for this test")
    cli.add_argument("--source", type=Path, help="clean source export to include in the test")
    args = cli.parse_args()
    work = private_dir(args.work)
    state = private_dir(work / "installation")
    with project(state, "http://127.0.0.1:31217") as urls:
        workbench.save(state / "dev.json", urls)
        exercise(work, state, args.source)
