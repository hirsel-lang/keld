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
DIST = ROOT / "distribution"
VENDOR = ROOT / "agents/vendor"
TEMPLATES = {"agent": "manager", "session": "session", "analysis": "analysis/place",
             "accounts": "accounts/place"}
MEMBERS = [(ROOT / "agents/session", "session"), (ROOT / "agents/manager", "manager"),
           (ROOT / "dev/analysis/lib", "analysis/lib"),
           (ROOT / "dev/analysis/engine", "analysis/engine"),
           (ROOT / "dev/analysis/reader", "analysis/reader"),
           (ROOT / "dev/analysis/place", "analysis/place"),
           (ROOT / "accounts/lib", "accounts/lib"), (ROOT / "accounts/place", "accounts/place")]
# Public verifier labels and the trust constants each one replaces.
VERIFIERS = {
    "agent": [("manager", "ISSUER_JWKS")],
    "compiler": [("analysis/place", "ISSUER_JWKS")],
    "accounts": [("accounts/place", "ISSUER_JWKS")],
    "session": [("accounts/place", "SESSION_JWKS"), ("analysis/place", "SESSION_JWKS")],
}
SESSIONS_GRANT = b'Places(parameter: "sessions", class: "sessions"),'
BACKEND = "cranelift"


def provider_enabled(workspace):
    """Only an explicit operator choice may add a provider grant."""
    selection = workspace.parent / "accounts-provider.json"
    enabled = False
    if selection.is_symlink() or selection.exists():
        private_path(selection, stat.S_ISREG)
        choice = json.loads(selection.read_bytes())
        if choice not in ({"provider": "openrouter"}, {"provider": None}):
            raise ValueError("Invalid Accounts provider selection")
        enabled = choice["provider"] == "openrouter"
    manifest = workspace / "accounts/place/hirsel.hcfg"
    if manifest.is_symlink() or manifest.exists():
        private_path(manifest, stat.S_ISREG)
        source = (ROOT / "accounts/place/hirsel.hcfg").read_bytes()
        if manifest.read_bytes() != (source if enabled else offline_account(source)):
            raise ValueError("Review Accounts and prepare again with --openrouter or --no-openrouter")
    return enabled


def offline_account(manifest, entry="offline"):
    """Remove external grants entirely for installations without a provider."""
    function = b'function: Some("main")'
    if entry not in ("offline", "disconnected") or manifest.count(function) != 1:
        raise ValueError("Expected the Accounts entry")
    program, rest = manifest.split(b"            Net(Resolve(")
    _, tail = rest.split(b"        ]),", 1)
    result = program.replace(function, f'function: Some("{entry}")'.encode()) + b"        ])," + tail
    if b"Net(" in result or b"Secret(" in result:
        raise ValueError("Unexpected provider grant in a disconnected account")
    return result


def distribution(*, locked=True, openrouter=False):
    files = bundle.capture(ROOT / "os", ".")
    files["app.hirsel"] = (DIST / "app.hirsel").read_bytes()
    files["hub/boot.hirsel"] = (DIST / "boot.hirsel").read_bytes()
    manifest = (DIST / "workspace.hcfg").read_bytes()
    files["hirsel.hcfg"] = manifest
    del files["hirsel.lock"]
    if locked:
        files["hirsel.lock"] = (DIST / "workspace.lock").read_bytes()

    for src, name in MEMBERS:
        for rel, data in bundle.files_below(src, sources=True).items():
            files[name + "/" + rel] = data
    files["manager/hirsel.hcfg"] = hosted_manager(files["manager/hirsel.hcfg"])
    if not openrouter:
        path = "accounts/place/hirsel.hcfg"
        files[path] = offline_account(files[path])
    for name in re.findall(r'Archive\("(vendor/[a-z0-9.-]+\.hpkg)"\)', manifest.decode()):
        source = VENDOR / bundle.plain(name).removeprefix("vendor/")
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"Missing approved archive {name}")
        files[name] = source.read_bytes()
    return files


def hosted_manager(manifest):
    """Host the standalone manager under the Hub with its one delegated sessions class."""
    entry, grants = b'function: Some("standalone"),', b"grants: Some([\n"
    if manifest.count(entry) != 1 or manifest.count(grants) != 1 or b"Places(" in manifest:
        raise ValueError("Expected the standalone agent manager manifest")
    head, tail = manifest.replace(entry, b'function: Some("main"),').split(grants)
    indent = tail[:len(tail) - len(tail.lstrip(b" "))]
    return head + grants + indent + SESSIONS_GRANT + b"\n" + tail


def public_keys(files, name, keys):
    for place, const in VERIFIERS[name]:
        path = place + "/trust.hirsel"
        marker = b"pub const " + const.encode() + b": String = "
        body = files[path]
        if body.count(marker) != 1:
            raise ValueError(f"Expected one {const} verifier in {path}")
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
