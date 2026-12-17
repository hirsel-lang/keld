"""Local operator commands. Only the public verifier is placed in the application."""

from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import time

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import bundle
import hub
from drive import Refused, Unconfirmed, endpoint


ROOT = Path(__file__).resolve().parents[1]
STATE = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state")) / "hirsel-os"

# Pin the reviewed open-class limits even if a future kit changes its defaults.
PUBLICATION_LIMITS = ("--set", "host.places.image_bytes=67108864",
                      "--set", "host.places.publish.memory_bytes=1073741824")


# The official Hirsel mark: the favicon.svg path of hirsel-site 037c762c (site/home-hill.js MARK),
# area-sampled offline onto 16x9 cells of 1:2 aspect. Regenerate by sampling; never redraw by hand.
MARK = ("  .=*%*=",
        "+%@@*=*%@-",
        "@@# :* *@=",
        "@@# -#%*-  :-",
        "=%@@*-  -+%@@@#=",
        "  :@@@@@@@@@@@@@",
        "   @@#@@@@%*- @%",
        "   ## .@@:    +-",
        "       %%")
# The terminal blinks the dots (SGR 5) itself, so the wait keeps moving after execv with no helper.
WAIT = "Waiting for Hirsel to start the Hub"
RAM = "\n".join(MARK) + f"\n{WAIT}\x1b[5m...\x1b[25m\n"


def greet(stdout, stderr, environ):
    """The mark on stderr for a person at a wide enough terminal. Pipes, --json and MCP see nothing."""
    if not (stdout.isatty() and stderr.isatty()) or (environ.get("TERM") or "dumb") == "dumb" \
            or "NO_COLOR" in environ:
        return
    try:
        columns = os.get_terminal_size(stderr.fileno()).columns
    except (AttributeError, OSError, ValueError):
        return
    if columns >= max(map(len, (*MARK, WAIT + "..."))):
        stderr.write(RAM)
        stderr.flush()


def launch_limits(state, agents):
    if agents:
        from distribution import selection
        if selection(state)["dev"]:
            from analysis import WORKER_LIMITS
            return (*PUBLICATION_LIMITS, *WORKER_LIMITS)
    return PUBLICATION_LIMITS


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def encoded(obj):
    return json.dumps(obj, separators=(",", ":"), sort_keys=True)


def private_path(path, kind):
    props = path.lstat()
    if not kind(props.st_mode) or props.st_uid != os.getuid() or props.st_mode & 0o077:
        raise ValueError(f"{path} must be private and owned by this user")


def issuer(state, label, create=False):
    if create:
        state.mkdir(mode=0o700, parents=True, exist_ok=True)
    private_path(state, stat.S_ISDIR)
    path = state / (label + ".key")
    if create and not path.exists():
        key = Ed25519PrivateKey.generate()
        raw = key.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                                serialization.NoEncryption())
        with open(path, "xb", opener=lambda n, flags: os.open(n, flags, 0o600)) as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
    private_path(path, stat.S_ISREG)
    return Ed25519PrivateKey.from_private_bytes(path.read_bytes())


def jwks(key):
    pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return encoded({"keys": [{"kty": "OKP", "crv": "Ed25519", "kid": "local", "alg": "EdDSA", "x": b64(pub)}]})


def issue(key, issuer, audience, subject, lifetime=900):
    now = int(time.time())
    header = {"alg": "EdDSA", "kid": "local", "typ": "JWT"}
    claims = {"iss": issuer, "aud": audience, "sub": subject, "iat": now, "exp": now + lifetime}
    message = ".".join(b64(encoded(obj).encode()) for obj in (header, claims)).encode("ascii")
    return message.decode("ascii") + "." + b64(key.sign(message))


def mcp_credential(key, audience, subject):
    """Hex for one local MCP bridge. Browser profiles take compact text directly."""
    return issue(key, "hirsel-os", audience, subject).encode("ascii").hex()


def prepare(state, *, agents=False, openrouter=None, dev=None, apps=None):
    """Write the private deployment. Agents choices persist until the owner changes them."""
    if state.resolve().is_relative_to(ROOT):
        raise ValueError("Choose a private state directory outside the source tree")
    root = state / ("agents" if agents else "os")
    existing = (state / "agents").exists() or (state / "os").exists()
    key = issuer(state, "hub", create=not existing)
    if agents:
        from distribution import SELECTION, choose, distribution, provider_enabled, public_keys
        if openrouter is None:
            provider_enabled(state)
        choice = choose(state, openrouter=openrouter, dev=dev, apps=apps)
        files = distribution(openrouter=choice["provider"] == "openrouter", dev=choice["dev"], apps=choice["apps"])
        for service in ("agent", "accounts", "session", *(("compiler",) if choice["dev"] else ())):
            signing = issuer(state, service, create=not (state / (service + ".key")).exists())
            public_keys(files, service, encoded(jwks(signing)))
    else:
        files = bundle.capture(ROOT / "os", ".")
    files["hub/trust.hirsel"] = f'const ADMIN_JWKS: String = {encoded(jwks(key))}\n'.encode()
    if root.is_symlink():
        raise ValueError(f"Invalid deployment directory {root}")
    root.mkdir(exist_ok=True, mode=0o700)
    private_path(root, stat.S_ISDIR)
    if existing:
        extra = bundle.files_below(root, sources=True).keys() - files.keys()
        if extra:
            raise ValueError(f"Unreviewed source files in deployment {sorted(extra)}")
    for name, data in files.items():
        dest = root / name
        dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not dest.resolve().is_relative_to(root) or dest.is_symlink():
            raise ValueError(f"Invalid deployment path {dest}")
        if dest.exists() and dest.read_bytes() == data:
            continue
        tmp = dest.with_name("." + dest.name + ".new")
        with open(tmp, "xb") as stream:
            stream.write(data)
        tmp.replace(dest)
    if agents:
        from workbench import save
        save(state / SELECTION, choice, replace=True)
    return root


def operator():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.set_defaults(agents=False, prepare_class=None)
    cli.add_argument("--state", default=STATE, type=Path, help="directory for keys and the local deployment")
    commands = cli.add_subparsers(dest="action")
    start = commands.add_parser("start", help="run locally with Hirsel dev (default)")
    start.add_argument("--port", type=int)
    start.add_argument("--json", action="store_true")
    start.add_argument("--approve-classes", metavar="DIGEST")
    prepare = commands.add_parser("prepare", help="prepare a pinned Hub tree for hirsel deploy and print its path")
    mcp = commands.add_parser("mcp", help="serve the Hub catalog over stdio with a fresh owner credential")
    mcp.add_argument("--url", default=os.environ.get("HUB_URL"))
    mcp.add_argument("--allow", action="append", default=[], metavar="main/OPERATION")
    hub.parser(commands.add_parser("apps", help="manage applications with a fresh owner credential"))
    if not (ROOT / "distribution").is_dir():
        return cli

    from accounts.operator import openai
    openai.commands(commands.add_parser("openai", help="manage local Sign in with ChatGPT"))
    from distribution import TEMPLATES, app_has_view, discover_apps
    from workbench import client_names
    apps = list(discover_apps())
    app_views = [app for app in apps if app_has_view(app, strict=False)]
    for command in (start, prepare):
        command.add_argument("--agents", action="store_true", help="include the pinned Agents and Accounts services")
    start.add_argument("--prepare-class", choices=("hub/agents", "hub/sessions", "hub/compilers", "hub/accounts"),
                       help="prepare one approved pinned class and exit without starting the Hub")
    prepare.add_argument("--openrouter", action=argparse.BooleanOptionalAction, default=None,
                         help="include the sealed provider grant for Accounts")
    prepare.add_argument("--dev", action=argparse.BooleanOptionalAction, default=None,
                         help="include the compiler for Codebase projects and Hirsel Dev")
    prepare.add_argument("--apps", nargs="*", choices=apps, metavar="APP",
                         help="the complete set of installed apps agents may ask to use (none by default)")
    recipe = commands.add_parser("recipe", help="build one pinned template for class review")
    recipe.add_argument("template", choices=TEMPLATES)
    if (ROOT / "dev/codebase/tools/codebase.py").is_file():
        from dev.codebase.tools import codebase
        project = commands.add_parser("codebase", help="work with source revisions in the installed Dev project")
        codebase.commands(project)
        project.set_defaults(execute=codebase.execute)
    setup = commands.add_parser("setup", help="install Agents, Accounts, selected apps or standalone Dev through the Hub")
    setup.add_argument("--url", default=os.environ.get("HUB_URL"))
    setup.add_argument("--project", default="Hirsel", help="the Dev project name")
    cache = Path(os.environ.get("HIRSEL_CACHE_DIR", Path.home() / ".cache/hirsel"))
    setup.add_argument("--through", choices=["accounts", "agents", "desktop", "codebase", *apps],
                       help="stop after installing the named app and saving its receipt")
    setup.add_argument("--bundle", nargs=2, metavar=("DIRECTORY", "SHA256"),
                       help="use the reviewed Dev workbench from the bundle command")
    for name in ("agents", "accounts"):
        setup.add_argument(f"--{name}-bundle", nargs=2, metavar=("DIRECTORY", "SHA256"),
                           help=f"use the reviewed {name} view")
    setup.add_argument("--app-bundle", nargs=3, action="append", default=[], metavar=("APP", "DIRECTORY", "SHA256"),
                       help="use the reviewed view of a selected app")
    desktop = commands.add_parser("bundle", help="assemble the browser files and generated clients for publication")
    desktop.add_argument("--out", type=Path, required=True, help="a new directory outside the source checkout")
    desktop.add_argument("--dev", action="store_true", help="include the compiler in the Dev workbench")
    desktop.add_argument("--view", choices=["dev", "accounts", "agents", "loops", *app_views], default="dev")
    sdk = commands.add_parser("sdk", help="generate one browser client for a later bundle")
    sdk.add_argument("component", choices=client_names())
    sdk.add_argument("--out", type=Path, required=True, help="directory for generated clients")
    source = desktop.add_mutually_exclusive_group()
    source.add_argument("--sdk", type=Path, help="use fully generated clients from this private directory")
    for command in (setup, source, recipe, sdk):
        command.add_argument("--store", default=cache / "packages", type=Path)
    connect = commands.add_parser("connect", help="issue a short-lived sign-in file for one installed view")
    connect.add_argument("--out", type=Path, help="a new file outside the source tree")
    connect.add_argument("--reader", action="store_true", help="issue a read-only Dev or Accounts profile")
    connect.add_argument("--view", choices=["agents", "accounts", "dev", *app_views], default="agents")
    agent = commands.add_parser("agent-mcp", help="serve one agent conversation's allowed app tools over stdio")
    agent.add_argument("--session", required=True, help="the conversation name")
    agent.add_argument("--birth", required=True, help="the conversation's issued birth")
    return cli


def main():
    os.umask(0o077)
    cli = operator()
    args = cli.parse_args()
    if args.action == "start" and args.prepare_class and not (args.agents and args.approve_classes):
        cli.error("--prepare-class requires --agents and the reviewed --approve-classes digest")
    if args.action == "prepare" and not args.agents and any(
            getattr(args, k, None) is not None for k in ("openrouter", "dev", "apps")):
        cli.error("Provider, Dev and app selections require --agents")
    tool = os.environ.get("HIRSEL", "hirsel")
    state = args.state.absolute()
    try:
        if args.action in ("codebase", "openai"):
            return args.execute(args, state=state)
        if args.action == "agent-mcp":
            import agent_mcp
            args.state = state
            return agent_mcp.run(args)
        if args.action == "recipe":
            from distribution import build_recipe
            prepare(state, agents=True)
            print(encoded(build_recipe(state, tool, args.template, args.store.absolute())))
            return
        if args.action in ("setup", "connect", "bundle", "sdk"):
            import workbench
            if args.action == "sdk":
                print(encoded(workbench.prepare_client(args.component, args.out, args.store)))
                return
            if args.action == "bundle":
                workbench.desktop(args.out, args.store, args.dev, sdk=args.sdk, view=args.view)
                print(encoded({"directory": str(args.out), "sha256": workbench.desktop_digest(args.out)}))
                return
            if args.action == "connect":
                target = args.out or state / f"{args.view}-{time.time_ns()}.json"
                return workbench.connection(state, target, args.reader, view=args.view)
            if not args.url:
                cli.error("Supply --url or export HUB_URL")
            return workbench.setup(state, args)
        if args.action in ("mcp", "apps"):
            key = issuer(state, "hub")
            token = mcp_credential(key, "hub", "admin")
            if args.action == "apps":
                return hub.execute(cli, args, credential=token)
            if not args.url:
                cli.error("Supply --url or export HUB_URL")
            cmd = [tool, "mcp", "--url", endpoint(args.url), "--credential-env", "HUB_JWT_HEX"]
            for entry in args.allow:
                cmd.extend(["--allow", entry])
        else:
            choices = {k: getattr(args, k, None) for k in ("openrouter", "dev", "apps")}
            root = prepare(state, agents=args.agents, **choices)
            if args.action == "prepare":
                print(root)
                return
            if args.agents:
                from distribution import launch_args
                cmd = [tool, "dev", *launch_args(state), "--no-reload"]
            else:
                cmd = [tool, "dev", "."]
            cmd.extend(launch_limits(state, args.agents))
            if args.action == "start":
                if args.port is not None:
                    cmd.extend(["--port", str(args.port)])
                if args.json:
                    cmd.append("--json")
                if args.approve_classes:
                    cmd.extend(["--approve-classes", args.approve_classes])
                if args.prepare_class:
                    cmd.extend(["--prepare-class", args.prepare_class])
            if host := os.environ.get("HIRSEL_PLACE_TEST_HOST"):
                cmd.extend(["--platform-host", str((Path(host) / "platform_main").resolve(strict=True))])
            os.chdir(root)
        executable = shutil.which(tool)
        if not executable:
            raise ValueError("Install Hirsel or set HIRSEL to the path of its executable")
        if args.action == "mcp":
            os.execve(executable, cmd, {**os.environ, "HUB_JWT_HEX": token})
        else:
            if args.action == "start" and not args.json and not args.prepare_class:
                greet(sys.stdout, sys.stderr, os.environ)
            os.execv(executable, cmd)
    except Unconfirmed as exc:
        print(f"{exc}. Inspect the operation before retrying.", file=sys.stderr)
        return 3
    except (ValueError, OSError, EOFError, Refused, subprocess.CalledProcessError) as exc:
        print(exc, file=sys.stderr)
        return 1
