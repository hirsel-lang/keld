"""Exercise the installed compiler over the authenticated Place Wire MCP bridge."""
from contextlib import contextmanager
from base64 import b64decode
import json
import os
from pathlib import Path

from installed import ROOT, drive, owner, workbench
import analysis
import bundle


@contextmanager
def connection(state, url, subject):
    key = owner.issuer(state, "compiler")
    token = owner.issue(key, "hirsel-os", "compiler", subject)
    name = "TEST_ANALYSIS_CREDENTIAL"
    assert name not in os.environ
    os.environ[name] = token.encode().hex()
    try:
        with drive.bridge(workbench.wire(url), name, ["main/analyze", "main/deposit"]) as client:
            yield client
    finally:
        del os.environ[name]


def refused(client, operation, reason, **payload):
    try:
        client.call("main/" + operation, **payload)
    except drive.Refused as error:
        assert error.outcome["tag"] == "Unavailable", error.outcome
        assert reason in error.outcome["value"], error.outcome
        return
    raise AssertionError(f"Expected refusal from {operation}")


def request(workspace, questions):
    files = bundle.capture(workspace, ".")
    store = Path(os.environ["HIRSEL_CACHE_DIR"]) / "packages"
    body = analysis.request(files, store, questions)
    for member in body["members"]:
        for item in member["files"]:
            item["content"] = b64decode(item["content"], validate=True).hex()
    body["roots"] = [p["root"] for p in body.pop("pins")]
    body["max_rows"] = int(body["max_rows"])
    return body


def complete(body, answers):
    assert len(answers) == len(body["queries"])
    assert len({(a["revision"], a["compiler_id"], a["target"]) for a in answers}) == 1
    expect = {m["directory"] for m in body["members"]} | {"@" + root for root in body["roots"]}
    for a in answers:
        assert a["revision"] and a["compiler_id"] and a["target"] and a["include_tests"]
        assert {m["directory"] for m in a["members"]} == expect
        assert len(a["members"]) == len(expect)
        for row in a["members"]:
            assert row["coverage"] == {"tag": "Complete"} and row["dropped"] == 0
            assert not row["diagnostics"], row["diagnostics"][:1]


def exercise(state, url):
    path = "hub/lifecycle.hirsel"
    source = (ROOT / "os" / path).read_bytes()
    start = source.index(b"fn inventory(") + len(b"fn ")
    use = source.rindex(b"inventory(m,")
    symbol = "inventory"
    queries = [
        {"tag": "Diagnostics"},
        {"tag": "Definition", "values": ["ws/" + path, use]},
        {"tag": "References", "value": symbol},
        {"tag": "Dependents", "values": [symbol, True]},
        {"tag": "Authority", "value": symbol},
    ]
    body = request(ROOT / "os", queries)
    with connection(state, url, "installer") as installer:
        refused(installer, "analyze", "Not authorized", **body)
    with connection(state, url, "agent:dev") as agent:
        refused(agent, "deposit", "Not authorized", root="0"*64, total=1, offset=0, part="00")
        answers = agent.call("main/analyze", **body)
        complete(body, answers)
        _, definition, references, dependents, authority = answers
        for a in (definition, references, dependents, authority):
            assert a["resolution"] == {"tag": "Resolved"}
            assert a["definition"] == {"tag": "Some", "value": "local/hub@1/main/inventory"}
        for row, at in [(definition, start), (references, use)]:
            site, = row["sites"]
            assert site["path"] == "ws/" + path
            assert (site["start"], site["end"]) == (at, at + len(symbol))
        assert len(dependents["sites"]) == 4
        print("Installer separated from query roles, session resolved the Hub at", references["revision"], flush=True)

    desktop = request(ROOT / "dev/desktop", [{"tag": "References", "value": "place"}])
    assert len(desktop["roots"]) == 1
    with connection(state, url, "dev") as browser:
        refused(browser, "deposit", "Not authorized", root="0"*64, total=1, offset=0, part="00")
        reply = browser.call("main/analyze", **desktop)
        complete(desktop, reply)
        assert len(reply[0]["sites"]) == 2, reply[0]["sites"]
        print("Browser role resolved both desktop references using the installed package", flush=True)


if __name__ == "__main__":
    state = Path(os.environ["OS_STATE"])
    services = json.loads((state / "dev.json").read_text())
    exercise(state, services["compiler"])
