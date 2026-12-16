"""Run the Dev analysis program against a real Compiler grant, without the editor."""
import argparse
from pathlib import Path
import platform
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import analysis
import bundle


def member(name, module, source, deps=""):
    manifest = f'''pkg_v1.Package(
    name: "{name}",
    version: "1.0.0",
    min_hirsel: "0.6.0",
    charge: ChargeV1,
    sources: [("main.hirsel", "{module}")],
    dependencies: [{deps}],
)
'''
    return {"directory": module, "files": [analysis.file("hirsel.hcfg", manifest.encode()),
                                            analysis.file("main.hirsel", source)]}


def questions():
    return ["Diagnostics", {"References": "entry_point"},
            {"Definition": ["caller/main.hirsel", str(SOURCE.index(b"entry_point"))]},
            {"Dependents": ["entry_point", False]}, {"Dependents": ["entry_point", True]},
            {"Authority": "entry_point"}]


SOURCE = b"fn indirect() -> u64 { direct() }\nfn direct() -> u64 { api.entry_point() }\n"
LIB = member("dev.example/lib", "lib", b"pub fn entry_point() -> u64 { 7u64 }\n")
CALLER = member("local/caller", "caller", SOURCE,
                '("api", Path(package: "dev.example/lib", major: 1, path: "../lib", authority: []))')


def body(*members, changes=(), queries=None, max_rows=100):
    return {"members": list(members), "pins": [], "include_tests": True,
            "changes": list(changes), "queries": queries or questions(), "max_rows": str(max_rows)}


def checked(request, *, complete=True):
    reply = analysis.invoke(request)
    assert "ok" in reply, reply
    answers = reply["ok"]
    assert len(answers) == len(request["queries"])
    assert len({a["revision"] for a in answers}) == 1
    assert len({a["compiler_id"] for a in answers}) == 1
    for a in answers:
        assert a["revision"] and a["compiler_id"] and a["target"] == platform.machine() + "-unknown-linux-gnu", a
        assert a["include_tests"] == request["include_tests"]
        if complete:
            assert a["members"] and all(m["coverage"] == "Complete" for m in a["members"]), a["members"]
            assert all(not m["diagnostics"] and int(m["dropped"]) == 0 for m in a["members"])
    return answers


def fixture():
    before, = checked(body(LIB, queries=[{"References": "entry_point"}]))
    assert before["resolution"] == "Resolved" and not before["sites"]
    put = [{"Put": ["caller", f]} for f in CALLER["files"]]
    derived = checked(body(LIB, changes=put))
    fresh = checked(body(LIB, CALLER))
    assert derived == fresh, (derived, fresh)
    report, references, definition, direct, all_deps, authority = fresh
    assert report["revision"] != before["revision"]
    assert len(references["sites"]) == 1, references
    assert references["sites"][0]["path"] == "caller/main.hirsel"
    assert int(references["sites"][0]["start"]) == SOURCE.index(b"entry_point")
    assert definition["sites"][0]["path"] == "lib/main.hirsel"
    assert int(definition["sites"][0]["start"]) == 7
    assert [s["definition"].rsplit("/", 1)[-1] for s in direct["sites"]] == ["direct"]
    assert {s["definition"].rsplit("/", 1)[-1] for s in all_deps["sites"]} == {"direct", "indirect"}
    assert authority["authority"]["kinds"] == []
    print("Definition, references, dependents, authority, addition and fresh parity", report["revision"], flush=True)
    missing = [{"Delete": ["caller", "main.hirsel"]}]
    diagnostics, partial = checked(body(LIB, CALLER, changes=missing, queries=questions()[:2]), complete=False)
    members = {m["directory"]: m for m in diagnostics["members"]}
    assert members["lib"]["coverage"] == "Complete"
    assert "UnavailableMember" in members["caller"]["coverage"] and members["caller"]["diagnostics"], members
    assert partial["revision"] != report["revision"]
    assert any(m["coverage"] != "Complete" for m in partial["members"])
    broken_file = analysis.file("main.hirsel", b"fn damaged( { api.entry_point() }\n")
    broken = dict(CALLER, files=[CALLER["files"][0], broken_file])
    bad, = checked(body(LIB, broken, queries=["Diagnostics"]), complete=False)
    assert any(m["diagnostics"] and m["coverage"] != "Complete" for m in bad["members"]), bad
    repaired = checked(body(LIB, broken, changes=put[1:]))
    assert repaired == fresh
    assert analysis.invoke(body(LIB, CALLER, queries=questions()[1:2], max_rows=0)) == {"error": {"Limited": "output"}}
    conflict = analysis.invoke(body(LIB, CALLER, changes=put[1:] + missing))
    assert "Invalid" in conflict["error"], conflict
    print("Unavailable dependent, syntax damage and recovery, conflicting edits and row budget passed", flush=True)


def real(workspace, store):
    files = bundle.capture(workspace, ".")
    check = analysis.request(files, store, ["Diagnostics"], tests=True)
    report, = checked(check)
    got = {m["directory"] for m in report["members"]}
    needed = {m["directory"] for m in check["members"]}
    needed.update("@" + pin["root"] for pin in check["pins"])
    assert got == needed and len(got) == len(report["members"]), (needed, got)
    print(workspace, report["revision"], sorted(got), "coverage complete", flush=True)


if __name__ == "__main__":
    cmd = argparse.ArgumentParser(description=__doc__)
    cmd.add_argument("workspaces", type=Path, nargs="*")
    cmd.add_argument("--store", type=Path)
    args = cmd.parse_args()
    if args.workspaces:
        for workspace in args.workspaces:
            real(workspace, args.store)
    else:
        fixture()
