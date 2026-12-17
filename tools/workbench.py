"""Install Agents, Accounts, the selected apps and optional Dev through the Hub."""

from __future__ import annotations

from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
from urllib.parse import urlsplit, urlunsplit

import analysis
import bundle
import distribution
import hub
from drive import Unconfirmed, bridge, endpoint
from owner import ROOT, encoded, issue, issuer, jwks, mcp_credential, private_path


def stage(workspace, dest, files):
    if dest.exists():
        raise ValueError(f"{dest} already exists")
    inputs = bundle.capture(workspace, ".")
    if files.keys() - inputs.keys():
        raise ValueError("A requested verifier file is missing")
    bundle.write_sources(dest, inputs | files)
    return dest


def browser_origin(base):
    url = urlsplit(base)
    if url.scheme not in ("http", "https") or url.path not in ("", "/"):
        raise ValueError("Expected an isolated child origin")
    wire(base)
    return base.rstrip("/")


def reach_origin(reach):
    base = reach["base"]
    url = urlsplit(base)
    birth, _, suffix = (url.hostname or "").partition(".")
    origin = urlunsplit((url.scheme, url.netloc, "", "", ""))
    if not suffix or birth != reach["place"]["text"] or base != origin + "/hirsel":
        raise ValueError("Expected the issued birth's isolated /hirsel endpoint")
    return browser_origin(origin)


def wire(base):
    url = urlsplit(base)
    if url.scheme not in ("http", "https") or url.query or url.fragment:
        raise ValueError("Expected an HTTP or HTTPS Place address")
    scheme = "wss" if url.scheme == "https" else "ws"
    return endpoint(urlunsplit((scheme, url.netloc, url.path.rstrip("/") + "/hirsel", "", "")))


def trust(key, origin, sessions=None):
    session_keys = jwks(sessions) if sessions else ""
    return (f'pub const ISSUER_JWKS: String = {encoded(jwks(key))}\n\n'
            f'pub const SESSION_JWKS: String = {encoded(session_keys)}\n\n'
            'pub fn trusted_origins() -> List[String] {\n'
            f'    [{encoded(browser_origin(origin))}]\n'
            '}\n').encode()


def generate(component, package, scratch, store):
    output = scratch / component
    cmd = [os.environ.get("HIRSEL", "hirsel"), "sdk", "ts", str(package),
           "--frozen", "--browser-only", "--output", str(output / "sdk" / component),
           "--describe-out", str(output / (component + ".describe"))]
    if store:
        cmd.extend(["--package-store", str(store)])
    output.mkdir(mode=0o700)
    subprocess.run(cmd, check=True)
    return output / "sdk"


CORE_CLIENTS = {
    "codebase": ("dev/codebase", "place"),
    "compiler": ("dev/analysis", "place"),
    "agent": ("agents", "manager"),
    "accounts": ("accounts", "place"),
}
CORE_VIEW_CLIENTS = {"agents": ("agent", "accounts"), "accounts": ("accounts",), "loops": ()}
CORE_VIEW_TITLES = {"agents": "Agents", "accounts": "Accounts", "loops": "Loops"}
VIEW_ASSET_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(?:js|css|svg)")
VIEW_BINDINGS = frozenset({"bindings/wire.js", "bindings/start.js", "bindings/view.js"})
VIEW_ASSETS_MAX = 64
VIEW_ASSETS_BYTES = 4096


def client_names():
    return tuple(CORE_CLIENTS) + distribution.discover_apps()


def view_names():
    apps = tuple(app for app in distribution.discover_apps() if distribution.app_has_view(app, strict=False))
    return tuple(CORE_VIEW_CLIENTS) + apps


def client_target(component):
    if component in CORE_CLIENTS:
        workspace, member = CORE_CLIENTS[component]
        return ROOT / workspace, member
    spec = distribution.app_spec(component)
    return spec["workspace"], spec["package"]


def components_for(view, dev):
    if view == "dev":
        return ("codebase", "compiler") if dev else ("codebase",)
    if view in CORE_VIEW_CLIENTS:
        return CORE_VIEW_CLIENTS[view]
    spec = distribution.app_spec(view)
    if not spec["has_view"]:
        raise ValueError(f"{view} has no browser view")
    return (view,)


def sdk_entries(entries_js):
    """Extract exported PROG-9 entry identities from a generated SDK entries.js."""
    text = entries_js.decode("utf-8")
    identities = set()
    for match in re.finditer(r"identity:\s*Uint8Array\.from\(\[([0-9,\s]+)\]\)", text):
        parts = [piece.strip() for piece in match.group(1).split(",") if piece.strip()]
        identities.add(bytes(int(piece) for piece in parts).decode("utf-8"))
    return identities


def verify_app_entry(app, entries_js):
    spec = distribution.app_spec(app)
    if spec["entry"] not in sdk_entries(entries_js):
        raise ValueError(f"Declared agent entry for {app} is not exported by its Place SDK")


def client_files(component, sdk):
    if component not in CORE_CLIENTS:
        distribution.app_spec(component)
    if not stat.S_ISDIR(sdk.lstat().st_mode):
        raise ValueError(f"Invalid SDK for {component}")
    files = {}
    for name in (component, "client"):
        directory = sdk / name
        entries = bundle.files_below(directory)
        modules = json.loads(entries.get("modules.json", b"null"))
        required = ["modules.json", *(["live.js", "memory.js"] if name == "client" else ["entries.js"])]
        if (not isinstance(modules, list) or not all(isinstance(m, str) for m in modules)
                or len(set(modules)) != len(modules) or not set(required).issubset(modules)):
            raise ValueError(f"Invalid SDK module inventory in {directory}")
        for module in modules:
            if bundle.plain(module) not in entries or Path(module).suffix not in {".js", ".json"}:
                raise ValueError(f"Unexpected module in {directory}")
            files["sdk/" + name + "/" + module] = entries[module]
    if component not in CORE_CLIENTS:
        verify_app_entry(component, files["sdk/" + component + "/entries.js"])
    return files


def fingerprint(files):
    hashes = {name: sha256(data).hexdigest() for name, data in files.items()}
    return sha256(encoded(hashes).encode()).hexdigest()


def compiler_digest():
    tool = shutil.which(os.environ.get("HIRSEL", "hirsel"))
    if not tool:
        raise ValueError("Install Hirsel or set HIRSEL to the path of its executable")
    digest = sha256()
    with open(tool, "rb") as stream:
        while block := stream.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def client_input(name):
    workspace, member = client_target(name)
    return fingerprint(bundle.capture(workspace, member))


def prepare_client(component, directory, store):
    if directory.resolve().is_relative_to(ROOT):
        raise ValueError("Choose an SDK directory outside the project")
    workspace, member = client_target(component)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    private_path(directory, stat.S_ISDIR)
    dest = directory / component
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(f"Choose a new SDK directory. {dest} exists.")
    compiler = compiler_digest()
    before = client_input(component)
    with tempfile.TemporaryDirectory(dir=directory) as work:
        sdk = generate(component, workspace / member, Path(work), store)
        if before != client_input(component) or compiler != compiler_digest():
            raise ValueError("The compiler or the workspace changed during SDK generation")
        record = {"component": component, "compiler": compiler, "source": before,
                  "output": fingerprint(client_files(component, sdk))}
        save(sdk.parent / "receipt.json", record)
        sdk.parent.rename(dest)
        return record


def view_module(view):
    """Emit the fixed build-time registration and static SDK loaders for one view."""
    if view in CORE_VIEW_CLIENTS:
        components = CORE_VIEW_CLIENTS[view]
        if not components:
            raise ValueError(f"{view} does not use browser bindings")
        lines = [f"  app: {json.dumps(view)},"]
    else:
        spec = distribution.app_spec(view)
        if not spec["has_view"]:
            raise ValueError(f"{view} has no browser view")
        components = (view,)
        lines = [
            f"  app: {json.dumps(spec['app'])},",
            f"  subject: {json.dumps(spec['subject'])},",
        ]
    loaders = ",\n".join(
        f"    {json.dumps(name)}: await import({json.dumps(f'../sdk/{name}/entries.js')})"
        for name in components
    )
    lines.append(f"  load: async () => ({{\n{loaders},\n  }}),")
    return ("export const view = Object.freeze({\n" + "\n".join(lines) + "\n});\n").encode("utf-8")


def _flat_view_assets(view, directory):
    public = {}
    for path, data in bundle.files_below(directory).items():
        if "/" in path:
            continue
        if path == "index.html":
            public[path] = data
        elif path.endswith((".js", ".css", ".svg")):
            if not VIEW_ASSET_NAME.fullmatch(path):
                raise ValueError(f"Invalid view asset name {path!r} in {view}")
            public[path] = data
    return public


def view_files(view):
    """Ship the selected app's assets and no other app's startup code."""
    public = {}
    if view == "dev":
        for folder in ("web", "bindings"):
            for path, data in bundle.files_below(ROOT / "dev" / folder).items():
                if folder == "bindings" and path == "index.html":
                    public["index.html"] = data
                elif not path.startswith("test/") and path != "start.js" and path.endswith((".js", ".css")):
                    public[folder + "/" + path] = data
    elif view in CORE_VIEW_CLIENTS:
        public.update(_flat_view_assets(view, ROOT / view / "web"))
        if CORE_VIEW_CLIENTS[view]:
            for path in ("wire.js", "start.js"):
                public["bindings/" + path] = (ROOT / "dev/bindings" / path).read_bytes()
            public["bindings/view.js"] = view_module(view)
    else:
        spec = distribution.app_spec(view)
        if not spec["has_view"]:
            raise ValueError(f"{view} has no browser view")
        public.update(_flat_view_assets(view, spec["workspace"] / "web"))
        for path in ("wire.js", "start.js"):
            public["bindings/" + path] = (ROOT / "dev/bindings" / path).read_bytes()
        public["bindings/view.js"] = view_module(view)
    return public


def public_files(bindings, *, prepared=False, view="dev"):
    """Emit the reviewed sources and the generated SDK inventories only."""
    public = view_files(view)
    expected_clients = components_for(view, "compiler" in bindings)
    if set(expected_clients) != set(bindings):
        raise ValueError(f"The client inventory does not belong to {view}")
    compiler = compiler_digest() if prepared else None
    for component, sdk in bindings.items():
        if prepared:
            private_path(sdk.parent, stat.S_ISDIR)
        files = client_files(component, sdk)
        if prepared:
            receipt = sdk.parent / "receipt.json"
            private_path(receipt, stat.S_ISREG)
            expected = {"component": component, "compiler": compiler, "source": client_input(component),
                        "output": fingerprint(files)}
            if json.loads(receipt.read_bytes()) != expected:
                raise ValueError(f"Rebuild the {component} SDK for this workspace and compiler")
        for key, body in files.items():
            if public.setdefault(key, body) != body:
                raise ValueError(f"The SDK generators did not agree on {key}")
    required_files = ["index.html", *("sdk/" + name + "/entries.js" for name in expected_clients)]
    required_files.extend(["web/dev.js", "bindings/entry.js"] if view == "dev" else
                          ["app.js"] if view == "loops" else
                          ["entry.js", "bindings/wire.js", "bindings/start.js", "bindings/view.js"])
    for required in required_files:
        if required not in public:
            raise ValueError(f"Missing workbench module {required}")
    return public


def assemble(dest, bindings, *, prepared=False, view="dev"):
    public = public_files(bindings, prepared=prepared, view=view)
    dest.mkdir()
    for path, body in public.items():
        file = dest / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(body)


def desktop(dest, store, dev, *, sdk=None, view="dev"):
    """Assemble a publishable directory. No key or running service is required."""
    if dest.resolve().is_relative_to(ROOT):
        raise ValueError("Choose a bundle destination outside the project")
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(f"Choose a new bundle directory. {dest} exists.")
    components = components_for(view, dev)
    with tempfile.TemporaryDirectory(dir=dest.parent) as work:
        root = Path(work)
        if sdk is None:
            bindings = {}
            for name in components:
                workspace, member = client_target(name)
                bindings[name] = generate(name, workspace / member, root, store)
        else:
            private_path(sdk, stat.S_ISDIR)
            bindings = {name: sdk / name / "sdk" for name in components}
        assemble(root / "web", bindings, prepared=sdk is not None, view=view)
        (root / "web").rename(dest)


def desktop_digest(path):
    manifest, _ = bundle.assets([("web", path)])
    return sha256(encoded(manifest).encode()).hexdigest()


def reviewed_desktop(dest, source, digest, dev, *, view="dev"):
    """Freeze exactly the reviewed SDK inventory and local UI before publishing."""
    files = bundle.files_below(source)
    components = components_for(view, dev)
    bindings = {name: source / "sdk" for name in components}
    assemble(dest, bindings, view=view)
    if files != bundle.files_below(dest):
        raise ValueError("The bundle does not match the application sources and SDK inventory")
    if desktop_digest(dest) != digest:
        raise ValueError("The bundle does not match the reviewed SHA-256")


def save(path, data, *, replace=False):
    """Write without exposing or partially replacing a sign-in file or installation receipt."""
    if path.resolve().is_relative_to(ROOT):
        raise ValueError("Choose a private destination outside the project")
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temp = Path(out.name)
        try:
            out.write((encoded(data) + "\n").encode())
            out.flush()
            os.fsync(out.fileno())
            if replace:
                temp.replace(path)
            else:
                os.link(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def sign_in(state, places, *, view, reader=False):
    """Issue only the audiences used by this view. The project never gives a token to Agents."""
    known_apps = distribution.discover_apps()

    def address(label):
        if not places.get(label):
            raise ValueError(f"The installation does not include {label}")
        return browser_origin(places[label])

    def service(name, subject):
        return {"url": wire(address(name)),
                "token": issue(issuer(state, name), "hirsel-os", name, subject)}

    seen = set()
    apps = [name for app in known_apps for name in (app, app + "View")]
    for name in ("desktop", "agent", "codebase", "compiler", "accounts", "accountsView", "agentsView", *apps):
        if name in places:
            origin = urlsplit(address(name)).netloc.lower()
            if origin in seen:
                raise ValueError(f"{name} needs a dedicated origin")
            seen.add(origin)

    if view == "dev":
        browser = address("desktop")
        data = {"version": 1, "project": places["project"], "browser": browser,
                "codebase": service("codebase", "reader:dev" if reader else "owner")}
        if "compiler" in places and not reader:
            data["compiler"] = service("compiler", "dev")
        if "agentsView" in places:
            data["agentsView"] = address("agentsView") + "/"
        return data
    if view == "agents":
        if reader:
            raise ValueError("An Agents session requires its own personal connection")
        data = {"version": 1, "app": view, "browser": address("agentsView"),
                "agent": service("agent", "personal"), "accounts": service("accounts", "viewer"),
                "accountsView": address("accountsView") + "/", "forkReady": places.get("forkReady") is True}
        if places.get("project") and "codebase" in places:
            data.update(project=places["project"], devView=address("desktop") + "/")
        return data
    if view == "accounts":
        return {"version": 1, "app": view, "browser": address("accountsView"),
                "accounts": service("accounts", "viewer" if reader else "owner"),
                "providerReady": places.get("providerReady") is True, "agentsView": address("agentsView") + "/"}
    if view in known_apps:
        spec = distribution.app_spec(view)
        if not spec["has_view"]:
            raise ValueError(f"{view} has no browser view")
        if reader:
            raise ValueError(f"{view} has no reader connection")
        return {"version": 1, "app": view, "browser": address(view + "View"), view: service(view, spec["subject"])}
    raise ValueError(f"Unknown view {view}")


def connection(state, path, reader, *, view="agents"):
    install = state / "dev.json"
    private_path(install, stat.S_ISREG)
    data = sign_in(state, json.loads(install.read_text()), reader=reader, view=view)
    save(path, data)
    print(f'Open {data["browser"]}/ and select {path}. This file expires in 15 minutes.')


def require_reach(observed):
    if observed["active"] is not True:
        raise ValueError("The reviewed release is no longer active")
    reach = observed["child"]["value"]["reach"]
    reach_origin(reach)
    return reach


def reviewed_reach(session, state, url, key):
    """Check the live child against its saved installation without ever creating one."""
    record = state / (key + ".json")
    private_path(record, stat.S_ISREG)
    prior, _ = hub.predecessor(record, url, hub.name(key))
    activation = hub.activation_of(prior)
    current = hub.observe(session, url, hub.name(key), prior["template"])
    if current["child"] != prior["child"]:
        raise ValueError(f"The birth or address of {key} has changed. Inspect it before continuing.")
    reach = require_reach(current)
    if hub.activation_of(current) != activation:
        raise ValueError(f"The activation of {key} has changed. Review it before continuing.")
    return reach


def install(session, state, url, key, workspace, package, directories, store):
    """Create new applications and return the issued reach. Never replace an unrelated or moved instance."""
    record = state / (key + ".json")
    if record.exists():
        return reviewed_reach(session, state, url, key)
    if hub.observe(session, url, hub.name(key))["child"] != hub.NONE:
        raise ValueError(f"{key} already exists without a local receipt. Inspect it before continuing.")
    publication = hub.publish(session, workspace, package, [], directories, store)
    args = hub.parser().parse_args(["--url", url, "install", key, "--template", publication["template"]["hash"]])
    receipt = hub.run(session, args)
    reach = require_reach(receipt)
    hub.activation_of(receipt)
    save(record, receipt)
    return reach


def provision(session, state, url, name, ui, *, links=None):
    """Bind the singleton to its reviewed browser and service addresses."""
    origin = browser_origin(ui)
    seed = origin if links is None else encoded(links)
    if len(seed.encode()) > 1024:
        raise ValueError("Service addresses exceed the Hub seed limit")
    record = state / ("service-" + name + ".json")
    current = session.call("main/service", name=name)
    if record.exists():
        private_path(record, stat.S_ISREG)
        prior = json.loads(record.read_text())
        if prior["hub"] != url or prior["service"] != name or prior["browser"] != origin or prior.get("links") != links:
            raise ValueError(f"Review the changed {name} service binding before continuing")
        if current == hub.NONE or prior["reach"] != current["value"]["reach"]:
            raise ValueError(f"The {name} service has moved. Review its birth before continuing.")
        return reach_origin(prior["reach"])
    if current != hub.NONE:
        raise ValueError(f"Inspect the existing {name} service before provisioning")
    created = session.call("main/provision", name=name, seed=seed.encode("utf-8").hex())
    if created["tag"] != "Created":
        raise Unconfirmed(f"The {name} service appeared concurrently")
    observed = session.call("main/service", name=name)
    reach = created["value"]
    if observed == hub.NONE or observed["value"]["reach"] != reach:
        raise Unconfirmed(f"Could not confirm {name} after provisioning")
    address = reach_origin(reach)
    if address == origin:
        raise ValueError("The service needs a separate origin")
    save(record, {"hub": url, "service": name, "browser": origin, "links": links, "reach": reach})
    return address


def deposit(session, root, content):
    if not content or bundle.library_digest(content) != root:
        raise ValueError(f"Missing or changed compiler input {root}")
    size = 65536
    for offset in range(0, len(content), size):
        part = content[offset:offset+size]
        sealed = session.call("main/deposit", root=root, offset=offset, total=len(content), part=part.hex())
        if sealed is not (offset + len(part) == len(content)):
            raise Unconfirmed(f"The compiler did not confirm the expected package boundary for {root}")


def install_libraries(state, compiler, store, workspaces):
    roots = set()
    for path in workspaces:
        roots.update(analysis.layout((path / "hirsel.lock").read_bytes())[1])
    token = mcp_credential(issuer(state, "compiler"), "compiler", "installer")
    with bridge(wire(compiler), "COMPILER_CREDENTIAL", ["main/deposit"], credential=token) as session:
        for root in sorted(roots):
            deposit(session, root, analysis.library(store, root))


def view_title(view):
    if view in CORE_VIEW_TITLES:
        return CORE_VIEW_TITLES[view]
    spec = distribution.app_spec(view)
    if not spec["has_view"]:
        raise ValueError(f"{view} has no browser view")
    return spec["title"]


def view_allowlist(view, web):
    files = bundle.files_below(web)
    uses_bindings = view not in CORE_VIEW_CLIENTS or bool(CORE_VIEW_CLIENTS[view])
    expected_bindings = VIEW_BINDINGS if uses_bindings else frozenset()
    allowlist = []
    for path in sorted(files):
        if path == "index.html" or path.startswith("sdk/"):
            continue
        if path in expected_bindings:
            allowlist.append(path)
        elif "/" not in path and VIEW_ASSET_NAME.fullmatch(path):
            allowlist.append(path)
        else:
            raise ValueError(f"Unapproved view asset {path!r} in {view}")
    if not allowlist or len(allowlist) > VIEW_ASSETS_MAX:
        raise ValueError(f"Invalid view asset count in {view}")
    encoded_list = "|" + "|".join(allowlist) + "|"
    if len(encoded_list.encode("utf-8")) > VIEW_ASSETS_BYTES:
        raise ValueError(f"View asset allowlist exceeds {VIEW_ASSETS_BYTES} bytes in {view}")
    return encoded_list


def stage_view_program(program, dest, view, web):
    files = {"main.hirsel": (program / "main.hirsel").read_bytes()}
    distribution.replace_constant(files, "main.hirsel", "VIEW_TITLE", distribution.literal(view_title(view)))
    distribution.replace_constant(files, "main.hirsel", "VIEW_ASSETS", distribution.literal(view_allowlist(view, web)))
    return stage(program, dest, files)


def install_view(session, state, url, key, view, root, store, dev, reviewed):
    web = root / view
    if (state / (key + ".json")).exists():
        if reviewed:
            raise ValueError(f"{key} is already installed. Inspect it before changing the release.")
        return reach_origin(install(session, state, url, key, None, ".", [], store))
    if reviewed:
        directory, digest = reviewed
        reviewed_desktop(web, Path(directory), digest, dev, view=view)
    else:
        desktop(web, store, dev, view=view)
    program = ROOT / "dev/desktop"
    if view != "dev":
        program = stage_view_program(program, root / (view + "-program"), view, web)
    return reach_origin(install(session, state, url, key, program, ".", [("web", web)], store))


def app_trust(source, owner, sessions, origin):
    """Stage one app's verifiers: the owner's browser key, the agent session key and its view."""
    files = {"trust.hirsel": source}
    distribution.replace_constant(files, "trust.hirsel", "ISSUER_JWKS", encoded(jwks(owner)))
    distribution.replace_constant(files, "trust.hirsel", "SESSION_JWKS", encoded(jwks(sessions)))
    empty = b"pub fn trusted_origins() -> List[String] {\n    list.new()\n}\n"
    if files["trust.hirsel"].count(empty) != 1:
        raise ValueError("Expected the app's trusted origins")
    if origin is None:
        return files["trust.hirsel"]
    allowed = f"pub fn trusted_origins() -> List[String] {{\n    [{encoded(browser_origin(origin))}]\n}}\n"
    return files["trust.hirsel"].replace(empty, allowed.encode())


def install_app(session, state, url, app, view, root, store):
    """Install the selected app's Place trusting its view, its owner and agent sessions only."""
    spec = distribution.app_spec(app)
    workspace, package = spec["workspace"], spec["package"]
    key = app + "-place"
    if view is None and not (state / (key + ".json")).exists():
        sdk_root = root / (app + "-sdk")
        sdk_root.mkdir(mode=0o700)
        sdk = generate(app, workspace / package, sdk_root, store)
        client_files(app, sdk)
    owner = issuer(state, app, create=not (state / (key + ".json")).exists())
    path = package + "/trust.hirsel"
    staged = stage(workspace, root / (app + "-place"),
                   {path: app_trust((workspace / path).read_bytes(), owner, issuer(state, "session"), view)})
    return install(session, state, url, key, staged, package, [], store)


def ensure_main_target(codebase_origin, codebase_key):
    with bridge(wire(codebase_origin), "CODEBASE_CREDENTIAL", ["codebase/create_target"],
                credential=mcp_credential(codebase_key, "codebase", "owner")) as s:
        main = s.read("codebase/read_head", "main")
        if main["tag"] == "Absent":
            s.call("codebase/create_target", name="main")
        elif main["tag"] != "Found":
            raise Unconfirmed("Could not confirm the current main target")


def setup_plain_dev(state, args):
    if args.accounts_bundle or args.agents_bundle or args.app_bundle or args.through not in (None, "desktop", "codebase"):
        raise ValueError("Accounts, Agents and app options require an Agents composition")
    url = endpoint(args.url)
    admin = issuer(state, "hub")
    codebase = issuer(state, "codebase", create=not (state / "dev-codebase.json").exists())
    store = args.store
    actions = ("list_apps", "describe", "reconcile", "install", "begin_packages", "finish_packages",
               "begin_assets", "finish_assets", "need", "put", "publish", "publication")
    places = {}
    with tempfile.TemporaryDirectory(dir=state) as work:
        root = Path(work)
        if args.bundle and (state / "dev-desktop.json").exists():
            raise ValueError("The desktop is already installed. Inspect it before changing the release.")
        with bridge(url, "HUB_JWT_HEX", ["main/" + op for op in actions],
                    credential=mcp_credential(admin, "hub", "admin")) as s:
            services_here = s.call("main/list_apps", after=hub.NONE, limit=1)["services"]
            if services_here:
                raise ValueError("This Hub runs services; use an Agents deployment state directory")
            places["desktop"] = install_view(s, state, url, "dev-desktop", "dev", root, store, False, args.bundle)
            if args.through == "desktop":
                print(f"Installed the desktop at {places['desktop']}")
                return
            repo = stage(ROOT / "dev/codebase", root / "project",
                         {"place/trust.hirsel": trust(codebase, places["desktop"], None)})
            places["codebase"] = reach_origin(install(s, state, url, "dev-codebase", repo, "place", [], store))
            places["project"] = args.project
            if args.through == "codebase":
                print(f"Installed Codebase at {places['codebase']}")
                return
    ensure_main_target(places["codebase"], codebase)
    sign_in(state, places, view="dev")
    save(state / "dev.json", places, replace=True)
    print(json.dumps(places, indent=2))


def setup(state, args):
    agents_dir = state / "agents"
    plain_dir = state / "os"
    has_agents = agents_dir.is_symlink() or agents_dir.exists()
    has_plain = plain_dir.is_symlink() or plain_dir.exists()
    if has_agents and has_plain:
        raise ValueError("Keep plain Hub and Agents deployments in separate state directories")
    if not has_agents and not has_plain:
        raise ValueError("Prepare the Hub in this state directory before running setup")
    if has_plain:
        return setup_plain_dev(state, args)

    known_apps = distribution.discover_apps()
    choice = distribution.selection(state)
    deployed = state / "agents/manager/trust.hirsel"
    private_path(deployed, stat.S_ISREG)
    staged = (b"pub const APP_MANIFESTS: String = "
              + distribution.literal(distribution.app_manifests(choice["apps"])).encode() + b"\n")
    if deployed.read_bytes().count(staged) != 1:
        raise ValueError("The reviewed app tools changed. Prepare again, rebuild and review the classes.")
    dev = choice["dev"]
    specs = {app: distribution.app_spec(app) for app in choice["apps"]}
    bundles = {}
    for app, directory, digest in args.app_bundle:
        if app not in specs or app in bundles:
            raise ValueError(f"{app} is not a selected app")
        if not specs[app]["has_view"]:
            raise ValueError(f"{app} has no browser view")
        bundles[app] = (directory, digest)
    if not dev and (args.bundle or args.through in ("desktop", "codebase")):
        raise ValueError("Dev was not selected. Prepare again with --dev.")
    if args.through in known_apps and args.through not in specs:
        raise ValueError(f"{args.through} is not a selected app")
    url = endpoint(args.url)
    admin = issuer(state, "hub")
    for name in ("agent", "accounts", *(("compiler",) if dev else ())):
        issuer(state, name)
    sessions = issuer(state, "session")
    store = args.store
    actions = ("list_apps", "describe", "reconcile", "install", "begin_packages", "finish_packages",
               "begin_assets", "finish_assets", "need", "put", "publish", "publication", "provision", "service")
    places = {}
    with tempfile.TemporaryDirectory(dir=state) as work:
        root = Path(work)
        if args.bundle and (state / "dev-desktop.json").exists():
            raise ValueError("The desktop is already installed. Inspect it before changing the release.")
        with bridge(url, "HUB_JWT_HEX", ["main/" + op for op in actions],
                    credential=mcp_credential(admin, "hub", "admin")) as s:
            services_here = s.call("main/list_apps", after=hub.NONE, limit=1)["services"]
            if set(services_here) != {"agent", "accounts", *(("compiler",) if dev else ())}:
                raise ValueError("This Hub does not run the prepared Agents composition")
            for name in ("accounts", "agents"):
                places[name + "View"] = install_view(s, state, url, name, name, root, store, False,
                                                     getattr(args, name + "_bundle"))
                if args.through == name:
                    print(f"Installed the {name} view at {places[name + 'View']}")
                    return
            if dev:
                codebase = issuer(state, "codebase", create=not (state / "dev-codebase.json").exists())
                places["desktop"] = install_view(s, state, url, "dev-desktop", "dev", root, store, True, args.bundle)
                if args.through == "desktop":
                    print(f"Installed the desktop at {places['desktop']}")
                    return
                repo = stage(ROOT / "dev/codebase", root / "project",
                             {"place/trust.hirsel": trust(codebase, places["desktop"], sessions)})
                places["codebase"] = reach_origin(install(s, state, url, "dev-codebase", repo, "place", [], store))
                places["project"] = args.project
                if args.through == "codebase":
                    print(f"Installed Codebase at {places['codebase']}")
                    return
            pins = []
            for app in choice["apps"]:
                view_origin = None
                if specs[app]["has_view"]:
                    view_origin = install_view(s, state, url, app, app, root, store, False, bundles.get(app))
                    places[app + "View"] = view_origin
                reach = install_app(s, state, url, app, view_origin, root, store)
                places[app] = reach_origin(reach)
                pins.append({"app": app, "birth": reach["place"]["text"], "url": wire(places[app])})
                if args.through == app:
                    print(f"Installed {app} at {places[app]}")
                    return
            places["accounts"] = provision(s, state, url, "accounts", places["accountsView"],
                                           links=[places["accountsView"], places["agentsView"]])
            project = None
            if dev:
                places["compiler"] = provision(s, state, url, "compiler", places["desktop"])
                project = {"url": wire(places["codebase"]), "compiler": wire(places["compiler"])}
            routes = {"origin": places["agentsView"], "accounts": wire(places["accounts"]),
                      "project": project, "apps": pins}
            places["agent"] = provision(s, state, url, "agent", places["agentsView"], links=routes)
            places["providerReady"] = distribution.provider_enabled(state)
    if dev:
        workspaces = [ROOT / name for name in ("agents", "accounts", "dev/desktop", "dev/codebase",
                                               "dev/analysis", "os")]
        for app in known_apps:
            workspace = distribution.APPS_ROOT / app
            lock = workspace / "hirsel.lock"
            if not lock.is_symlink() and lock.is_file():
                workspaces.append(workspace)
        install_libraries(state, places["compiler"], store, workspaces)
        ensure_main_target(places["codebase"], codebase)
    app_views = [app for app in choice["apps"] if specs[app]["has_view"]]
    for view in ("agents", "accounts", *app_views, *(("dev",) if dev else ())):
        sign_in(state, places, view=view)
    save(state / "dev.json", places, replace=True)
    print(json.dumps(places, indent=2))
