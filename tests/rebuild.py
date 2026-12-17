"""Exercise an accepted desktop release on the installed Hub and restore the original."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from author import CHANGE, SESSION_AUTHOR
from desktop import verify_release
from installed import as_owner, hub, workbench
from places import access, codebase
from selfhost import read

NAME = "dev-desktop"
KEY = hub.name(NAME)
PUBLISH = ["begin_packages", "need", "put", "finish_packages", "begin_assets", "finish_assets",
           "publish", "publication", "reconcile"]


def accepted(work, state, services):
    source = work / "landed"
    review = json.loads((work / "review.json").read_bytes())
    files = codebase.scan(source, set())
    assert files == codebase.scan(work / "proposal", set())
    revision = codebase.local_digest(files)
    assert revision == review["tip"]["rev"]
    with access(state, services, "reader:dev", []) as client:
        head = read(client, "head", "main")
        assert head == {"rev": revision, "generation": review["head"]["generation"] + 1}
        reviewed = read(client, "change", CHANGE)
        assert reviewed["state"] == {"tag": "Merged", "value": review["proposal"]}
        offer = read(client, "proposal", review["proposal"])
        assert offer["change"] == CHANGE and offer["target"] == reviewed["target"] == "main"
        assert offer["base"] == reviewed["base"] == review["head"]
        assert offer["tip"] == reviewed["tip"] == review["tip"]
        assert SESSION_AUTHOR.fullmatch(review["author"].encode("ascii"))
        assert offer["proposer"] == reviewed["author"] == review["author"].encode("ascii").hex()
        assert offer["lander"] == hub.some(b"owner".hex())
        assert offer["state"] == {"tag": "Accepted", "value": head}
    print("Verified the accepted source", revision, flush=True)
    return source / "dev/desktop", head


def served(origin, directory, digest):
    address = urlsplit(origin)
    assert address.scheme == "http" and address.hostname.endswith(".localhost") and address.port
    assert workbench.desktop_digest(directory) == digest
    verify_release(origin, directory)
    print("Verified release", digest, "at the original birth", origin, flush=True)


def observation(client, url, path, origin):
    prior, _ = hub.predecessor(path, url, KEY)
    assert workbench.reach_origin(workbench.require_reach(prior)) == origin
    current = hub.observe(client, url, KEY, prior["template"])
    assert workbench.reach_origin(workbench.require_reach(current)) == origin
    assert current["child"] == prior["child"] and hub.activation_of(current) == hub.activation_of(prior)
    return prior


def move(client, url, observation_file, template, origin):
    prior, _ = hub.predecessor(observation_file, url, KEY)
    args = hub.parser().parse_args(["--url", url, "upgrade", NAME, "--template", template["hash"],
                                    "--observation", str(observation_file), "--held", "Cancel"])
    active = hub.run(client, args)
    assert active["upgrade"]["outcome"] == "Moved"
    assert hub.activation_of(active) != hub.activation_of(prior) and active["child"] == prior["child"]
    assert active["template"] == template
    assert workbench.reach_origin(workbench.require_reach(active)) == origin
    print("Activated", template["hash"], "at", origin, active["activation"], flush=True)
    return active


def run(args):
    state = Path(os.environ["OS_STATE"])
    url = os.environ["HUB_URL"]
    assert urlsplit(url).hostname == "127.0.0.1" and urlsplit(url).scheme == "ws"
    services = json.loads((state / "dev.json").read_text())
    origin = services["desktop"]
    work = args.work
    release = work / "rebuilt"
    previous = state / (NAME + ".json")
    original = work / "original-desktop.json"
    changed = work / "changed-desktop.json"
    receipt = work / "rebuilt-publication.json"
    target = args.original if args.step == "restore" else release
    assert workbench.desktop_digest(target) == args.sha256
    if args.step == "publish":
        assert not original.exists() and not changed.exists() and not receipt.exists()
        package, head = accepted(work, state, services)
        with as_owner(state, url, PUBLISH) as client:
            prior = observation(client, url, previous, origin)
            workbench.save(original, prior)
            ticket = hub.submit(client, package, ".", [], [("web", release)], args.store)
            print("Publication ticket", ticket, flush=True)
            result = hub.publication(client, ticket)
            assert result["describe"] and result["pins"] and result["template"] != prior["template"]
            workbench.save(receipt, dict(ticket=ticket, head=head, sha256=args.sha256, template=result["template"]))
            observation(client, url, previous, origin)
            print("Publication preserved the old activation", result["template"]["hash"], flush=True)
        return
    published = json.loads(receipt.read_bytes())
    initial, _ = hub.predecessor(original, url, KEY)
    assert json.loads(previous.read_bytes()) == initial
    assert initial["template"] != published["template"]
    if args.step != "restore":
        assert published["sha256"] == args.sha256
        assert accepted(work, state, services)[1] == published["head"]
    with as_owner(state, url, ["reconcile", "upgrade"]) as client:
        if args.step == "activate":
            assert not changed.exists()
            observation(client, url, original, origin)
            active = move(client, url, original, published["template"], origin)
            workbench.save(changed, active)
        prior = observation(client, url, changed, origin)
        assert prior["template"] == published["template"] and prior["child"] == initial["child"]
        assert hub.activation_of(prior) != hub.activation_of(initial)
        if args.step == "restore":
            active = move(client, url, changed, initial["template"], origin)
            assert active["activation"] not in (initial["activation"], prior["activation"])
            try:
                workbench.install(client, state, url, NAME, None, ".", [], None)
            except ValueError as error:
                assert "activation" in str(error), error
            else:
                raise AssertionError("Setup reused the pre-upgrade receipt after restoring its template")
            served(origin, args.original, args.sha256)
            workbench.save(previous, active, replace=True)
            observation(client, url, previous, origin)
            return
        served(origin, release, args.sha256)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("work", type=Path)
    cli.add_argument("step", choices=("publish", "activate", "verify", "restore"))
    cli.add_argument("--store", type=Path)
    cli.add_argument("--sha256", required=True, help="reviewed digest of the target browser files")
    cli.add_argument("--original", type=Path, help="original desktop bundle for restoration")
    args = cli.parse_args()
    if args.step == "publish" and not args.store:
        cli.error("Supply the frozen package store with --store")
    if args.step == "restore" and not args.original:
        cli.error("Supply the original bundle with --original")
    run(args)
