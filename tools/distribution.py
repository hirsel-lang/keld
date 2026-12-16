"""Build the Dev operator's private workspace from pinned local programs."""
from hashlib import sha256
import json
from pathlib import Path
import re
import stat
import subprocess

import bundle
from owner import encoded, private_path


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dev/distribution"
TEMPLATES = {"agent": "manager", "session": "session", "analysis": "analysis/place"}
BACKEND = "cranelift"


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
                      (ROOT / "dev/analysis/reader", "analysis/reader"),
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


def workspace_digest(root):
    manifest, _ = bundle.assets([("dev", root)])
    return sha256(encoded(manifest).encode()).hexdigest()


def build_recipe(state, tool, name, packages):
    from workbench import save

    code = state / "code"
    code.mkdir(exist_ok=True, mode=0o700)
    private_path(code, stat.S_ISDIR)
    workspace = state / "dev"
    before = workspace_digest(workspace)
    cmd = [tool, "build", str(workspace / TEMPLATES[name]), "--backend", BACKEND,
           "--emit", "recipe", "--frozen", "--code-store", str(code),
           "--package-store", str(packages), "--json"]
    result = subprocess.run(cmd, stdout=subprocess.PIPE)
    if result.returncode:
        raise ValueError(f"{name} recipe build failed. {result.stdout.decode(errors='replace')}")
    report = json.loads(result.stdout)
    if not isinstance(report, dict) or not isinstance(report.get("result"), dict):
        raise ValueError(f"No recipe result for {name}")
    recipe = report["result"].get("recipe")
    if (report.get("exit") != 0 or (report.get("outcome") or {}).get("kind") != "Published"
            or not isinstance(recipe, str) or not re.fullmatch("[0-9a-f]{64}", recipe)):
        raise ValueError(f"No confirmed recipe for {name}")
    if before != workspace_digest(workspace):
        raise ValueError("The Dev workspace changed during recipe assembly")
    record = {"template": name, "workspace": before, "recipe": recipe}
    save(state / f"{name}.recipe.json", record, replace=True)
    return record


def dev_args(state):
    code = state / "code"
    digest = workspace_digest(state / "dev")
    args = ["app.hirsel", "--backend", BACKEND, "--code-store", str(code)]
    for name in TEMPLATES:
        path = state / f"{name}.recipe.json"
        if not path.exists():
            raise ValueError(f"Build the {name} recipe before starting Dev")
        private_path(path, stat.S_ISREG)
        row = json.loads(path.read_bytes())
        if (not isinstance(row, dict) or row.get("template") != name or row.get("workspace") != digest
                or not isinstance(row.get("recipe"), str) or not re.fullmatch("[0-9a-f]{64}", row["recipe"])):
            raise ValueError(f"Rebuild the {name} recipe for this Dev workspace")
        args.extend(["--recipe", f"{name}={row['recipe']}"])
    private_path(code, stat.S_ISDIR)
    return args
