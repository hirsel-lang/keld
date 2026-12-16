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
from owner import ROOT, encoded, issue, issuer, jwks, private_path


def stage(workspace, dest, files):
    if dest.exists():
        raise ValueError(f"{dest} already exists")
    inputs = bundle.capture(workspace, ".")
    if files.keys() - inputs.keys():
        raise ValueError("A requested verifier file is missing")
    for name, body in (inputs | files).items():
        target = dest / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)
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


def trust(key, origin):
    return (f'pub const ISSUER_JWKS: String = {encoded(jwks(key))}\n\n'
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


CLIENTS = {"codebase": "codebase/place", "agent": "agent/manager", "compiler": "analysis/place"}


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
    workspace, member = CLIENTS[name].split("/")
    return fingerprint(bundle.capture(ROOT / "dev" / workspace, member))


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
        sdk = generate(component, ROOT / "dev" / CLIENTS[component], Path(work), store)
        if before != client_input(component) or compiler != compiler_digest():
            raise ValueError("The compiler or the workspace changed during SDK generation")
        record = {"component": component, "compiler": compiler, "source": before,
                  "output": fingerprint(client_files(component, sdk))}
        save(sdk.parent / "receipt.json", record)
        sdk.parent.rename(dest)
        return record


def public_files(bindings, *, prepared=False):
    """Emit the reviewed sources and the generated SDK inventories only."""
    public = {}
    for folder in ("web", "bindings"):
        root = ROOT / "dev" / folder
        for path, data in bundle.files_below(root).items():
            if folder == "bindings" and path == "index.html":
                public["index.html"] = data
            elif not path.startswith("test/") and path.endswith((".js", ".css")):
                public[folder + "/" + path] = data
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
    for required in ("index.html", "web/dev.js", "bindings/entry.js", "sdk/codebase/entries.js"):
        if required not in public:
            raise ValueError(f"Missing workbench module {required}")
    return public


def assemble(dest, bindings, *, prepared=False):
    public = public_files(bindings, prepared=prepared)
    dest.mkdir()
    for path, body in public.items():
        file = dest / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(body)


def desktop(dest, store, dev, *, sdk=None):
    """Assemble a publishable directory. No key or running service is required."""
    if dest.resolve().is_relative_to(ROOT):
        raise ValueError("Choose a bundle destination outside the project")
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(f"Choose a new bundle directory. {dest} exists.")
    components = CLIENTS if dev else ["codebase"]
    with tempfile.TemporaryDirectory(dir=dest.parent) as work:
        root = Path(work)
        if sdk is None:
            bindings = {name: generate(name, ROOT / "dev" / CLIENTS[name], root, store)
                        for name in components}
        else:
            private_path(sdk, stat.S_ISDIR)
            bindings = {name: sdk / name / "sdk" for name in components}
        assemble(root / "web", bindings, prepared=sdk is not None)
        (root / "web").rename(dest)


def desktop_digest(path):
    manifest, _ = bundle.assets([("web", path)])
    return sha256(encoded(manifest).encode()).hexdigest()


def reviewed_desktop(dest, source, digest, dev):
    """Freeze exactly the reviewed SDK inventory and local UI before publishing."""
    files = bundle.files_below(source)
    components = CLIENTS if dev else ["codebase"]
    bindings = {name: source / "sdk" for name in components}
    assemble(dest, bindings)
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


def sign_in(state, places, *, reader=False):
    ui = browser_origin(places["desktop"])
    base = browser_origin(places["codebase"])
    if ui == base:
        raise ValueError("The desktop and Codebase need separate origins")
    source = issuer(state, "codebase")
    account = "reader:dev" if reader else "owner"
    data = {
        "version": 1, "project": places["project"], "browser": ui,
        "codebase": {"url": wire(base), "token": issue(source, "hirsel-os", "codebase", account)},
    }
    if "agent" in places and not reader:
        agent = browser_origin(places["agent"])
        if agent in (ui, base):
            raise ValueError("The manager needs a dedicated origin")
        data["agent"] = {
            "url": wire(agent), "token": issue(issuer(state, "agent"), "hirsel-os", "agent", "dev"),
            "access": issue(source, "hirsel-os", "codebase", "agent:dev"),
        }
    if "compiler" in places and not reader:
        compiler = browser_origin(places["compiler"])
        if compiler in (ui, base, places.get("agent")):
            raise ValueError("The compiler needs a dedicated origin")
        signing = issuer(state, "compiler")
        data["compiler"] = {
            "url": wire(compiler),
            "token": issue(signing, "hirsel-os", "compiler", "dev"),
        }
        if "agent" in data:
            data["compiler"]["access"] = issue(signing, "hirsel-os", "compiler", "agent:dev")
    return data


def connection(state, path, reader):
    install = state / "dev.json"
    private_path(install, stat.S_ISREG)
    data = sign_in(state, json.loads(install.read_text()), reader=reader)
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


def provision(session, state, url, name, ui):
    """Bind the singleton to the exact desktop which will open it."""
    origin = browser_origin(ui)
    record = state / ("service-" + name + ".json")
    current = session.call("main/service", name=name)
    if record.exists():
        private_path(record, stat.S_ISREG)
        prior = json.loads(record.read_text())
        if prior["hub"] != url or prior["service"] != name or prior["browser"] != origin:
            raise ValueError(f"Review the changed {name} service binding before continuing")
        if current == hub.NONE or prior["reach"] != current["value"]["reach"]:
            raise ValueError(f"The {name} service has moved. Review its birth before continuing.")
        return reach_origin(prior["reach"])
    if current != hub.NONE:
        raise ValueError(f"Inspect the existing {name} service before provisioning")
    created = session.call("main/provision", name=name, seed=origin.encode("utf-8").hex())
    if created["tag"] != "Created":
        raise Unconfirmed(f"The {name} service appeared concurrently")
    observed = session.call("main/service", name=name)
    reach = created["value"]
    if observed == hub.NONE or observed["value"]["reach"] != reach:
        raise Unconfirmed(f"Could not confirm {name} after provisioning")
    address = reach_origin(reach)
    if address == origin:
        raise ValueError("The service needs a separate origin")
    save(record, {"hub": url, "service": name, "browser": origin, "reach": reach})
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
    keys = issuer(state, "compiler")
    os.environ["COMPILER_CREDENTIAL"] = issue(keys, "hirsel-os", "compiler", "installer").encode().hex()
    try:
        with bridge(wire(compiler), "COMPILER_CREDENTIAL", ["main/deposit"]) as session:
            for root in sorted(roots):
                deposit(session, root, analysis.library(store, root))
    finally:
        del os.environ["COMPILER_CREDENTIAL"]


def setup(state, args):
    url = endpoint(args.url)
    admin = issuer(state, "hub")
    codebase = issuer(state, "codebase", create=not (state / "dev-codebase.json").exists())
    store = args.store
    actions = ("list_apps", "describe", "reconcile", "install", "begin_packages", "finish_packages",
               "begin_assets", "finish_assets", "need", "put", "publish", "publication")
    with tempfile.TemporaryDirectory(dir=state) as work:
        root = Path(work)
        services = {}
        if args.dev:
            for name in ("agent", "compiler"):
                issuer(state, name)
            actions += ("provision", "service")
        web = root / "web"
        if (state / "dev-desktop.json").exists():
            if args.bundle:
                raise ValueError("The desktop is already installed. Inspect it before changing the release.")
        elif args.bundle:
            source, digest = args.bundle
            reviewed_desktop(web, Path(source), digest, args.dev)
        else:
            desktop(web, store, args.dev)
        os.environ["HUB_JWT_HEX"] = issue(admin, "hirsel-os", "hub", "admin").encode().hex()
        try:
            with bridge(url, "HUB_JWT_HEX", ["main/" + op for op in actions]) as s:
                services_here = s.call("main/list_apps", after=hub.NONE, limit=1)["services"]
                if args.dev and set(services_here) != {"agent", "compiler"}:
                    raise ValueError("This Hub does not have the Dev services")
                if not args.dev and services_here:
                    raise ValueError("Use setup --dev with the Dev composition")
                ui = install(s, state, url, "dev-desktop", ROOT / "dev/desktop", ".",
                             [("web", web)], store)
                if args.through == "desktop":
                    print(f"Installed the desktop at {ui}")
                    return
                repo = stage(ROOT / "dev/codebase", root / "project",
                             {"place/trust.hirsel": trust(codebase, ui)})
                source = install(s, state, url, "dev-codebase", repo, "place", [], store)
                if args.through == "codebase":
                    print(f"Installed Codebase at {source}")
                    return
                if args.dev:
                    for name in ("agent", "compiler"):
                        services[name] = provision(s, state, url, name, ui)
        finally:
            del os.environ["HUB_JWT_HEX"]
    places = {"project": args.project, "desktop": ui, "codebase": source}
    places.update(services)
    if args.dev:
        install_libraries(state, services["compiler"], store,
                          [ROOT / "dev/agent", ROOT / "dev/desktop", ROOT / "dev/codebase",
                           ROOT / "dev/analysis", ROOT / "os"])
    os.environ["CODEBASE_CREDENTIAL"] = issue(codebase, "hirsel-os", "codebase", "owner").encode().hex()
    try:
        with bridge(wire(source), "CODEBASE_CREDENTIAL", ["codebase/create_target"]) as s:
            main = s.read("codebase/read_head", "main")
            if main["tag"] == "Absent":
                s.call("codebase/create_target", name="main")
            elif main["tag"] != "Found":
                raise Unconfirmed("Could not confirm the current main target")
    finally:
        del os.environ["CODEBASE_CREDENTIAL"]
    sign_in(state, places)
    save(state / "dev.json", places, replace=True)
    print(json.dumps(places, indent=2))
