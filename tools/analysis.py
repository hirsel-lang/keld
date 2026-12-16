"""Pass an unmodified Hirsel workspace to the Dev compiler application."""
from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import subprocess
import sys

import bundle


ROOT = Path(__file__).resolve().parents[1]


WORKER_LIMITS = ("--set", "host.registry.check.cpu_seconds=20",
                 "--set", "host.registry.check.wall_ms=20000",
                 "--set", "host.registry.check.memory_bytes=536870912")


def layout(lock):
    members, pins = bundle.inventory(lock)
    return sorted(directory for directory, _ in members), sorted(root for root, _ in pins)


def encoded(data):
    return base64.b64encode(data).decode("ascii")


def file(name, data):
    return {"path": bundle.plain(name), "content": encoded(data)}


def library(store, digest):
    path = store / digest[:2] / digest[2:]
    body = path.read_bytes()
    if bundle.library_digest(body) != digest:
        raise ValueError(f"Library {digest} has changed")
    return body


def request(files, store, questions, *, tests=True, changes=(), limit=2000):
    """Only explicit immutable bytes reach the compiler worker."""
    dirs, pins = layout(files["hirsel.lock"])
    parts = {d: [] for d in dirs}
    if "." not in parts:
        parts["."] = [file("hirsel.hcfg", files["hirsel.hcfg"])]
    prefixes = sorted((d for d in dirs if d != "."), key=len, reverse=True)
    for name in sorted(files):
        if not (name.endswith(".hirsel") or name.rsplit("/", 1)[-1] == "hirsel.hcfg"):
            continue
        owner = next((d for d in prefixes if name.startswith(d + "/")), ".")
        if owner == "." and "." not in dirs:
            continue
        rel = name if owner == "." else name[len(owner)+1:]
        parts[owner].append(file(rel, files[name]))
    members = [{"directory": "ws" if d == "." else "ws/" + d, "files": parts[d]} for d in sorted(parts)]
    libraries = []
    for digest in pins:
        libraries.append({"root": digest, "content": encoded(library(store, digest))})
    return {"members": members, "pins": libraries, "include_tests": tests, "changes": list(changes),
            "queries": questions, "max_rows": str(limit)}


def invoke(body):
    command = [os.environ.get("HIRSEL", "hirsel"), "run", str(ROOT / "dev/analysis/cli"),
               "--frozen", *WORKER_LIMITS]
    result = subprocess.run(command, input=json.dumps(body, separators=(",", ":")).encode(),
                            stdout=subprocess.PIPE, check=True)
    return json.loads(result.stdout)


def identities(lock):
    members, pins = bundle.inventory(lock)
    names = {"ws": ""}
    names.update(("ws" if d == "." else "ws/" + d, name) for d, name in members)
    names.update(("@" + root, name) for root, name in pins)
    return names


def complete(request, answers, expected):
    """A missing member or pinned library cannot provide negative evidence."""
    if not answers or len(answers) != len(request["queries"]) or not expected:
        return False
    if len({(a["revision"], a["compiler_id"], a["target"]) for a in answers}) != 1:
        return False
    for answer in answers:
        if not answer["compiler_id"] or not answer["revision"] or not answer["target"]:
            return False
        if answer["include_tests"] != request["include_tests"]:
            return False
        members = answer["members"]
        if len(members) != len(expected) or {m["directory"]: m["identity"] for m in members} != expected:
            return False
        if any(m["coverage"] != "Complete" or int(m["dropped"]) or m["diagnostics"] for m in members):
            return False
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    cache = Path(os.environ.get("HIRSEL_CACHE_DIR", Path.home() / ".cache/hirsel"))
    parser.add_argument("--store", type=Path, default=cache / "packages")
    parser.add_argument("--references", action="append", default=[], metavar="SYMBOL")
    parser.add_argument("--authority", action="append", default=[], metavar="SYMBOL")
    parser.add_argument("--dependents", action="append", default=[], metavar="SYMBOL")
    parser.add_argument("--transitive", action="store_true")
    parser.add_argument("--definition", nargs=2, action="append", default=[], metavar=("FILE", "BYTE"))
    parser.add_argument("--no-tests", action="store_true")
    parser.add_argument("--limit", type=int, default=2000)
    parser.add_argument("--emit", action="store_true", help="print the exact typed request without executing")
    args = parser.parse_args()
    questions = ["Diagnostics"]
    questions.extend({"Definition": ["ws/" + bundle.plain(path), str(int(offset))]}
                     for path, offset in args.definition)
    questions.extend({"References": name} for name in args.references)
    questions.extend({"Dependents": [name, args.transitive]} for name in args.dependents)
    questions.extend({"Authority": name} for name in args.authority)
    files = bundle.capture(args.workspace, ".")
    body = request(files, args.store, questions,
                   tests=not args.no_tests, limit=args.limit)
    if args.emit:
        print(json.dumps(body, separators=(",", ":")))
        return 0
    reply = invoke(body)
    print(json.dumps(reply, indent=2, ensure_ascii=False))
    if "ok" not in reply:
        return 2
    return 0 if complete(body, reply["ok"], identities(files["hirsel.lock"])) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        sys.exit(2)
