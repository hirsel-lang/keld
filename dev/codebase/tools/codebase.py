#!/usr/bin/env python3
"""Import, capture, export and verify exact source trees against a Codebase Place."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools"))
import drive  # noqa: E402

CHUNK = 16384
PARTS_PER_CALL = 8
EDITS_PER_WRITE = 256
WRITE_BYTES = 131072
DOMAIN = b"hirsel-os/codebase/tree/1\n"
KIND_BYTE = {"Regular": b"f", "Executable": b"x", "Symlink": b"l"}
WRITES = {"target": ["create_target"], "open": ["open_change"],
          "capture": ["put_parts", "put_file", "write"], "propose": ["propose"], "land": ["land"]}


class Competing(Exception):
    pass


def scan(root: Path, skip: set[str]) -> dict[str, tuple[str, bytes]]:
    """Map each UTF-8 relative path to (kind, exact bytes). Directories are implied."""
    def failed(error):
        raise error

    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError(f"{root} must be a directory")
    tree: dict[str, tuple[str, bytes]] = {}
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False, onerror=failed):
        here = Path(dirpath)
        links = [d for d in dirnames if (here / d).is_symlink()]
        dirnames[:] = sorted(set(dirnames) - skip - set(links))
        names = filenames + links
        for name in sorted(set(names)):
            if name in skip:
                continue
            full = here / name
            rel = full.relative_to(root).as_posix()
            rel.encode("utf-8")
            info = os.lstat(full)
            if stat.S_ISLNK(info.st_mode):
                tree[rel] = ("Symlink", os.fsencode(os.readlink(full)))
            elif stat.S_ISREG(info.st_mode):
                kind = "Executable" if info.st_mode & 0o111 else "Regular"
                tree[rel] = (kind, full.read_bytes())
            else:
                raise SystemExit(f"{rel}: only regular files and symlinks are representable")
    return tree


def tree_digest(entries) -> str:
    h = hashlib.sha256(DOMAIN)
    for path, kind, digest in sorted(entries, key=lambda e: e[0].encode()):
        h.update(path.encode() + b"\0" + KIND_BYTE[kind] + digest)
    return h.hexdigest()


def local_digest(tree) -> str:
    return tree_digest((p, k, hashlib.sha256(b).digest()) for p, (k, b) in tree.items())


def ref(text: str) -> dict:
    rev, _, gen = text.partition(":")
    if not re.fullmatch("[0-9a-f]{64}", rev) or not re.fullmatch("[0-9]{1,20}", gen) or int(gen) >= 1 << 64:
        raise ValueError("Expected a revision digest and generation (REV:GEN)")
    return {"rev": rev, "generation": int(gen)}


def show(r: dict) -> str:
    return f"{r['rev']}:{r['generation']}"


def found(value, what):
    if value["tag"] != "Found":
        raise SystemExit(f"{what}: {value['tag']}")
    return value["value"]


def listing(s, rev: str) -> list[dict]:
    entries, after = [], {"tag": "None"}
    seen = set()
    while True:
        page = found(s.read("codebase/read_tree", {"rev": rev, "after": after}), f"revision {rev}")
        for item in page["entries"]:
            path = item["path"]
            if ("\x00" in path or any(p in {"", ".", ".."} for p in path.split("/"))
                    or (entries and entries[-1]["path"] >= path)
                    or any(p.as_posix() in seen for p in Path(path).parents)):
                raise ValueError(f"Invalid path or ordering in revision at {path!r}")
            seen.add(path)
            entries.append(item)
        if page["next"]["tag"] == "None":
            break
        if not page["entries"] or page["next"] != {"tag": "Some", "value": entries[-1]["path"]}:
            raise ValueError("Invalid tree cursor")
        after = page["next"]
    got = tree_digest((e["path"], e["kind"]["tag"], bytes.fromhex(e["file"])) for e in entries)
    if got != rev:
        raise ValueError(f"Listing digests to {got}, expected {rev}")
    return entries


def fetch(s, digest: str) -> bytes:
    rec = found(s.read("codebase/read_file", digest), f"file {digest}")
    out = bytearray()
    for i in range(-(-rec["size"] // CHUNK)):
        out += bytes.fromhex(found(s.read("codebase/read_part", {"file": digest, "index": i}), "part"))
    if len(out) != rec["size"] or hashlib.sha256(out).hexdigest() != digest:
        raise SystemExit(f"file {digest} read back different bytes")
    return bytes(out)


def upload(s, data: bytes) -> str:
    digest = hashlib.sha256(data).hexdigest()
    existing = s.read("codebase/read_file", digest)
    if existing["tag"] == "Found" and existing["value"]["size"] == len(data):
        return digest
    if existing["tag"] != "Absent":
        raise ValueError("Could not verify the stored file")
    parts = [{"file": digest, "index": i // CHUNK, "chunk": data[i:i + CHUNK].hex()}
             for i in range(0, len(data), CHUNK)]
    for i in range(0, len(parts), PARTS_PER_CALL):
        s.call("codebase/put_parts", parts=parts[i:i + PARTS_PER_CALL])
    if s.call("codebase/put_file", digest=digest, size=len(data)) != digest:
        raise ValueError("Codebase confirmed a different file")
    return digest


def edits_for(start: list[dict], tree, digests) -> list[dict]:
    have = {e["path"]: (e["kind"]["tag"], e["file"]) for e in start}
    edits = [{"tag": "Delete", "value": p} for p in sorted(have) if p not in tree]
    for p in sorted(tree):
        want = (tree[p][0], digests[p])
        if have.get(p) != want:
            edits.append({"tag": "Put", "values": [p, {"tag": want[0]}, want[1]]})
    return edits


def batches(edits):
    batch, size = [], 0
    for e in edits:
        path = e["value"] if e["tag"] == "Delete" else e["values"][0]
        cost = len(path.encode()) + 96
        if batch and (len(batch) == EDITS_PER_WRITE or size + cost > WRITE_BYTES):
            yield batch
            batch, size = [], 0
        batch.append(e)
        size += cost
    yield batch


def capture(s, args) -> None:
    expected = ref(args.expect)
    onto = ref(args.onto) if args.onto else None
    tree = scan(Path(args.dir), set(args.skip))
    start = listing(s, (onto or expected)["rev"])
    digests = {p: upload(s, b) for p, (_, b) in tree.items()}
    if scan(Path(args.dir), set(args.skip)) != tree:
        raise ValueError("Source changed during capture. No change tip was written.")
    entries = {item["path"]: (item["kind"]["tag"], bytes.fromhex(item["file"])) for item in start}
    rebase = onto
    for batch in batches(edits_for(start, tree, digests)):
        if not batch and not onto:
            # Even an empty write advances the generation and supersedes a live proposal.
            break
        for edit in batch:
            if edit["tag"] == "Delete":
                del entries[edit["value"]]
            else:
                path, kind, digest = edit["values"]
                entries[path] = kind["tag"], bytes.fromhex(digest)
        revision = tree_digest((p, k, d) for p, (k, d) in entries.items())
        wanted = {"rev": revision, "generation": expected["generation"] + 1}
        wrap = {"tag": "Some", "value": onto} if onto else {"tag": "None"}
        result = s.call("codebase/write", change=args.change, expected=expected, onto=wrap, edits=batch)
        if result["tag"] == "Competing":
            print(f"competing conflict={result['value']['id']} current={show(result['value']['current'])}")
            raise Competing()
        if result != {"tag": "Saved", "value": wanted}:
            raise drive.Unconfirmed("Read the change before retrying this capture")
        expected, onto = wanted, None
    current = s.read("codebase/read_change", args.change)
    if (expected["rev"] != local_digest(tree) or current["tag"] != "Found"
            or current["value"]["tip"] != expected or (rebase and current["value"]["base"] != rebase)):
        raise drive.Unconfirmed("The current change does not confirm the requested capture")
    print(show(expected))


def export(s, rev: str, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        raise SystemExit(f"{out} is not empty")
    entries = listing(s, rev)
    for e in entries:
        target = out / e["path"]
        if ".." in Path(e["path"]).parts or target.resolve().parent != (out.resolve() / e["path"]).parent:
            raise SystemExit(f"refusing path {e['path']}")
        target.parent.mkdir(parents=True, exist_ok=True)
        data = fetch(s, e["file"])
        if e["kind"]["tag"] == "Symlink":
            os.symlink(os.fsdecode(data), target)
        else:
            target.write_bytes(data)
            os.chmod(target, 0o755 if e["kind"]["tag"] == "Executable" else 0o644)
    if local_digest(scan(out, set())) != rev:
        raise SystemExit("the exported directory does not digest to the revision")
    print(f"{rev} {len(entries)} entries")


def commands(p):
    sub = p.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("digest")
    d.add_argument("dir")
    d.add_argument("--skip", action="append", default=[])
    sub.add_parser("target").add_argument("name")
    o = sub.add_parser("open")
    o.add_argument("name")
    o.add_argument("--target", required=True)
    c = sub.add_parser("capture")
    c.add_argument("dir")
    c.add_argument("--change", required=True)
    c.add_argument("--expect", required=True)
    c.add_argument("--onto")
    c.add_argument("--skip", action="append", default=[])
    e = sub.add_parser("export")
    e.add_argument("rev")
    e.add_argument("dir")
    pr = sub.add_parser("propose")
    pr.add_argument("change")
    pr.add_argument("--expect", required=True)
    la = sub.add_parser("land")
    la.add_argument("target")
    la.add_argument("--expect", required=True)
    la.add_argument("--proposal", required=True, type=int)
    for name in ("head", "change", "proposal", "conflict"):
        sub.add_parser(name).add_argument("key")


def execute(a, *, state=None) -> int:
    if a.cmd == "digest":
        print(local_digest(scan(Path(a.dir), set(a.skip))))
        return 0
    allowed = ["codebase/" + call for call in WRITES.get(a.cmd, [])]
    if state is None:
        if not a.url:
            raise SystemExit("set CODEBASE_URL or pass --url")
        connection = drive.bridge(a.url, a.credential_env, allowed)
    else:
        import owner
        import workbench

        if a.cmd in ("capture", "export"):
            tree = Path(a.dir).resolve()
            if tree.is_relative_to(state.resolve()) or state.resolve().is_relative_to(tree):
                raise ValueError("Keep the project tree separate from the private installation directory")
        install = state / "dev.json"
        owner.private_path(install, stat.S_ISREG)
        origin = workbench.browser_origin(json.loads(install.read_text())["codebase"])
        subject = "owner" if allowed else "reader:dev"
        token = owner.issue(owner.issuer(state, "codebase"), "hirsel-os", "codebase", subject)
        connection = drive.bridge(workbench.wire(origin), "CODEBASE_CREDENTIAL", allowed,
                                  credential=token.encode().hex())
    with connection as s:
        if a.cmd == "target":
            print(show(s.call("codebase/create_target", name=a.name)))
        elif a.cmd == "open":
            print(show(s.call("codebase/open_change", name=a.name, target=a.target)))
        elif a.cmd == "capture":
            try:
                capture(s, a)
            except Competing:
                return 3
        elif a.cmd == "export":
            export(s, a.rev, Path(a.dir))
        elif a.cmd == "propose":
            print(s.call("codebase/propose", change=a.change, expected=ref(a.expect)))
        elif a.cmd == "land":
            print(show(s.call("codebase/land", target=a.target, expected=ref(a.expect), proposal=a.proposal)))
        else:
            key = int(a.key) if a.cmd in ("proposal", "conflict") else a.key
            row = s.read(f"codebase/read_{a.cmd}", key)
            print(json.dumps(row, ensure_ascii=False) if state else row)
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--url", default=os.environ.get("CODEBASE_URL"))
    p.add_argument("--credential-env", default="CODEBASE_CREDENTIAL")
    commands(p)
    return execute(p.parse_args())


if __name__ == "__main__":
    sys.exit(main())
