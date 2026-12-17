#!/usr/bin/env python3
"""Operate one Hub over the standard Hirsel MCP bridge."""

from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys
import time

import bundle
from drive import Refused, Unconfirmed, bridge, endpoint


CHUNK = 65536
NONE = {"tag": "None"}


def some(value):
    return {"tag": "Some", "value": value}


def transfer(session, kind, manifest, blobs):
    upload = session.call("main/begin_" + kind, **manifest)
    cursor = 0
    sent = set()
    while True:
        page = session.call("main/need", upload=upload, cursor=cursor)
        for digest in page["digests"]:
            if digest not in blobs or digest in sent:
                raise ValueError("Unexpected upload digest")
            sent.add(digest)
            data = blobs[digest]
            for offset in range(0, len(data), CHUNK):
                session.call("main/put", upload=upload, digest=digest, offset=offset,
                             chunk=data[offset:offset + CHUNK].hex())
        if page["next"] == NONE:
            break
        if not page["digests"] or page["next"] != some(len(sent)):
            raise ValueError("Unexpected upload cursor")
        cursor = len(sent)
    return session.call("main/finish_" + kind, upload=upload)


def submit(session, workspace, package, grants, directories, store):
    files = bundle.capture(workspace, package)
    assets, blobs = bundle.assets(directories)
    frames = bundle.locked_packages(files, store)
    if frames:
        roots = [{"root": digest, "len": len(data)} for digest, data in frames.items()]
        transfer(session, "packages", {"roots": roots}, frames)
    generation = some(transfer(session, "assets", assets, blobs)) if directories else NONE
    tree = dict(package=package, grants=grants, assets=generation,
                files=[{"path": name, "content": data.hex()} for name, data in files.items()])
    operation = os.urandom(16).hex()
    print("Publication ticket", operation, file=sys.stderr, flush=True)
    if session.call("main/publish", operation=operation, tree=tree) != operation:
        raise Unconfirmed("The Hub returned a different publication ticket")
    return operation


def publication(session, ticket):
    delay = 0.1
    while True:
        reply = session.call("main/publication", ticket=ticket)
        if reply["tag"] == "Some":
            return reply["value"]
        if reply != NONE:
            raise Unconfirmed("Unrecognized publication state")
        time.sleep(delay)
        delay = min(2, 1.5 * delay)


def publish(session, workspace, package, grants, directories, store):
    ticket = submit(session, workspace, package, grants, directories, store)
    return publication(session, ticket)


def template(value):
    if not re.fullmatch("[0-9a-f]{64}", value):
        raise argparse.ArgumentTypeError("Expected the template's 32-byte lowercase hex digest")
    return {"hash": value}


def name(value):
    if not value:
        raise argparse.ArgumentTypeError("Supply a nonempty instance key")
    return value.encode("utf-8").hex()


def asset(value):
    root, sep, directory = value.partition("=")
    if not sep or not root or not directory:
        raise argparse.ArgumentTypeError("Use RELEASE_ROOT=LOCAL_DIRECTORY")
    return root, Path(directory)


def operations(args):
    match args.command:
        case "publish":
            ops = ["publish", "publication", "begin_packages", "finish_packages", "need", "put"]
            if args.assets:
                ops.extend(["begin_assets", "finish_assets"])
        case "publication":
            ops = ["publication"]
        case "list":
            ops = ["list_apps"]
        case "catalog":
            ops = ["list_apps", "describe", "service"]
        case "inspect":
            ops = ["reconcile" if args.template else "describe"]
        case "install":
            ops = ["describe", "install", "reconcile"]
        case "upgrade":
            ops = ["upgrade", "reconcile"]
        case "remove":
            ops = ["remove", "describe"]
    return ["main/" + op for op in ops]


def observe(session, url, key, template=None):
    if template:
        result = session.call("main/reconcile", key=key, template=template)
    else:
        result = session.call("main/describe", key=key)
    return {"url": url, "key": key, "template": template, **result}


def predecessor(path, url, key):
    receipt = json.loads(path.read_text(encoding="utf-8"))
    if receipt["url"] != url or receipt["key"] != key:
        raise ValueError("Observation belongs to another instance")
    if receipt["child"]["tag"] != "Some" or receipt["child"]["value"]["key"] != key:
        raise ValueError("Expected an observation of an installed instance")
    return receipt, receipt["child"]["value"]["reach"]["place"]


def activation_of(observed):
    if observed.get("active") is not True or not observed.get("template"):
        raise ValueError("Inspect with --template set to the current active template")
    return activation_number(observed)


def activation_number(observed):
    seen = observed.get("activation")
    if not isinstance(seen, dict) or seen.get("tag") != "Some":
        raise ValueError("Inspect the current activation before continuing")
    activation = seen.get("value")
    if type(activation) is not int or not 0 <= activation < (1 << 64):
        raise ValueError("Invalid activation")
    return activation


def upgrade_intent(observed, expected, target, held):
    activation = activation_of(observed)
    operation = {
        "key": observed["key"], "expected": expected, "activation": activation, "template": target,
        "fates": {"all": some({"tag": held}), "entries": []},
    }
    # Repeating this command with the original file generates exactly the original intent.
    raw = json.dumps([observed["url"], operation], sort_keys=True, separators=(",", ":")).encode()
    return dict(operation, request_id=sha256(b"hirsel-os/upgrade/1\n" + raw).hexdigest()[:32])


def catalog(session):
    """Read the Hub without exporting an install revision or its caller's authority."""
    page = session.call("main/list_apps", after=NONE, limit=64)
    apps, services = [], []
    seen = set()
    while True:
        for child in page["children"]:
            key = child["key"]
            current = session.call("main/describe", key=key)
            if (key in seen or current["revision"] != page["revision"] or current["child"] != some(child)
                    or current["activation"]["tag"] != "Some"):
                raise ValueError("The Hub inventory changed during inspection. Refresh the catalog.")
            seen.add(key)
            apps.append(dict(key=key, reach=child["reach"], activation=str(activation_number(current))))
        if len(page["children"]) < 64:
            break
        after = some(page["children"][-1]["reach"]["place"])
        following = session.call("main/list_apps", after=after, limit=64)
        if following["revision"] != page["revision"] or following["services"] != page["services"]:
            raise ValueError("The Hub inventory changed between pages. Refresh the catalog.")
        page = following
    for name in page["services"]:
        service = session.call("main/service", name=name)
        if service != NONE and service["tag"] != "Some":
            raise ValueError("Invalid service observation")
        reach = None if service == NONE else service["value"]["reach"]
        services.append(dict(name=name, reach=reach))
    return dict(apps=apps, services=services)


def run(session, args):
    if args.command == "catalog":
        return catalog(session)
    if args.command == "list":
        after = some({"text": args.after}) if args.after is not None else NONE
        return session.call("main/list_apps", after=after, limit=args.limit)
    if args.command == "publication":
        return publication(session, args.ticket)
    if args.command == "publish":
        return publish(session, args.workspace, args.package, args.grant, args.assets, args.store)
    url, key = args.url, args.name
    if args.command == "inspect":
        return observe(session, url, key, args.template)
    if args.command == "install":
        seed = args.seed.read_bytes().hex() if args.seed else ""
        current = observe(session, url, key)
        if current["child"] != NONE:
            raise ValueError("Instance already exists. Inspect it before upgrading.")
        reply = session.call("main/install", key=key, revision=current["revision"],
                             template=args.template, seed=seed)
        expected = reply["value"]["place"]
    else:
        observed, expected = predecessor(args.observation, url, key)
        if args.command == "remove":
            session.call("main/remove", key=key, expected=expected)
            after = observe(session, url, key)
            if after["child"] != NONE:
                raise Unconfirmed("The name is still occupied after removal")
            return after
        intent = upgrade_intent(observed, expected, args.template, args.held)
        outcome = session.call("main/upgrade", **intent)
        if outcome["tag"] not in ("Moved", "Current"):
            raise Unconfirmed("Unknown activation result")
    active = observe(session, url, key, args.template)
    if not active["active"] or active["child"] == NONE or active["child"]["value"]["reach"]["place"] != expected:
        raise Unconfirmed("The inspected birth and active template do not confirm this operation")
    if args.command == "upgrade":
        active["upgrade"] = {"request_id": intent["request_id"], "outcome": outcome["tag"]}
    return active


def parser(cli=None):
    if cli is None:
        cli = argparse.ArgumentParser(description=__doc__)
        cli.add_argument("--credential-env", default="HUB_JWT_HEX", help="variable holding the hex credential")
    else:
        cli.set_defaults(credential_env="HUB_JWT_HEX")
    cli.add_argument("--url", default=os.environ.get("HUB_URL"), help="Hub Place Wire URL (HUB_URL)")
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("catalog", help="read all apps, activations and pinned services for Home")
    ls = commands.add_parser("list", help="list one page of instances")
    ls.add_argument("--limit", type=int, default=64)
    ls.add_argument("--after", help="last place.text on the previous page")
    commands.add_parser("publication", help="wait for a submitted build").add_argument("ticket")
    pub = commands.add_parser("publish", help="submit the workspace for host admission")
    pub.add_argument("workspace", type=Path)
    pub.add_argument("--package", default=".", help="Place package directory relative to workspace")
    pub.add_argument("--assets", action="append", type=asset, default=[], metavar="ROOT=DIR")
    pub.add_argument("--grant", action="append", default=[], help="grant request for this program")
    cache = Path(os.environ.get("HIRSEL_CACHE_DIR", Path.home() / ".cache/hirsel"))
    pub.add_argument("--store", type=Path, default=cache / "packages", help="frozen Hirsel library store")
    for verb in ("inspect", "install", "upgrade", "remove"):
        op = commands.add_parser(verb)
        op.add_argument("name", type=name, help="instance key as UTF-8")
        if verb != "remove":
            op.add_argument("--template", type=template, required=verb != "inspect", metavar="HASH")
        if verb in ("upgrade", "remove"):
            op.add_argument("--observation", required=True, type=Path,
                            help="saved JSON from inspect, install or upgrade")
        if verb == "install":
            op.add_argument("--seed", type=Path, help="file of raw seed bytes")
        if verb == "upgrade":
            op.add_argument("--held", required=True, choices=["Cancel", "Release"],
                            help="what happens to pending work on activation")
    return cli


def execute(cli, args, *, credential=None):
    if not args.url:
        cli.error("Supply --url or export HUB_URL")
    try:
        args.url = endpoint(args.url)
        with bridge(args.url, args.credential_env, operations(args), credential=credential) as session:
            result = run(session, args)
        print(json.dumps(result, indent=2))
    except Unconfirmed as error:
        if args.command in ("publish", "publication"):
            print(f"{error}. If a ticket was issued, check it with apps publication TICKET. "
                  "Do not submit a new build to recover a missing reply.", file=sys.stderr)
        else:
            print(f"{error}. Inspect the instance before sending another write.", file=sys.stderr)
        return 3
    except (Refused, KeyError, TypeError, ValueError, EOFError, OSError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    cli = parser()
    sys.exit(execute(cli, cli.parse_args()))
