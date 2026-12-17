"""Install two ordinary sites on separate births and exercise an atomic asset upgrade."""
from __future__ import annotations

import argparse
import http.client
import json
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit

from desktop import title
from installed import as_owner, drive, hub, workbench, ROOT

OPS = ["begin_packages", "begin_assets", "finish_packages", "finish_assets", "need", "put",
       "publish", "publication", "install", "describe", "reconcile", "upgrade", "remove", "list_apps"]


def page(release):
    return {
        "index.html": (f'<!doctype html><meta charset="utf-8"><title>{release}</title>'
                       f'<main>{release}</main><script src="/web/site.js"></script>\n').encode(),
        "web/site.js": f'document.querySelector("main").dataset.generation = "{release}";\n'.encode(),
    }


def content(origin, release):
    parsed = urlsplit(origin)
    assert parsed.scheme == "http" and parsed.hostname.endswith(".localhost") and parsed.port
    title(origin, release)
    for name, body in page(release).items():
        conn = http.client.HTTPConnection("127.0.0.1", parsed.port, timeout=10)
        try:
            conn.request("GET", "/" if name == "index.html" else "/" + name,
                         headers={"Host": parsed.netloc})
            reply = conn.getresponse()
            returned = reply.read()
            assert reply.status == 200 and returned == body, (name, reply.status, returned[:120])
        finally:
            conn.close()


def withdrawn(origin):
    parsed = urlsplit(origin)
    conn = http.client.HTTPConnection("127.0.0.1", parsed.port, timeout=10)
    try:
        conn.request("GET", "/", headers={"Host": parsed.netloc})
        reply = conn.getresponse()
        assert reply.status == 404, reply.status
        reply.read()
    finally:
        conn.close()


def install(client, state, url, key, store):
    with tempfile.TemporaryDirectory(dir=state) as name:
        work = Path(name)
        assets = work / "public"
        for path, body in page(key).items():
            file = assets / path
            file.parent.mkdir(exist_ok=True, parents=True)
            file.write_bytes(body)
        desktop = ROOT / "dev/desktop"
        main = (desktop / "main.hirsel").read_bytes()
        assert main.count(b'value: "Hirsel Dev"') == 1
        src = workbench.stage(desktop, work / "site", {
            "main.hirsel": main.replace(b'value: "Hirsel Dev"', f'value: "{key}"'.encode())
        })
        result = workbench.install(client, state, url, key, src, ".", [("web", assets)], store)
    content(result, key)
    print("Verified", key, result, flush=True)
    return result


def release(client, state, url, key):
    record = state / (key + ".json")
    receipt, birth = hub.predecessor(record, url, hub.name(key))
    present = hub.observe(client, url, hub.name(key), receipt["template"])
    assert present["active"] and present["child"] == receipt["child"]
    assert present["activation"] == receipt["activation"]
    address = workbench.reach_origin(workbench.require_reach(present))
    content(address, key)
    return record, present, birth, address


def inventory(client, *observations):
    observed = hub.catalog(client)
    assert observed["services"] == []
    expected = [dict(row["child"]["value"], activation=str(hub.activation_of(row))) for row in observations]
    assert sorted(observed["apps"], key=lambda app: app["key"]) == expected
    return observed


def check(client, state, url, step, store):
    if step == "first":
        install(client, state, url, "copper", store)
        return
    record, first, old, a = release(client, state, url, "copper")
    if step == "second":
        install(client, state, url, "indigo", store)
    _, second, other, b = release(client, state, url, "indigo")
    assert a != b and old != other and first["template"] != second["template"]
    content(a, "copper")
    listed = inventory(client, first, second)
    if step == "second":
        workbench.save(state / "origins.json", {"copper": a, "indigo": b})
        workbench.save(state / "catalog.json", listed)
        print("Two origins serving distinct content after republication", flush=True)
        return
    pair = json.loads((state / "origins.json").read_text())
    assert pair == {"copper": a, "indigo": b}
    assert json.loads((state / "catalog.json").read_text()) == listed
    if step == "restored":
        print("The same two births and asset generations survived restart", flush=True)
        return
    assert step == "upgrade"

    def operate(*argv):
        return hub.run(client, hub.parser().parse_args(["--url", url, *map(str, argv)]))

    change = ["upgrade", "copper", "--observation", record, "--held", "Cancel",
              "--template", second["template"]["hash"]]
    moved = operate(*change)
    assert moved["upgrade"]["outcome"] == "Moved"
    assert moved["activation"] != first["activation"] and workbench.reach_origin(workbench.require_reach(moved)) == a
    replayed = operate(*change)
    assert replayed["upgrade"]["request_id"] == moved["upgrade"]["request_id"]
    assert replayed["upgrade"]["outcome"] == "Current" and replayed["activation"] == moved["activation"]
    inventory(client, moved, second)
    content(a, "indigo")
    content(b, "indigo")
    assert operate("remove", "copper", "--observation", record)["child"] == hub.NONE
    inventory(client, second)
    withdrawn(a)
    born = operate("install", "copper", "--template", first["template"]["hash"])
    replacement = workbench.reach_origin(workbench.require_reach(born))
    assert replacement not in (a, b)
    assert born["child"]["value"]["reach"]["place"] != old
    try:
        operate("remove", "copper", "--observation", record)
    except drive.Refused as error:
        assert error.outcome == {"tag": "Registry", "value": {"tag": "Denied"}}, error
    else:
        raise AssertionError("A removed birth authorized a removal")
    withdrawn(a)
    content(replacement, "copper")
    content(b, "indigo")
    inventory(client, born, second)
    workbench.save(state / "copper-reborn.json", born)
    print("Guarded site upgrade, identical retry, withdrawal and isolated rebirth passed", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("step", choices=["first", "second", "restored", "upgrade"])
    cli.add_argument("--store", required=True, type=Path)
    args = cli.parse_args()
    state, url = Path(os.environ["OS_STATE"]), os.environ["HUB_URL"]
    with as_owner(state, url, OPS) as client:
        check(client, state, url, args.step, args.store)
