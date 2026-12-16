"""Assemble the Dev application and connect it to owner-selected Places."""

from __future__ import annotations

from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
from urllib.parse import urlsplit, urlunsplit

import analysis
import bundle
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


CLIENTS = {"codebase": "dev/codebase/place", "compiler": "dev/analysis/place",
           "agent": "agents/manager", "accounts": "accounts/place", "mosaic": "mosaic/place"}
VIEW_CLIENTS = {"agents": ("agent", "accounts"), "accounts": ("accounts",), "mosaic": ("mosaic",), "loops": ()}


def components_for(view, dev):
    if view == "dev":
        return ("codebase", "compiler") if dev else ("codebase",)
    return VIEW_CLIENTS[view]


def client_files(component, sdk):
    if component not in CLIENTS or not stat.S_ISDIR(sdk.lstat().st_mode):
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
    workspace, member = CLIENTS[name].rsplit("/", 1)
    return fingerprint(bundle.capture(ROOT / workspace, member))


def prepare_client(component, directory, store):
    if directory.resolve().is_relative_to(ROOT):
        raise ValueError("Choose an SDK directory outside the project")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    private_path(directory, stat.S_ISDIR)
    dest = directory / component
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(f"Choose a new SDK directory. {dest} exists.")
    compiler = compiler_digest()
    before = client_input(component)
    with tempfile.TemporaryDirectory(dir=directory) as work:
        sdk = generate(component, ROOT / CLIENTS[component], Path(work), store)
        if before != client_input(component) or compiler != compiler_digest():
            raise ValueError("The compiler or the workspace changed during SDK generation")
        record = {"component": component, "compiler": compiler, "source": before,
                  "output": fingerprint(client_files(component, sdk))}
        save(sdk.parent / "receipt.json", record)
        sdk.parent.rename(dest)
        return record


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
    elif view in VIEW_CLIENTS:
        for path, data in bundle.files_below(ROOT / view / "web").items():
            if "/" not in path and (path == "index.html" or path.endswith((".js", ".css", ".svg"))):
                public[path] = data
        if VIEW_CLIENTS[view]:
            for path in ("wire.js", "start.js"):
                public["bindings/" + path] = (ROOT / "dev/bindings" / path).read_bytes()
    else:
        raise ValueError(f"No browser view called {view}")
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
                          ["app.js" if view == "loops" else "entry.js"])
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
            bindings = {name: generate(name, ROOT / CLIENTS[name], root, store)
                        for name in components}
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


def sign_in(state, places, *, reader=False, view="dev"):
    """Issue only the audiences used by this view. The project never gives a token to Agents."""
    def address(label):
        if not places.get(label):
            raise ValueError(f"The installation does not include {label}")
        return browser_origin(places[label])

    def service(name, subject):
        return {"url": wire(address(name)),
                "token": issue(issuer(state, name), "hirsel-os", name, subject)}

    seen = set()
    for name in ("desktop", "agent", "codebase", "compiler", "accounts", "accountsView", "agentsView"):
        if name in places:
            origin = urlsplit(address(name)).netloc.lower()
            if origin in seen:
                raise ValueError(f"{name} needs a dedicated origin")
            seen.add(origin)

    if view == "dev":
        data = {"version": 1, "project": places["project"], "browser": address("desktop"),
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
    raise ValueError(f"Unknown view {view}")


def connection(state, path, reader, *, view="dev"):
    install = state / "dev.json"
    private_path(install, stat.S_ISREG)
    data = sign_in(state, json.loads(install.read_text()), reader=reader, view=view)
    save(path, data)
    print(f'Open {data["browser"]}/ and select {path}. This file expires in 15 minutes.')


def require_origin(observed):
    if observed["active"] is not True:
        raise ValueError("The reviewed release is no longer active")
    reach = observed["child"]["value"]["reach"]
    return reach_origin(reach)


def install(session, state, url, key, workspace, package, directories, store):
    """Create new applications. Never replace an unrelated or moved instance."""
    record = state / (key + ".json")
    if record.exists():
        private_path(record, stat.S_ISREG)
        prior, _ = hub.predecessor(record, url, hub.name(key))
        activation = hub.activation_of(prior)
        current = hub.observe(session, url, hub.name(key), prior["template"])
        if current["child"] != prior["child"]:
            raise ValueError(f"The birth or address of {key} has changed. Inspect it before continuing.")
        origin = require_origin(current)
        if hub.activation_of(current) != activation:
            raise ValueError(f"The activation of {key} has changed. Review it before continuing.")
        return origin
    if hub.observe(session, url, hub.name(key))["child"] != hub.NONE:
        raise ValueError(f"{key} already exists without a local receipt. Inspect it before continuing.")
    publication = hub.publish(session, workspace, package, [], directories, store)
    args = hub.parser().parse_args(["--url", url, "install", key, "--template", publication["template"]["hash"]])
    receipt = hub.run(session, args)
    origin = require_origin(receipt)
    hub.activation_of(receipt)
    save(record, receipt)
    return origin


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


def install_view(session, state, url, key, view, root, store, dev, reviewed):
    web = root / view
    if (state / (key + ".json")).exists():
        if reviewed:
            raise ValueError(f"{key} is already installed. Inspect it before changing the release.")
    elif reviewed:
        directory, digest = reviewed
        reviewed_desktop(web, Path(directory), digest, dev, view=view)
    else:
        desktop(web, store, dev, view=view)
    program = ROOT / "dev/desktop"
    if view != "dev":
        title = {"agents": "Agents", "accounts": "Accounts"}[view]
        source = (program / "main.hirsel").read_bytes()
        if source.count(b'value: "Hirsel Dev"') != 1:
            raise ValueError("Missing view title")
        program = stage(program, root / (view + "-program"),
                        {"main.hirsel": source.replace(b'value: "Hirsel Dev"', b'value: "' + title.encode() + b'"')})
    return install(session, state, url, key, program, ".", [("web", web)], store)


def setup(state, args):
    if not args.dev and (args.through in ("agents", "accounts") or args.agents_bundle or args.accounts_bundle):
        raise ValueError("Independent service views require the mixed composition")
    url = endpoint(args.url)
    admin = issuer(state, "hub")
    codebase = issuer(state, "codebase", create=not (state / "dev-codebase.json").exists())
    store = args.store
    actions = ("list_apps", "describe", "reconcile", "install", "begin_packages", "finish_packages",
               "begin_assets", "finish_assets", "need", "put", "publish", "publication")
    with tempfile.TemporaryDirectory(dir=state) as work:
        root = Path(work)
        services = {}
        sessions = None
        if args.dev:
            for name in ("agent", "compiler", "accounts"):
                issuer(state, name)
            sessions = issuer(state, "session")
            actions += ("provision", "service")
        if args.bundle and (state / "dev-desktop.json").exists():
            raise ValueError("The desktop is already installed. Inspect it before changing the release.")
        with bridge(url, "HUB_JWT_HEX", ["main/" + op for op in actions],
                    credential=mcp_credential(admin, "hub", "admin")) as s:
            services_here = s.call("main/list_apps", after=hub.NONE, limit=1)["services"]
            if args.dev and set(services_here) != {"agent", "compiler", "accounts"}:
                raise ValueError("This Hub does not have the Dev services")
            if not args.dev and services_here:
                raise ValueError("Use setup --dev with the Dev composition")
            ui = install_view(s, state, url, "dev-desktop", "dev", root, store, args.dev, args.bundle)
            if args.through == "desktop":
                print(f"Installed the desktop at {ui}")
                return
            repo = stage(ROOT / "dev/codebase", root / "project",
                         {"place/trust.hirsel": trust(codebase, ui, sessions)})
            source = install(s, state, url, "dev-codebase", repo, "place", [], store)
            if args.through == "codebase":
                print(f"Installed Codebase at {source}")
                return
            if args.dev:
                for name in ("accounts", "agents"):
                    address = install_view(s, state, url, name, name, root, store, True,
                                           getattr(args, name + "_bundle"))
                    services[name + "View"] = address
                    if args.through == name:
                        print(f"Installed the {name} view at {address}")
                        return
                services["compiler"] = provision(s, state, url, "compiler", ui)
                services["accounts"] = provision(s, state, url, "accounts", services["accountsView"],
                                                links=[services["accountsView"], services["agentsView"]])
                routes = {"origin": services["agentsView"], "accounts": wire(services["accounts"]),
                          "project": {"url": wire(source), "compiler": wire(services["compiler"])}}
                services["agent"] = provision(s, state, url, "agent", services["agentsView"], links=routes)
                from distribution import provider_enabled
                services["providerReady"] = provider_enabled(state / "dev")
    places = {"project": args.project, "desktop": ui, "codebase": source}
    places.update(services)
    if args.dev:
        install_libraries(state, services["compiler"], store,
                          [ROOT / name for name in ("agents", "accounts", "mosaic", "dev/desktop", "dev/codebase",
                                                     "dev/analysis", "os")])
    with bridge(wire(source), "CODEBASE_CREDENTIAL", ["codebase/create_target"],
                credential=mcp_credential(codebase, "codebase", "owner")) as s:
        main = s.read("codebase/read_head", "main")
        if main["tag"] == "Absent":
            s.call("codebase/create_target", name="main")
        elif main["tag"] != "Found":
            raise Unconfirmed("Could not confirm the current main target")
    for view in (["dev", "accounts", "agents"] if args.dev else ["dev"]):
        sign_in(state, places, view=view)
    save(state / "dev.json", places, replace=True)
    print(json.dumps(places, indent=2))
