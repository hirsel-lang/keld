"""Run each half of the headless proof in a separate boot of the same private Hub."""
import argparse
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit

from installed import ROOT, drive, hub, owner, workbench


NONE = hub.NONE
OPS = ("provision service retire_service list_apps describe reconcile install upgrade remove "
       "publish publication begin_assets begin_packages need put finish_assets finish_packages").split()


@contextmanager
def bridge(addr, key, subject="admin", operations=OPS):
    token = owner.mcp_credential(key, "hub", subject)
    with drive.bridge(f"ws://{addr}/hirsel", "HUB_JWT_HEX", ["main/" + op for op in operations],
                      credential=token) as session:
        tools = session.request("tools/list", {})["tools"]
        assert {t["name"] for t in tools} == {"main." + op for op in operations}

        def call(operation, /, expect="Ok", **args):
            # Inspect the raw Fate. The operator normally turns InDoubt into an exception.
            result = session.request("tools/call", {"name": "main." + operation, "arguments": args})
            fate = result["structuredContent"]
            if expect == "Unauthorized":
                assert result["isError"] and fate["tag"] == "NotSent", fate
                print("wrong subject", fate, flush=True)
                assert fate["reason"] == "the server closed the session with code 1008", fate
                return
            assert not result["isError"] and fate["tag"] == "Returned", fate
            out = fate["value"]
            if expect == "Ok":
                assert out["tag"] == "Ok", out
            else:
                assert out["tag"] == "Error" and out["value"]["tag"] == expect, out
            print(operation, expect, flush=True)
            return out["value"]

        def publish(source, operation=None):
            operation = operation or os.urandom(16).hex()
            ticket = call("publish", operation=operation, tree=source)
            assert ticket == operation
            return hub.publication(session, operation)

        yield call, publish


def tree(path, package):
    files = []
    for item in sorted(path.rglob("*")):
        name = item.relative_to(path)
        if item.is_symlink() or any(p.startswith(".") for p in name.parts):
            raise ValueError(f"Supply a clean exported workspace, found {name}")
        if item.is_file():
            files.append(dict(path=name.as_posix(), content=item.read_bytes().hex()))
    assert {"hirsel.hcfg", "hirsel.lock"} <= {x["path"] for x in files}
    return dict(package=package, grants=[], files=files, assets=NONE)


def status(addr, reach, expected):
    target = urlsplit(reach["base"])
    assert target.port and target.port != int(addr.rsplit(":", 1)[1]), target
    host = reach["place"]["text"] + ".localhost"
    assert reach["base"] == f"http://{host}:{target.port}/hirsel", target
    conn = HTTPConnection("127.0.0.1", target.port, timeout=10)
    try:
        conn.request("GET", target.path + "/status", headers={"Host": target.netloc})
        response = conn.getresponse()
        data = response.read()
        assert response.status == expected, (response.status, data[:256])
        if expected == 200:
            assert json.loads(data)["phase"] == "ready"
        print("child", target.path, expected, flush=True)
    finally:
        conn.close()


def stage(call, library):
    refusal = call("begin_assets", expect="Full", roots=["web"],
                   files=[dict(path="web/index.html", digest="00" * 32, len=16777217)])
    assert refusal["value"] == {"tag": "AssetBytes", "value": 16777216}, refusal
    call("begin_assets", expect="Denied", roots=["site"],
         files=[dict(path="site/index.html", digest="00" * 32, len=1)])
    call("begin_packages", expect="Invalid", roots=[dict(root="00", len=1)])
    if not library:
        return
    root = library.parent.name + library.name
    assert re.fullmatch("[0-9a-f]{64}", root)
    content = library.read_bytes()
    upload = call("begin_packages", roots=[dict(root=root, len=len(content))])
    page = call("need", upload=upload, cursor=0)
    assert page == dict(digests=[root], next=NONE), page
    call("finish_assets", upload=upload, expect="Denied")
    call("finish_packages", upload=upload, expect="Invalid")
    for offset in range(0, len(content), 65536):
        call("put", upload=upload, digest=root, offset=offset, chunk=content[offset:offset+65536].hex())
    call("finish_packages", upload=upload)


def refusals(addr, key, library):
    name = os.urandom(16).hex()
    missing = {"hash": os.urandom(32).hex()}
    absent = {"text": "c" + "a" * 40}
    with bridge(addr, key) as (call, _):
        page = call("list_apps", after=NONE, limit=1)
        assert page["children"] == [] and page["services"] == []
        call("service", name="agent", expect="Denied")
        call("provision", name="sessions", seed="", expect="Denied")
        call("retire_service", name="apps", expected=absent, expect="Denied")
        request = dict(key=name, template=missing, seed="00", revision=page["revision"])
        with bridge(addr, key, "reader", ["install"]) as (wrong, _):
            wrong("install", expect="Unauthorized", **request)
        assert call("describe", key=name) == {"revision": page["revision"], "child": NONE, "activation": NONE}
        answer = call("install", expect="Registry", **request)
        assert answer["value"] == {"tag": "Unpublished"}, answer
        call("install", expect="Stale", **request)
        seen = call("reconcile", key=name, template=missing)
        assert not seen["active"] and seen["child"] == NONE and seen["revision"] != page["revision"]
        change = dict(key=name, template=missing, expected=absent, activation=1,
                      request_id=os.urandom(16).hex(), fates=dict(all=NONE, entries=[]))
        call("upgrade", expect="Invalid", **change)
        assert call("describe", key=name)["revision"] == seen["revision"]
        change["fates"]["all"] = {"tag": "Some", "value": {"tag": "Cancel"}}
        call("upgrade", expect="Invalid", **dict(change, request_id="00"))
        assert call("upgrade", expect="Move", **change)["value"]["tag"] == "Gone"
        call("remove", key=name, expected=absent)
        call("publication", expect="InDoubt", ticket=os.urandom(16).hex())
        stage(call, library)
        assert call("list_apps", after=NONE, limit=1)["children"] == []


def install(addr, key, first, library):
    name = os.urandom(16).hex()
    with bridge(addr, key) as (call, publish):
        page = call("list_apps", after=NONE, limit=1)
        assert page["children"] == [] and page["services"] == []
        with bridge(addr, key, "reader", ["publish"]) as (wrong, _):
            wrong("publish", expect="Unauthorized", operation=os.urandom(16).hex(), tree=first)
        assert call("list_apps", after=NONE, limit=1) == page
        stage(call, library)
        operation = os.urandom(16).hex()
        ticket = call("publish", operation=operation, tree=first)
        assert ticket == operation
        old = publish(first, operation)
        assert old["describe"] and old["pins"]
        original = old["template"]
        request = dict(key=name, template=original, seed="00", revision=page["revision"])
        with bridge(addr, key, "reader", ["install"]) as (wrong, _):
            wrong("install", expect="Unauthorized", **request)
        assert call("describe", key=name) == {"revision": page["revision"], "child": NONE, "activation": NONE}
        created = call("install", **request)
        assert created["tag"] == "Created", created
        reach = created["value"]
        birth = reach["place"]
        status(addr, reach, 200)
        call("install", expect="Stale", **request)
        seen = call("reconcile", key=name, template=original)
        assert seen["active"] and seen["child"]["value"] == dict(key=name, reach=reach)
        assert call("list_apps", after={"tag": "Some", "value": birth}, limit=1)["children"] == []
        return dict(request=request, reach=reach, activation=seen["activation"], publication=operation)


def upgrade(addr, key, saved, second, *, verify=None):
    request = saved["request"]
    original = request["template"]
    name = request["key"]
    reach = saved["reach"]
    birth = reach["place"]
    with bridge(addr, key) as (call, publish):
        seen = call("reconcile", key=name, template=original)
        assert seen["active"] and seen["activation"] == saved["activation"]
        assert seen["child"]["value"] == dict(key=name, reach=reach)
        status(addr, reach, 200)
        if verify:
            verify(reach, False)
        receipt = call("publication", ticket=saved["publication"])
        assert receipt["value"]["template"] == original
        call("publish", expect="Conflict", operation=saved["publication"], tree=second)
        new = publish(second)["template"]
        receipt = call("publication", ticket=saved["publication"])
        assert receipt["value"]["template"] == original
        assert new != original
        assert seen["activation"]["tag"] == "Some"
        change = dict(key=name, expected=birth, activation=seen["activation"]["value"],
                      request_id=os.urandom(16).hex(), template=new, fates=dict(all=NONE, entries=[]))
        call("upgrade", expect="Invalid", **change)
        change["fates"]["all"] = {"tag": "Some", "value": {"tag": "Cancel"}}
        assert call("upgrade", **change)["tag"] == "Moved"
        assert call("upgrade", **change)["tag"] == "Current"
        moved = call("reconcile", key=name, template=new)
        assert moved["active"] and moved["child"]["value"]["reach"] == reach
        assert moved["activation"] != seen["activation"]
        assert not call("reconcile", key=name, template=original)["active"]
        status(addr, reach, 200)
        if verify:
            verify(reach, True)
        altered = dict(change, fates=dict(all={"tag": "Some", "value": {"tag": "Release"}}, entries=[]))
        assert call("upgrade", expect="Move", **altered)["value"]["tag"] == "Conflict"
        back = dict(change, activation=moved["activation"]["value"], request_id=os.urandom(16).hex(),
                    template=original)
        assert call("upgrade", **back)["tag"] == "Moved"
        # An old activation with a new request must fail even though A is current again.
        stale = dict(change, request_id=os.urandom(16).hex())
        assert call("upgrade", expect="Move", **stale)["value"]["tag"] == "Conflict"
        assert call("upgrade", **change)["tag"] == "Current"
        same = call("reconcile", key=name, template=original)
        assert same["active"] and same["activation"] not in (seen["activation"], moved["activation"])
        if verify:
            verify(reach, False)
        call("remove", key=name, expected=birth)
        call("remove", key=name, expected=birth)
        status(addr, reach, 404)
        gone = call("describe", key=name)
        assert gone["child"] == NONE
        again = call("install", **dict(request, revision=gone["revision"]))
        assert again["tag"] == "Created" and again["value"]["place"] != birth
        current = call("describe", key=name)
        assert current["child"]["value"]["reach"] == again["value"]
        assert call("remove", expect="Registry", key=name, expected=birth)["value"]["tag"] == "Denied"
        live = call("list_apps", after=NONE, limit=1)
        assert live["children"] == [dict(key=name, reach=again["value"])]
        if verify:
            verify(again["value"], False)
        call("remove", key=name, expected=again["value"]["place"])
        assert call("list_apps", after=NONE, limit=1)["children"] == []


def example(step):
    """Render the two releases without creating another workspace in the source tree."""
    root = ROOT / "tests/site"
    source = (root / "main.hirsel").read_bytes()
    if step == "upgrade":
        assert source.count(b"version") == 2 and source.count(b'"site"') == 1
        source = source.replace(b"version", b"release").replace(b'"site"', b'"second"')
    with tempfile.TemporaryDirectory() as work:
        directory = Path(work)
        for name in ("hirsel.hcfg", "hirsel.lock"):
            (directory / name).write_bytes((root / (name + ".in")).read_bytes())
        (directory / "main.hirsel").write_bytes(source)
        return tree(directory, ".")


def verify_version(reach, second):
    origin = workbench.reach_origin(reach)
    entry, expected = ("main/release", "second") if second else ("main/version", "site")
    command = [os.environ["HIRSEL"], "call", "--url", workbench.wire(origin), "--", entry]
    cut = json.loads(subprocess.check_output(command))
    assert cut["tag"] == "Cut" and cut["complete"] is True and cut["value"] == expected, cut
    print(entry, "answered", expected, "at", origin, flush=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("step", choices=["install", "upgrade", "refusals"])
    cli.add_argument("--tree", type=Path)
    cli.add_argument("--package", default=".")
    cli.add_argument("--library", type=Path, help="unheld two-level store entry for the upload test")
    opts = cli.parse_args()
    if opts.library and opts.step == "upgrade":
        cli.error("--library is for refusals or install")
    state = Path(os.environ["OS_STATE"])
    address = urlsplit(os.environ["HUB_URL"])
    assert address.hostname == "127.0.0.1" and address.scheme == "ws"
    args = [address.netloc, owner.issuer(state, "hub")]
    record = state / "headless.json"
    if opts.step == "refusals":
        refusals(*args, opts.library)
    else:
        if opts.tree is None and opts.package != ".":
            cli.error("--package needs --tree")
        source = tree(opts.tree, opts.package) if opts.tree else example(opts.step)
        if opts.step == "install":
            assert not record.exists()
            saved = install(*args, source, opts.library)
            workbench.save(record, saved)
            if not opts.tree:
                verify_version(saved["reach"], False)
        else:
            upgrade(*args, json.loads(record.read_text()), source,
                          verify=None if opts.tree else verify_version)
    print("Headless", opts.step, "passed", flush=True)


if __name__ == "__main__":
    main()
