"""Pass an unmodified Hirsel workspace to the Dev compiler application."""
from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import bundle


ROOT = Path(__file__).resolve().parents[1]
ROW = re.compile(r'^        \("([^"\n]+)", LockRow\(\n(.*?)^        \)\),$', re.M | re.S)


def layout(lock):
    """Use the frozen graph for inventory only. The compiler resolves every edge."""
    text = lock.decode("utf-8")
    rows = ROW.findall(text)
    if not rows or len(rows) != text.count("LockRow(") or len(dict(rows)) != len(rows):
        raise ValueError("Expected the complete generated hirsel.lock")
    graph = {}
    members = {}
    for package, body in rows:
        kind = re.search(r"\bkind: (Member|Published|Toolchain)\b", body)
        edges = re.search(r"^            edges: (\[.*?\]),$", body, re.M | re.S)
        if not kind or not edges:
            raise ValueError(f"Unrecognized lock row for {package}")
        deps = json.loads(re.sub(r",\s*\]$", "]", edges[1]))
        graph[package] = (kind[1], deps, body)
        if kind[1] == "Member":
            field = re.search(r'\bdir: "([^"\\]+)"', body)
            if not field or field[1] in members:
                raise ValueError(f"Expected a unique member directory for {package}")
            path = field[1]
            members["." if path == "." else bundle.plain(path)] = package
    if not members:
        raise ValueError("The lock has no workspace members")
    pending, visited, pins = list(members.values()), set(), set()
    while pending:
        package = pending.pop()
        if package in visited:
            continue
        visited.add(package)
        if package not in graph:
            raise ValueError(f"The lock is missing {package}")
        kind, edges, body = graph[package]
        if kind == "Toolchain":
            continue
        pending.extend(edges)
        if kind == "Published":
            digest = re.search(r'\broot: "sha256:([a-f0-9]{64})"', body)
            if not digest:
                raise ValueError(f"Missing package root for {package}")
            pins.add(digest[1])
    return sorted(members), sorted(pins)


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


def invoke(body, *, executable=None):
    command = [executable] if executable else [os.environ.get("HIRSEL", "hirsel"), "run",
                                              str(ROOT / "dev/analysis/cli"), "--frozen"]
    result = subprocess.run(command, input=json.dumps(body, separators=(",", ":")).encode(),
                            stdout=subprocess.PIPE, check=True)
    return json.loads(result.stdout)


def complete(request, answers):
    """A missing member or pinned library cannot provide negative evidence."""
    expected = {m["directory"] for m in request["members"]}
    expected.update("@" + pin["root"] for pin in request["pins"])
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
        if len(members) != len(expected) or {m["directory"] for m in members} != expected:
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
    body = request(bundle.capture(args.workspace, "."), args.store, questions,
                   tests=not args.no_tests, limit=args.limit)
    if args.emit:
        print(json.dumps(body, separators=(",", ":")))
        return 0
    reply = invoke(body)
    print(json.dumps(reply, indent=2, ensure_ascii=False))
    if "ok" not in reply:
        return 2
    return 0 if complete(body, reply["ok"]) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        sys.exit(2)
