"""Capture only declared Hirsel source and explicitly selected asset directories."""

from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import json
import os
import stat
import subprocess
import tempfile


def plain(path):
    if not path or "\\" in path or "\x00" in path or any(piece in ("", ".", "..") for piece in path.split("/")):
        raise ValueError(f"Expected a relative plain path, got {path!r}")
    path.encode("utf-8")
    return path


def files_below(directory, *, sources=False):
    """Walk a quiescent tree without following links or entering tool state."""
    root = Path(directory)
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError(f"Expected a directory, got {root}")
    result = {}
    def visit(path):
        for file in sorted(path.iterdir()):
            if file.name.startswith(".") or file.name in {"node_modules", "__pycache__"}:
                continue
            if sources and file.name == "vendor":
                continue
            name = plain(file.relative_to(root).as_posix())
            mode = file.lstat().st_mode
            if stat.S_ISDIR(mode):
                visit(file)
            elif not stat.S_ISREG(mode):
                raise ValueError(f"Unsupported entry {name}")
            elif sources and not (file.name.endswith(".hirsel") or file.name in ("hirsel.hcfg", "hirsel.lock")):
                continue
            else:
                with open(file, "rb", opener=lambda name, flags: os.open(name, flags | os.O_NOFOLLOW)) as stream:
                    result[name] = stream.read()
    visit(root)
    return dict(sorted(result.items()))


def capture(directory, package):
    if package != ".":
        plain(package)
    files = files_below(directory, sources=True)
    for required in ("hirsel.hcfg", "hirsel.lock", str(Path(package) / "hirsel.hcfg")):
        if required not in files:
            raise ValueError(f"Missing workspace input {required}")
    return files


def write_sources(directory, files):
    for name, body in files.items():
        target = directory / plain(name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)


def library_digest(content):
    name = b"hirsel.library-root.v1"
    return sha256(len(name).to_bytes(8, "little") + name +
                  len(content).to_bytes(8, "little") + content).hexdigest()


@lru_cache(maxsize=16)
def inventory(lock):
    """Use the installed toolchain's lock schema without following any locator."""
    if len(lock) > 1024 * 1024:
        raise ValueError("The frozen workspace lock exceeds the 1 MiB input limit")
    package = Path(__file__).resolve().parents[1] / "dev/analysis/inputs"
    tool = os.environ.get("HIRSEL", "hirsel")
    process = subprocess.run([tool, "run", str(package), "--frozen"], input=lock,
                             stdout=subprocess.PIPE, check=True)
    reply = json.loads(process.stdout)
    if "error" in reply:
        raise ValueError(reply["error"])
    scope = reply["ok"]
    return tuple(map(tuple, scope["members"])), tuple(map(tuple, scope["pins"]))


def locked_packages(files, store):
    """Vendor the captured workspace so published dependencies of toolchain packages are included."""
    with tempfile.TemporaryDirectory() as work:
        source = Path(work)
        write_sources(source, files)
        command = [os.environ.get("HIRSEL", "hirsel"), "vendor", str(source),
                   "--output", ".pins", "--package-store", str(store)]
        result = subprocess.run(command, capture_output=True, text=True)
        if result.returncode:
            raise ValueError(f"Cannot stage frozen packages. {result.stderr.strip()}")
        packages = {}
        pins = source / ".pins"
        if not pins.is_dir():
            raise ValueError("The frozen package export is missing")
        for frame in sorted(pins.glob("??/*")):
            digest = frame.parent.name + frame.name
            content = frame.read_bytes()
            if library_digest(content) != digest:
                raise ValueError(f"Exported library does not match pin {digest}")
            local = Path(store) / frame.relative_to(pins)
            try:
                details = local.lstat()
            except FileNotFoundError:
                pass
            else:
                if (not stat.S_ISREG(details.st_mode) or details.st_size != len(content)
                        or local.read_bytes() != content):
                    raise ValueError(f"Library {digest} is damaged in the package store")
            packages[digest] = content
        return packages


def assets(directories):
    sources = {}
    for target, path in directories:
        plain(target)
        if any(other == target or (target + "/").startswith(other + "/")
               or (other + "/").startswith(target + "/") for other in sources):
            raise ValueError(f"Duplicate or overlapping asset directory {target}")
        sources[target] = files_below(path)
    blobs, manifest = {}, []
    for target, contents in sources.items():
        for path, data in contents.items():
            digest = sha256(data).hexdigest()
            blobs[digest] = data
            manifest.append({"path": target + "/" + path, "digest": digest, "len": len(data)})
    return {"roots": sorted(sources), "files": sorted(manifest, key=lambda x: x["path"])}, blobs
