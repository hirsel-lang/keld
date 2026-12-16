"""Exercise the installed compiler over the authenticated Place Wire MCP bridge."""
from base64 import b64decode
import json
import os
from pathlib import Path
import time

from installed import ROOT, drive, owner, workbench
import analysis
import bundle


CALL_MS = 10_000


def connection(state, url, subject, *, session=False):
    if session:
        token = owner.issue(owner.issuer(state, "session"), "hirsel-agents", "compiler",
                            subject, lifetime=60).encode("ascii").hex()
    else:
        token = owner.mcp_credential(owner.issuer(state, "compiler"), "compiler", subject)
    return drive.bridge(workbench.wire(url), "TEST_ANALYSIS_CREDENTIAL", ["main/analyze", "main/deposit", "main/inspect_lock"],
                        credential=token, timeout_ms=CALL_MS)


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


def complete(body, answers, names):
    assert len(answers) == len(body["queries"])
    assert len({(a["revision"], a["compiler_id"], a["target"]) for a in answers}) == 1
    expect = {m["directory"] for m in body["members"]} | {"@" + root for root in body["roots"]}
    for a in answers:
        assert a["revision"] and a["compiler_id"] and a["target"] and a["include_tests"]
        assert {m["directory"] for m in a["members"]} == expect
        assert len(a["members"]) == len(expect)
        assert {m["directory"]: m["identity"] for m in a["members"]} == names
        for row in a["members"]:
            assert row["coverage"] == {"tag": "Complete"} and row["dropped"] == 0
            assert not row["diagnostics"], row["diagnostics"][:1]


def scope_cpu():
    try:
        scope = Path("/proc/self/cgroup").read_text().split("0::", 1)[1].splitlines()[0]
        counters = Path("/sys/fs/cgroup", scope.lstrip("/"), "cpu.stat").read_text()
        return int(dict(row.split() for row in counters.splitlines())["usage_usec"])
    except (OSError, KeyError, ValueError, IndexError):
        return None


def analyze(client, directory, body):
    report = {"workspace": directory, "inputs": len(body["members"]), "pins": len(body["roots"]),
              "limit_ms": CALL_MS}
    answers = None
    names = analysis.identities((ROOT / directory / "hirsel.lock").read_bytes())
    cpu = scope_cpu()
    start = time.monotonic_ns()
    try:
        answers = client.call("main/analyze", **body)
    except drive.Refused as error:
        report["refusal"] = error.outcome
        raise
    except drive.Unconfirmed as error:
        report["unconfirmed"] = str(error)
        raise
    finally:
        elapsed = time.monotonic_ns() - start
        after = scope_cpu()
        report["elapsed_ms"] = elapsed / 1_000_000
        if cpu is not None and after is not None:
            report["client_scope_cpu_ms"] = (after - cpu) // 1000
        if answers:
            result = answers[0]
            rows = result["members"]
            report.update(snapshot=result["revision"], compiler=result["compiler_id"], rows=len(rows),
                          complete=sum(m["coverage"] == {"tag": "Complete"} for m in rows),
                          dropped=sum(m["dropped"] for m in rows),
                          diagnostics=sum(len(m["diagnostics"]) for m in rows))
        print(json.dumps(report, sort_keys=True), flush=True)
    assert elapsed <= CALL_MS * 1_000_000, f"{directory} exceeded {CALL_MS} ms"
    complete(body, answers, names)
    return answers


def inspect_locks(state, url):
    with connection(state, url, "installer") as installer:
        refused(installer, "inspect_lock", "Not authorized", content=(ROOT / "os/hirsel.lock").read_bytes().hex())
    with connection(state, url, "dev") as browser:
        for directory in ("os", "dev/analysis", "agents", "accounts", "mosaic", "dev/desktop", "dev/codebase"):
            lock = (ROOT / directory / "hirsel.lock").read_bytes()
            members, pins = bundle.inventory(lock)
            value = browser.call("main/inspect_lock", content=lock.hex())
            assert value == dict(members=list(map(list, members)), pins=list(map(list, pins)))
        try:
            browser.call("main/inspect_lock", content=b"incomplete".hex())
        except drive.Refused as error:
            assert error.outcome["tag"] == "Invalid", error.outcome
        else:
            raise AssertionError("A malformed lock was accepted")
        print("Lock inspection matched every native member and root, rejected a malformed lock", flush=True)


def exercise(state, url):
    inspect_locks(state, url)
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
    with connection(state, url, "agent:" + "ab"*20, session=True) as agent:
        refused(agent, "deposit", "Not authorized", root="0"*64, total=1, offset=0, part="00")
        answers = analyze(agent, "os", body)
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
        reply = analyze(browser, "dev/desktop", desktop)
        assert len(reply[0]["sites"]) == 2, reply[0]["sites"]
        print("Browser role resolved both desktop references using the installed package", flush=True)
        for directory in ("dev/analysis", "dev/codebase", "mosaic", "accounts", "agents"):
            query = request(ROOT / directory, [{"tag": "Diagnostics"}])
            assert len(query["roots"]) == {"agents": 13, "accounts": 10}.get(directory, 0)
            analyze(browser, directory, query)


if __name__ == "__main__":
    state = Path(os.environ["OS_STATE"])
    services = json.loads((state / "dev.json").read_text())
    exercise(state, services["compiler"])
