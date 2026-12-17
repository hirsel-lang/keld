from pathlib import Path
import base64
import os
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import analysis
import bundle
import workbench
from drive import Unconfirmed


class CompilerInputs(unittest.TestCase):
    def test_workspace_declarations_and_tests_are_original_bytes(self):
        for name in ("os", "dev/codebase", "dev/analysis"):
            workspace = ROOT / name
            files = bundle.capture(workspace, ".")
            body = analysis.request(files, None, ["Diagnostics"])
            self.assertEqual(body["pins"], [])
            dirs = [r["directory"] for r in body["members"]]
            self.assertIn("ws", dirs)
            self.assertTrue(body["include_tests"])
            self.assertEqual(body["members"][0]["files"], [analysis.file("hirsel.hcfg", files["hirsel.hcfg"])])
            for member in body["members"]:
                for item in member["files"]:
                    name = (member["directory"] + "/" + item["path"])[3:]
                    self.assertEqual(base64.b64decode(item["content"]), files[name])

    def test_pins_do_not_include_libraries_reached_only_via_the_installed_toolchain(self):
        agent = (ROOT / "agents/hirsel.lock").read_bytes()
        members, roots = analysis.layout(agent)
        self.assertEqual(members, ["manager", "session"])
        self.assertEqual(len(roots), 13)
        self.assertIn("c8a1354841aa1170e40040e4b0a913a1bdb32376905c3e09edebef773fc5df72", roots)
        self.assertIn("44fdcd2f0e5b6a13af1174503a5252f356f14d428ab9cec89a3a08c9a84c58b4", roots)
        self.assertEqual(len(analysis.layout((ROOT / "dev/desktop/hirsel.lock").read_bytes())[1]), 1)
        with self.assertRaises(ValueError):
            analysis.layout(agent.replace(b'dir: "manager"', b'dir: "../other"'))
        with self.assertRaises(ValueError):
            analysis.layout(agent[:-100])

    def test_published_closure_and_compiler_inputs_are_distinct(self):
        project = ROOT / "dev/desktop"
        files = bundle.capture(project, ".")
        lock = files["hirsel.lock"]
        members, pins = bundle.inventory(lock)
        self.assertEqual(members, ((".", "local/desktop@1"),))
        self.assertEqual(pins, (("824d5d896962e61293cae8f05f16106e01997a035622d4f466f833f6cee25465",
                                 "hirsel.ai/assets@1"),))
        with tempfile.TemporaryDirectory() as work:
            store = Path(work) / "packages"
            subprocess.run([os.environ.get("HIRSEL", "hirsel"), "vendor", "import", project,
                            "--archive", project / "vendor/desktop.hpkg-set", "--package-store", store], check=True)
            expected = {p.parent.name + p.name: p.read_bytes() for p in store.glob("??/*")}
            self.assertEqual(len(expected), 10)
            ceiling = (ROOT / "os/ceiling/hirsel.hcfg").read_text()
            self.assertEqual(set(expected), set(re.findall(r'root: "sha256:([a-f0-9]{64})"', ceiling)))
            for root in expected.keys() - {pins[0][0]}:
                (store / root[:2] / root[2:]).unlink()
            self.assertEqual(bundle.locked_packages(files, store), expected)
            self.assertEqual(len(list(store.glob("??/*"))), 1)
        self.assertEqual(bundle.inventory(b"\n".join(line.lstrip() for line in lock.splitlines())),
                         (members, pins))
        with self.assertRaises(ValueError):
            bundle.inventory(lock.replace(b'edges: ["std@1"]', b'edges: ["missing@1"]', 1))

    def test_each_answer_requires_the_complete_frozen_inventory(self):
        pin = "2" * 64
        body = {"members": [{"directory": "ws"}], "pins": [{"root": pin}],
                "include_tests": True, "queries": ["Diagnostics", {"Authority": "name"}]}
        expected = {"ws": "local/project@1", "@" + pin: "dev.example/lib@1"}
        local = {"directory": "ws", "identity": "local/project@1", "coverage": "Complete",
                 "diagnostics": [], "dropped": "0"}
        package = dict(local, directory="@" + pin, identity="dev.example/lib@1")
        row = {"compiler_id": "compiler", "revision": "rev", "target": "host",
               "include_tests": True, "members": [local, package]}
        self.assertTrue(analysis.complete(body, [row, row], expected))
        for changed in [dict(row, members=[local]), dict(row, members=[package, package]),
                        dict(row, members=[local, dict(package, identity="dev.example/other@1")]),
                        dict(row, members=[local, dict(package, dropped="1")]),
                        dict(row, members=[local, dict(package, coverage="Partial")]),
                        dict(row, revision="different"), dict(row, compiler_id="different"),
                        dict(row, include_tests=False)]:
            self.assertFalse(analysis.complete(body, [row, changed], expected))

    def test_direct_compiler_budget_matches_the_pinned_app(self):
        with patch("analysis.subprocess.run") as run:
            run.return_value.stdout = b'{"ok":[]}'
            analysis.invoke({"queries": ["Diagnostics"]})
        command = run.call_args.args[0]
        self.assertEqual(command[1:4], ["run", str(ROOT / "dev/analysis/cli"), "--frozen"])
        self.assertEqual(command[4:], ["--set", "host.registry.check.cpu_seconds=20",
                                       "--set", "host.registry.check.wall_ms=20000",
                                       "--set", "host.registry.check.memory_bytes=536870912"])

    def test_installed_queries_pin_the_mcp_timeout(self):
        import analysis_wire

        with tempfile.TemporaryDirectory() as work, patch("drive.subprocess.Popen") as launch:
            state = Path(work)
            analysis_wire.owner.issuer(state, "compiler", create=True)
            process = launch.return_value.__enter__.return_value
            process.wait.return_value = 0
            process.stdout = ['{"id":1,"jsonrpc":"2.0","result":{"protocolVersion":"2025-11-25"}}']
            with analysis_wire.connection(state, "http://worker.localhost:3133", "dev"):
                command = launch.call_args.args[0]
                self.assertEqual(command[1:4], ["mcp", "--url", "ws://worker.localhost:3133/hirsel"])
                self.assertEqual(command.count("--set"), 1)
                self.assertEqual(command[command.index("--set") + 1], "cli.call_timeout_ms=10000")

    def test_installed_query_keeps_its_own_ten_second_deadline(self):
        import analysis_wire

        query = {"members": [{"directory": "ws"}], "roots": [], "queries": [{"tag": "Diagnostics"}]}
        answer = {"revision": "rev", "compiler_id": "id", "include_tests": True, "target": "host",
                  "members": [{"directory": "ws", "identity": "", "coverage": {"tag": "Complete"},
                               "dropped": 0, "diagnostics": []}]}
        client = Mock()
        client.call.return_value = [answer]
        for elapsed in (9_999_999_999, 10_000_000_001):
            with self.subTest(ns=elapsed), patch.object(analysis_wire, "scope_cpu", return_value=None), \
                    patch.object(analysis, "identities", return_value={"ws": ""}), \
                    patch("builtins.print"), patch("time.monotonic_ns", side_effect=[1, 1 + elapsed]):
                if elapsed < 10_000_000_000:
                    self.assertEqual(analysis_wire.analyze(client, "os", query), [answer])
                else:
                    with self.assertRaisesRegex(AssertionError, "exceeded"):
                        analysis_wire.analyze(client, "os", query)
        self.assertEqual(client.call.call_count, 2)

    def test_canonical_chunk_sizes_and_confirmation(self):
        contents = b"q" * 65536 + b"\x00tail"
        digest = bundle.library_digest(contents)
        self.assertEqual(digest, "19d885f34807b4b5b3665e6c7c053414af6b4bec5f49b107d8b7cc67b5872653")
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp)
            path = store / digest[:2] / digest[2:]
            path.parent.mkdir()
            path.write_bytes(contents)
            session = Mock()
            session.call.side_effect = [False, True]
            workbench.deposit(session, digest, analysis.library(store, digest))
            one, two = session.call.call_args_list
            self.assertEqual(one.args, ("main/deposit",))
            self.assertEqual(one.kwargs["offset"], 0)
            self.assertEqual(len(one.kwargs["part"]), 131072)
            self.assertEqual(two.kwargs, {"root": digest, "total": len(contents), "offset": 65536,
                                         "part": b"\x00tail".hex()})
            session.call.side_effect = [True]
            with self.assertRaises(Unconfirmed):
                workbench.deposit(session, digest, contents)
            path.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                analysis.library(store, digest)
