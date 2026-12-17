"""Build the owner's private Agents workspace from pinned local programs."""
from hashlib import sha256
import json
from pathlib import Path
import re
import stat
import subprocess

import bundle
from owner import encoded, private_path


ROOT = Path(__file__).resolve().parents[1]
APPS_ROOT = ROOT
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

# Opt-in apps declare themselves in <app>/agent-tools.json alongside a Hirsel workspace
# with <package>/trust.hirsel (ISSUER_JWKS, SESSION_JWKS, trusted_origins()) and an
# optional <app>/web browser view. Discovery grants no authority.
APP_ID = re.compile(r"[a-z][a-z0-9_-]{0,63}")
RESERVED_APPS = frozenset({
    "accounts", "agent", "agents", "client", "codebase", "compiler",
    "desktop", "dev", "distribution", "docs", "home", "hub", "loops",
    "os", "session", "tests", "tools",
})
MANIFEST_REQUIRED = frozenset({"app", "entry", "permissions"})
MANIFEST_OPTIONAL = frozenset({"package", "title", "subject"})
SELECTION = "selection.json"
IDENT = re.compile(r"[A-Za-z0-9_-]{1,64}")
MANIFEST_ROWS = 32
MANIFEST_BYTES = 32768
TITLE_MAX = 64


def valid_app_id(name):
    return (isinstance(name, str) and bool(APP_ID.fullmatch(name))
            and name not in RESERVED_APPS and not name.endswith(("-place", "-program")))


def discover_apps(root=None):
    """Return top-level opt-in app ids declaring agent-tools.json. Discovery grants no authority."""
    base = APPS_ROOT if root is None else Path(root)
    found = []
    for child in sorted(base.iterdir()):
        name = child.name
        if name.startswith(".") or not valid_app_id(name):
            continue
        if child.is_symlink() or not stat.S_ISDIR(child.lstat().st_mode):
            continue
        manifest = child / "agent-tools.json"
        if not (manifest.is_symlink() or manifest.exists()):
            continue
        if manifest.is_symlink() or not stat.S_ISREG(manifest.lstat().st_mode):
            continue
        found.append(name)
    return tuple(found)


def app_has_view(app, root=None, *, strict=True):
    if not valid_app_id(app):
        raise ValueError(f"Invalid app id {app!r}")
    base = APPS_ROOT if root is None else Path(root)
    web = base / app / "web"
    if web.is_symlink():
        if strict:
            raise ValueError(f"Invalid browser view directory for {app}")
        return False
    if not web.exists():
        return False
    if not stat.S_ISDIR(web.lstat().st_mode):
        if strict:
            raise ValueError(f"Invalid browser view directory for {app}")
        return False
    return True


def selection(state):
    """The owner's explicit composition choices. Nothing is selected by default."""
    path = state / SELECTION
    if not (path.is_symlink() or path.exists()):
        return {"provider": None, "dev": False, "apps": []}
    private_path(path, stat.S_ISREG)
    choice = json.loads(path.read_bytes())
    known = set(discover_apps())
    if (not isinstance(choice, dict) or choice.keys() != {"provider", "dev", "apps"}
            or choice["provider"] not in ("openrouter", None) or not isinstance(choice["dev"], bool)
            or not isinstance(choice["apps"], list) or choice["apps"] != sorted(set(choice["apps"]))
            or not set(choice["apps"]) <= known):
        raise ValueError("Invalid composition selection")
    return choice


def choose(state, *, openrouter=None, dev=None, apps=None):
    choice = selection(state)
    if openrouter is not None:
        choice["provider"] = "openrouter" if openrouter else None
    if dev is not None:
        choice["dev"] = dev
    if apps is not None:
        unknown = set(apps) - set(discover_apps())
        if unknown:
            raise ValueError(f"No agent access is defined for {sorted(unknown)}")
        choice["apps"] = sorted(set(apps))
    return choice


def templates(choice):
    return [name for name in TEMPLATES if choice["dev"] or name != "analysis"]


def provider_enabled(state):
    """Only an explicit operator choice may add a provider grant."""
    enabled = selection(state)["provider"] == "openrouter"
    manifest = state / "agents/accounts/place/hirsel.hcfg"
    if manifest.is_symlink() or manifest.exists():
        private_path(manifest, stat.S_ISREG)
        source = (ROOT / "accounts/place/hirsel.hcfg").read_bytes()
        if manifest.read_bytes() != (source if enabled else offline_account(source)):
            raise ValueError("Review Accounts and prepare again with --openrouter or --no-openrouter")
    return enabled


def _regular_file(path, label):
    if path.is_symlink() or not path.exists() or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f"Missing or invalid {label}")


def app_spec(app, root=None):
    """Validate one opt-in app's layout and agent-tools.json declaration."""
    if not valid_app_id(app):
        raise ValueError(f"Invalid app id {app!r}")
    base = APPS_ROOT if root is None else Path(root)
    workspace = base / app
    if workspace.is_symlink() or not workspace.exists() or not stat.S_ISDIR(workspace.lstat().st_mode):
        raise ValueError(f"No agent access is defined for {app}")
    manifest = workspace / "agent-tools.json"
    _regular_file(manifest, f"agent tools for {app}")
    try:
        data = json.loads(manifest.read_bytes())
    except (OSError, ValueError) as exc:
        raise ValueError(f"Missing or invalid agent tools for {app}") from exc
    if (not isinstance(data, dict)
            or not (MANIFEST_REQUIRED <= data.keys() <= (MANIFEST_REQUIRED | MANIFEST_OPTIONAL))
            or data["app"] != app
            or not isinstance(data["entry"], str) or not data["entry"]
            or not isinstance(data["permissions"], list) or not data["permissions"]):
        raise ValueError(f"Invalid agent tools for {app}")
    package = data.get("package", "place")
    if not isinstance(package, str):
        raise ValueError(f"Invalid package path in {app}")
    package = bundle.plain(package)
    pkg_dir = workspace / package
    if pkg_dir.is_symlink() or not pkg_dir.exists() or not stat.S_ISDIR(pkg_dir.lstat().st_mode):
        raise ValueError(f"Missing Place package {package} for {app}")
    for rel in ("hirsel.hcfg", "hirsel.lock", package + "/hirsel.hcfg", package + "/trust.hirsel"):
        _regular_file(workspace / rel, f"{rel} in {app}")
    title = data.get("title")
    if title is None:
        title = app.replace("-", " ").replace("_", " ").title()
    if (not isinstance(title, str) or not title.strip() or len(title) > TITLE_MAX
            or any(ord(c) < 0x20 or ord(c) == 0x7f or c in '"\\' for c in title)):
        raise ValueError(f"Invalid view title in {app}")
    subject = data.get("subject", "owner")
    if not isinstance(subject, str) or not IDENT.fullmatch(subject):
        raise ValueError(f"Invalid sign-in subject in {app}")
    rows = []
    for p in data["permissions"]:
        if (not isinstance(p, dict) or p.keys() != {"key", "action", "name", "description", "tool", "input"}
                or not all(isinstance(p[f], str) and IDENT.fullmatch(p[f]) for f in ("key", "action", "tool"))
                or not p["tool"].startswith("app_")
                or not all(isinstance(p[f], str) and p[f].strip() for f in ("name", "description"))
                or not isinstance(p["input"], dict) or p["input"].get("type") != "object"):
            raise ValueError(f"Invalid agent permission in {app}")
        rows.append({"app": app, "entry": data["entry"], "key": p["key"], "action": p["action"],
                     "name": p["name"], "description": p["description"], "tool": p["tool"],
                     "input": json.dumps(p["input"], ensure_ascii=False, separators=(",", ":"))})
    return {
        "app": app,
        "workspace": workspace,
        "package": package,
        "entry": data["entry"],
        "title": title,
        "subject": subject,
        "has_view": app_has_view(app, base),
        "rows": rows,
    }


def app_manifest(app):
    """Flatten one reviewed agent-tools.json into the manager's trusted rows."""
    return app_spec(app)["rows"]


def app_manifests(apps):
    rows = [row for app in sorted(apps) for row in app_manifest(app)]
    tools = [row["tool"] for row in rows]
    pairs = [(row["app"], row["key"], row["action"]) for row in rows]
    if len(rows) > MANIFEST_ROWS or len(set(tools)) != len(tools) or len(set(pairs)) != len(pairs):
        raise ValueError(f"Agent tools need unique names and at most {MANIFEST_ROWS} rows")
    text = json.dumps(rows, ensure_ascii=False, separators=(",", ":"))
    if len(text.encode()) > MANIFEST_BYTES:
        raise ValueError(f"Agent tools exceed {MANIFEST_BYTES} bytes")
    return text


def literal(text):
    """A Hirsel string literal: only backslash and quote need escapes in compact JSON."""
    if any(ord(c) < 0x20 or ord(c) == 0x7f for c in text):
        raise ValueError("Unexpected control character in a staged constant")
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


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


def without_compiler(files):
    """Drop the compiler class from the composition when the owner did not choose Dev."""
    app = files["app.hirsel"]
    template = b'    let analysis = app.template("analysis", "analysis/place")\n'
    site = b'            http.publish(http.site("*.compilers.os.test", hub)),\n'
    after = b'            http.publish(http.site("*.accounts.os.test", hub)),\n'
    if app.count(template) != 1 or app.count(site) != 1 or app.count(after) != 1:
        raise ValueError("Expected one compiler class in the composition")
    head, rest = app.replace(template, b"").split(site)
    block, tail = rest.split(after)
    if block.count(b"app.class(") != 1 or b'"compilers"' not in block or b"app.pinned(analysis)" not in block:
        raise ValueError("Expected one compiler class in the composition")
    files["app.hirsel"] = head + after + tail
    boot = files["hub/boot.hirsel"]
    # Removing the compiler moves Accounts into slot 8. Sessions stays delegated.
    if boot.count(b"[6u32, 8u32, 9u32]") != 1:
        raise ValueError("Expected the Hub's pinned service slots")
    boot = boot.replace(b"[6u32, 8u32, 9u32]", b"[6u32, 8u32]")
    for line, count in ((b"    compilers: places.Places,\n", 2), (b"    let _ = compilers\n", 1),
                        (b'        Service(name: "compiler", pool: compilers),\n', 1)):
        if boot.count(line) != count:
            raise ValueError("Expected the compiler service in the Hub")
        boot = boot.replace(line, b"")
    if b"compiler" in boot or b"analysis" in files["app.hirsel"]:
        raise ValueError("The compiler is still part of the composition")
    files["hub/boot.hirsel"] = boot


def distribution(*, locked=True, openrouter=False, dev=False, apps=()):
    files = bundle.capture(ROOT / "os", ".")
    files["app.hirsel"] = (DIST / "app.hirsel").read_bytes()
    files["hub/boot.hirsel"] = (DIST / "boot.hirsel").read_bytes()
    manifest = (DIST / "workspace.hcfg").read_bytes()
    files["hirsel.hcfg"] = manifest
    del files["hirsel.lock"]
    if locked:
        files["hirsel.lock"] = (DIST / "workspace.lock").read_bytes()
    if not dev:
        without_compiler(files)

    for src, name in MEMBERS:
        for rel, data in bundle.files_below(src, sources=True).items():
            files[name + "/" + rel] = data
    files["manager/hirsel.hcfg"] = hosted_manager(files["manager/hirsel.hcfg"])
    replace_constant(files, "manager/trust.hirsel", "APP_MANIFESTS", literal(app_manifests(apps)))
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


def replace_constant(files, path, const, value):
    marker = b"pub const " + const.encode() + b": String = "
    body = files[path]
    if body.count(marker) != 1:
        raise ValueError(f"Expected one {const} verifier in {path}")
    before, after = body.split(marker)
    files[path] = before + marker + value.encode() + b"\n" + after.split(b"\n", 1)[1]


def public_keys(files, name, keys):
    for place, const in VERIFIERS[name]:
        replace_constant(files, place + "/trust.hirsel", const, keys)


def workspace_digest(root):
    manifest, _ = bundle.assets([("agents", root)])
    return sha256(encoded(manifest).encode()).hexdigest()


def build_recipe(state, tool, name, packages):
    from workbench import save

    if name not in templates(selection(state)):
        raise ValueError(f"The prepared composition has no {name} template")
    code = state / "code"
    code.mkdir(exist_ok=True, mode=0o700)
    private_path(code, stat.S_ISDIR)
    workspace = state / "agents"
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
        raise ValueError("The workspace changed during recipe assembly")
    record = {"template": name, "workspace": before, "recipe": recipe}
    save(state / f"{name}.recipe.json", record, replace=True)
    return record


def launch_args(state):
    code = state / "code"
    digest = workspace_digest(state / "agents")
    args = ["app.hirsel", "--backend", BACKEND, "--code-store", str(code)]
    for name in templates(selection(state)):
        path = state / f"{name}.recipe.json"
        if not path.exists():
            raise ValueError(f"Build the {name} recipe before starting")
        private_path(path, stat.S_ISREG)
        row = json.loads(path.read_bytes())
        if (not isinstance(row, dict) or row.get("template") != name or row.get("workspace") != digest
                or not isinstance(row.get("recipe"), str) or not re.fullmatch("[0-9a-f]{64}", row["recipe"])):
            raise ValueError(f"Rebuild the {name} recipe for this workspace")
        args.extend(["--recipe", f"{name}={row['recipe']}"])
    private_path(code, stat.S_ISDIR)
    return args
