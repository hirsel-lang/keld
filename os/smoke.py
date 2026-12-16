#!/usr/bin/env python3
"""Exercise the hosted Hub with two complete source trees in an isolated loopback App."""
import argparse
import base64
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import time
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


ROOT = Path(__file__).resolve().parent
NONE = {"tag": "None"}
OPS = "provision service retire_service list_apps describe reconcile install upgrade remove publish publication begin_assets begin_packages need put finish_assets finish_packages".split()


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def token(key, subject):
    now = int(time.time())
    header = dict(alg="EdDSA", kid="local", typ="JWT")
    claims = dict(iss="hirsel-os", aud="hub", sub=subject, iat=now, exp=now + 600)
    data = ".".join(b64(json.dumps(x).encode()) for x in (header, claims)).encode()
    return (data + b"." + b64(key.sign(data)).encode()).hex()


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


@contextmanager
def bridge(cli, addr, jwt, operations):
    args = [cli, "mcp", "--url", f"ws://{addr}/hirsel", "--credential-env", "HUB_JWT_HEX"]
    for name in operations:
        args.extend(["--allow", f"main/{name}"])
    with subprocess.Popen(args, env=dict(os.environ, HUB_JWT_HEX=jwt),
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        def rpc(method, **params):
            payload = dict(jsonrpc="2.0", id=1, method=method, params=params)
            print(json.dumps(payload), file=proc.stdin, flush=True)
            line = proc.stdout.readline()
            if not line:
                raise RuntimeError(f"MCP exited with {proc.wait()}")
            reply = json.loads(line)
            assert reply["id"] == 1 and "result" in reply, reply.get("error")
            return reply["result"]

        def call(operation, expect="Ok", **args):
            result = rpc("tools/call", name=f"main.{operation}", arguments=args)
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

        try:
            rpc("initialize", protocolVersion="2025-11-25", capabilities={},
                clientInfo=dict(name="hub-smoke", version="1"))
            assert {t["name"] for t in rpc("tools/list")["tools"]} == {f"main.{n}" for n in operations}
            yield call
        finally:
            proc.stdin.close()
            assert proc.wait() == 0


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


def publish(call, source):
    ticket = call("publish", **source)
    while True:
        reply = call("publication", ticket=ticket)
        if reply["tag"] == "Some":
            return reply["value"]
        assert reply == NONE
        time.sleep(1)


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


def refusals(cli, addr, key, library):
    name = os.urandom(16).hex()
    missing = {"hash": os.urandom(32).hex()}
    absent = {"text": "c" + "a" * 40}
    with bridge(cli, addr, token(key, "admin"), OPS) as call:
        page = call("list_apps", after=NONE, limit=1)
        assert page["children"] == [] and page["services"] == []
        call("service", name="agent", expect="Denied")
        call("provision", name="sessions", seed="", expect="Denied")
        call("retire_service", name="apps", expected=absent, expect="Denied")
        request = dict(key=name, template=missing, seed="00", revision=page["revision"])
        with bridge(cli, addr, token(key, "reader"), ["install"]) as wrong:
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
        call("publication", expect="InDoubt", ticket=os.urandom(32).hex())
        stage(call, library)
        assert call("list_apps", after=NONE, limit=1)["children"] == []


def install(cli, addr, key, first, library):
    name = os.urandom(16).hex()
    with bridge(cli, addr, token(key, "admin"), OPS) as call:
        page = call("list_apps", after=NONE, limit=1)
        assert page["children"] == [] and page["services"] == []
        with bridge(cli, addr, token(key, "reader"), ["publish"]) as wrong:
            wrong("publish", expect="Unauthorized", **first)
        assert call("list_apps", after=NONE, limit=1) == page
        stage(call, library)
        old = publish(call, first)
        assert old["describe"] and old["pins"]
        original = old["template"]
        request = dict(key=name, template=original, seed="00", revision=page["revision"])
        with bridge(cli, addr, token(key, "reader"), ["install"]) as wrong:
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
        return dict(request=request, reach=reach, activation=seen["activation"])


def upgrade(cli, addr, key, saved, second, *, verify=None):
    request = saved["request"]
    original = request["template"]
    name = request["key"]
    reach = saved["reach"]
    birth = reach["place"]
    with bridge(cli, addr, token(key, "admin"), OPS) as call:
        seen = call("reconcile", key=name, template=original)
        assert seen["active"] and seen["activation"] == saved["activation"]
        assert seen["child"]["value"] == dict(key=name, reach=reach)
        status(addr, reach, 200)
        if verify:
            verify(reach, False)
        new = publish(call, second)["template"]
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


def exercise(cli, addr, key, first, second, library):
    saved = install(cli, addr, key, first, library)
    upgrade(cli, addr, key, saved, second)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hirsel", type=Path)
    parser.add_argument("work", type=Path, help="private scratch directory")
    parser.add_argument("--approve-classes")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--trees", type=Path, nargs=2)
    mode.add_argument("--refusals", action="store_true", help="only refusal and staging checks")
    parser.add_argument("--package", default=".")
    parser.add_argument("--library", type=Path, help="unheld canonical package store entry")
    opts = parser.parse_args()
    cli = opts.hirsel.resolve(strict=True)
    work = opts.work.resolve()
    work.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = work / "os"
    for folder in ("hub", "ceiling"):
        shutil.copytree(ROOT / folder, root / folder, dirs_exist_ok=True)
    for name in ("app.hirsel", "hirsel.hcfg", "hirsel.lock"):
        shutil.copyfile(ROOT / name, root / name)
    key = Ed25519PrivateKey.generate()
    x = b64(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))
    jwks = dict(keys=[dict(kty="OKP", crv="Ed25519", kid="local", alg="EdDSA", x=x)])
    (root / "hub/trust.hirsel").write_text(f'const ADMIN_JWKS: String = {json.dumps(json.dumps(jwks))}\n')
    host = Path(os.environ["HIRSEL_PLACE_TEST_HOST"]) / "platform_main"
    args = [cli, "dev", ".", "--json", "--platform-host", host.resolve(strict=True)]
    if opts.approve_classes:
        assert (opts.trees or opts.refusals) and re.fullmatch("[0-9a-f]{64}", opts.approve_classes)
        if opts.trees:
            first, second = [tree(p.resolve(strict=True), opts.package) for p in opts.trees]
        args.extend(["--approve-classes", opts.approve_classes])
    with subprocess.Popen(args, cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          text=True) as dev:
        def events():
            for line in dev.stdout:
                print(line.rstrip(), flush=True)
                msg = json.loads(line)
                if opts.approve_classes:
                    assert msg["kind"] != "refusal" and msg.get("payload", {}).get("state") != "Failed"
                yield msg.get("payload") or {}
        try:
            rows = events()
            if not opts.approve_classes:
                review = next(row for row in rows if row.get("event") == "class-approval")
                assert review["pending"] == [dict(member="hub", **{"class": "apps"}, field="class")]
                assert not any(row.get("event") == "child" for row in rows)
                assert dev.wait() == 2 and not list(root.rglob("class-approval"))
                return
            addr = next(row["address"] for row in rows if row.get("service") == "public")
            assert re.fullmatch(r"127\.0\.0\.1:[0-9]+", addr), addr
            if opts.refusals:
                refusals(cli, addr, key, opts.library)
            else:
                exercise(cli, addr, key, first, second, opts.library)
        finally:
            if dev.poll() is None:
                comm = subprocess.check_output(["ps", "-o", "comm=", "-p", str(dev.pid)], text=True)
                if comm.strip() == "hirsel":
                    dev.send_signal(signal.SIGINT)
            for line in dev.stdout:
                print(line.rstrip(), flush=True)
            rc = dev.wait()
            print("dev exit", rc, flush=True)
        assert rc == 0
    print("Hub refusal checks passed" if opts.refusals else "Hub lifecycle smoke passed")


if __name__ == "__main__":
    main()
