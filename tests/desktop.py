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

from places import ROOT, private_dir, serving, workbench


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
        for path in ["/", "/bindings/entry.js", "/web/dev.css", "/sdk/codebase/entries.js",
                     "/sdk/client/live.js", "/sdk/client/protocol/codec.js",
                     "/.env", "/hirsel.hcfg", "/web/test/unit.test.js", "/sdk/client/fake.js"]:
            expected = release / (path[1:] or "index.html")
            connection = http.client.HTTPConnection(origin.netloc)
            try:
                connection.request("GET", path)
                reply = connection.getresponse()
                body = reply.read()
                if not expected.is_file():
                    assert reply.status == 404, (path, reply.status)
                else:
                    assert reply.status == 200 and body == expected.read_bytes(), (path, reply.status, len(body))
                    assert reply.getheader("Referrer-Policy") == "no-referrer"
                    assert "frame-ancestors 'none'" in reply.getheader("Content-Security-Policy", "")
            finally:
                connection.close()
        title(url, "Hirsel Dev")
        print("Native desktop title, routes, exact bytes and response policies passed", flush=True)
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
