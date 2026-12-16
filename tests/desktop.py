"""Verify the assembled browser release with the actual native HTTP fallback."""
import argparse
from contextlib import contextmanager
import http.client
import json
from pathlib import Path
import os
import shutil
import subprocess
import sys
from urllib.parse import urlsplit

from places import ROOT, bundle, private_dir, serving, workbench


def verify_release(url, directory):
    address = urlsplit(url)
    assert address.scheme == "http" and address.port
    assert address.hostname == "127.0.0.1" or address.hostname.endswith(".localhost")
    title(url, "Hirsel Dev")
    files = bundle.files_below(directory)
    expected = {"index.html", "web/views/nav.js", "bindings/entry.js", "web/dev.css",
                "sdk/codebase/entries.js", "sdk/client/live.js", "sdk/client/protocol/codec.js"}
    assert expected <= files.keys(), expected - files.keys()
    routes = {"/" + name: body for name, body in files.items()}
    routes["/"] = files["index.html"]
    for path in ("/.env", "/hirsel.hcfg", "/web/test/unit.test.js", "/sdk/client/fake.js"):
        assert path not in routes
        routes[path] = None
    for path, data in routes.items():
        connection = http.client.HTTPConnection("127.0.0.1", address.port, timeout=10)
        try:
            connection.request("GET", path, headers={"Host": address.netloc})
            reply = connection.getresponse()
            body = reply.read()
            if data is None:
                assert reply.status == 404, (path, reply.status)
            else:
                assert reply.status == 200 and body == data, (path, reply.status, len(body))
                assert reply.getheader("Referrer-Policy") == "no-referrer"
                assert "frame-ancestors 'none'" in reply.getheader("Content-Security-Policy", "")
        finally:
            connection.close()
    print("Verified native title, both entry routes,", len(files), "files, response policies and four exclusions", flush=True)


def title(origin, expected):
    program = os.environ.get("HIRSEL", "hirsel")
    reply = subprocess.check_output([program, "call", "--url", workbench.wire(origin), "--", "main/title"])
    cut = json.loads(reply)
    assert cut["tag"] == "Cut" and cut["complete"] is True and cut["value"] == expected, cut


@contextmanager
def desktop(state, release, port):
    source = state / "desktop"
    if not source.exists():
        shutil.copytree(ROOT / "dev/desktop", source, ignore=shutil.ignore_patterns(".*"))
        shutil.copytree(release, source / "web")
    with serving(source, state / f"desktop-{os.getpid()}.log", "--port", str(port)) as url:
        origin = urlsplit(url)
        assert origin.hostname == "127.0.0.1" and (not port or origin.port == port)
        verify_release(url, release)
        yield url


if __name__ == "__main__":
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("work")
    options.add_argument("release", type=Path)
    options.add_argument("--port", type=int, default=0)
    options.add_argument("--hold", action="store_true", help="serve until the browser coordinator finishes")
    options.add_argument("--resume", action="store_true")
    args = options.parse_args()
    state = Path(args.work).absolute() if args.resume else private_dir(args.work)
    with desktop(state, args.release.resolve(strict=True), args.port) as base:
        if args.hold:
            print("Desktop ready", base, flush=True)
            if sys.stdin.readline().rstrip() != "verified":
                raise RuntimeError("The desktop test did not complete")
