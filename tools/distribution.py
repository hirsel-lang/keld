"""Build the Dev operator's private workspace from pinned local programs."""
from pathlib import Path
import re

import bundle


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dev/distribution"


def distribution(*, locked=True):
    files = bundle.capture(ROOT / "os", ".")
    files["app.hirsel"] = (DIST / "app.hirsel").read_bytes()
    files["hub/boot.hirsel"] = (DIST / "boot.hirsel").read_bytes()
    manifest = (DIST / "workspace.hcfg").read_bytes()
    files["hirsel.hcfg"] = manifest
    del files["hirsel.lock"]
    if locked:
        files["hirsel.lock"] = (DIST / "workspace.lock").read_bytes()

    agent = ROOT / "dev/agent"
    for src, name in [(agent / "session", "session"), (agent / "manager", "manager"),
                      (ROOT / "dev/analysis/lib", "analysis/lib"),
                      (ROOT / "dev/analysis/engine", "analysis/engine"),
                      (ROOT / "dev/analysis/place", "analysis/place")]:
        for rel, data in bundle.files_below(src, sources=True).items():
            files[name + "/" + rel] = data
    for name in re.findall(r'Archive\("(vendor/[a-z0-9.-]+\.hpkg)"\)', manifest.decode()):
        source = agent / bundle.plain(name)
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"Missing approved archive {name}")
        files[name] = source.read_bytes()
    return files


def public_keys(files, name, keys):
    path = {"agent": "manager", "compiler": "analysis/place"}[name] + "/trust.hirsel"
    marker = b'pub const ISSUER_JWKS: String = '
    body = files[path]
    if body.count(marker) != 1:
        raise ValueError(f"Expected one public verifier in {path}")
    before, after = body.split(marker)
    files[path] = before + marker + keys.encode("ascii") + b"\n" + after.split(b"\n", 1)[1]
