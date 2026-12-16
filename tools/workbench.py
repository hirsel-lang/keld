"""Assemble the Dev application and connect it to owner-selected Places."""

from __future__ import annotations

import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
from urllib.parse import urlsplit, urlunsplit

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
    output.mkdir()
    subprocess.run(cmd, check=True)
    return output / "sdk"


def public_files(bindings):
    """Emit the reviewed sources and the generated SDK inventories only."""
    public = {}
    for folder in ("web", "bindings"):
        root = ROOT / "dev" / folder
        for path, data in bundle.files_below(root).items():
            if folder == "bindings" and path == "index.html":
                public["index.html"] = data
            elif not path.startswith("test/") and path.endswith((".js", ".css")):
                public[folder + "/" + path] = data
    for component, sdk in bindings.items():
        for name in (component, "client"):
            directory = sdk / bundle.plain(name)
            modules = json.loads((directory / "modules.json").read_text())
            if not isinstance(modules, list) or "modules.json" not in modules or len(set(modules)) != len(modules):
                raise ValueError(f"Invalid SDK module inventory in {directory}")
            for module in modules:
                path = directory / bundle.plain(module)
                if (not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(directory.resolve())
                        or path.suffix not in {".js", ".json"}):
                    raise ValueError(f"Unexpected module in {directory}")
                key = "sdk/" + name + "/" + module
                body = path.read_bytes()
                if public.setdefault(key, body) != body:
                    raise ValueError(f"The SDK generators did not agree on {key}")
    for required in ("index.html", "web/dev.js", "bindings/entry.js", "sdk/codebase/entries.js",
                     "sdk/client/live.js", "sdk/client/memory.js"):
        if required not in public:
            raise ValueError(f"Missing workbench module {required}")
    return public


def assemble(dest, bindings):
    public = public_files(bindings)
    dest.mkdir()
    for path, body in public.items():
        file = dest / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(body)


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
    return browser_origin(reach["base"])


def install(session, state, url, key, workspace, package, directories, store):
    """Create new applications. Never replace an unrelated or moved instance."""
    record = state / (key + ".json")
    if record.exists():
        private_path(record, stat.S_ISREG)
        prior, birth = hub.predecessor(record, url, hub.name(key))
        current = hub.observe(session, url, hub.name(key), prior["template"])
        if current["child"] == hub.NONE or current["child"]["value"]["reach"]["place"] != birth:
            raise ValueError(f"The installed birth of {key} has changed. Inspect it before continuing.")
        return require_origin(current)
    if hub.observe(session, url, hub.name(key))["child"] != hub.NONE:
        raise ValueError(f"{key} already exists without a local receipt. Inspect it before continuing.")
    publication = hub.publish(session, workspace, package, [], directories, store)
    args = hub.parser().parse_args(["--url", url, "install", key, "--template", publication["template"]["hash"]])
    receipt = hub.run(session, args)
    save(record, receipt)
    return require_origin(receipt)


def setup(state, args):
    url = endpoint(args.url)
    admin = issuer(state, "hub")
    codebase = issuer(state, "codebase", create=not (state / "dev-codebase.json").exists())
    store = args.store
    actions = ("describe", "reconcile", "install", "begin_packages", "finish_packages",
               "begin_assets", "finish_assets", "need", "put", "publish", "publication")
    with tempfile.TemporaryDirectory(dir=state) as work:
        root = Path(work)
        bindings = {"codebase": generate("codebase", ROOT / "dev/codebase/place", root, store)}
        if args.agent:
            bindings["agent"] = generate("agent", ROOT / "dev/agent/manager", root, store)
        web = root / "web"
        assemble(web, bindings)
        os.environ["HUB_JWT_HEX"] = issue(admin, "hirsel-os", "hub", "admin").encode().hex()
        try:
            with bridge(url, "HUB_JWT_HEX", ["main/" + op for op in actions]) as s:
                ui = install(s, state, url, "dev-desktop", ROOT / "dev/desktop", ".",
                             [("web", web)], store)
                repo = stage(ROOT / "dev/codebase", root / "project",
                             {"place/trust.hirsel": trust(codebase, ui)})
                source = install(s, state, url, "dev-codebase", repo, "place", [], store)
        finally:
            del os.environ["HUB_JWT_HEX"]
    places = {"project": args.project, "desktop": ui, "codebase": source}
    if args.agent:
        places["agent"] = browser_origin(args.agent)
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
