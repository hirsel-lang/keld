from hashlib import sha256
from pathlib import Path
import tempfile
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "dev/codebase/tools"))
import codebase


def page(entries, after=None):
    cursor = {"tag": "Some", "value": after} if after else {"tag": "None"}
    return {"tag": "Found", "value": {"entries": entries, "next": cursor}}


def row(path, data, kind="Regular"):
    return {"path": path, "kind": {"tag": kind}, "size": len(data), "file": sha256(data).hexdigest()}


class SourceTrees(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.session = Mock()

    def test_digest_and_export_binary_and_links(self):
        raw = b"\xff\n\0\0"
        entries = [row("a/b", raw, "Executable"), row("link", b"a/b", "Symlink")]
        self.session.read.side_effect = [
            page(entries[:1], "a/b"), page(entries[1:]),
            {"tag": "Found", "value": {"size": len(raw)}}, {"tag": "Found", "value": raw.hex()},
            {"tag": "Found", "value": {"size": 3}}, {"tag": "Found", "value": b"a/b".hex()},
        ]
        h = sha256(b"hirsel-os/codebase/tree/1\na/b\0x" + sha256(raw).digest() + b"link\0l" + sha256(b"a/b").digest())
        with patch("builtins.print"):
            codebase.export(self.session, h.hexdigest(), self.root)
        self.assertEqual((self.root / "link").readlink(), Path("a/b"))
        self.assertEqual((self.root / "link").read_bytes(), raw)
        self.assertEqual(codebase.local_digest(codebase.scan(self.root, set())), h.hexdigest())

    def test_rejects_bad_listing_before_writing(self):
        for names in [["/absolute"], ["a/../d"], ["a//d"], ["a", "a"], ["x", "a"], ["a", "a/b"], ["c"]]:
            self.session.read.return_value = page([row(name, b"") for name in names])
            with self.subTest(names=names), self.assertRaises(ValueError):
                codebase.export(self.session, "a" * 64, self.root)
        self.assertEqual(list(self.root.iterdir()), [])
        self.session.read.return_value = page([row("a", b"")], "unknown")
        with self.assertRaisesRegex(ValueError, "cursor"):
            codebase.listing(self.session, "a"*64)

    def test_incomplete_capture_cannot_replace_the_tip(self):
        for directory in [self.root / "gone", self.root / "file"]:
            if directory.name == "file":
                directory.write_bytes(b"")
            with self.assertRaises((ValueError, FileNotFoundError)):
                codebase.scan(directory, set())
        empty = sha256(b"hirsel-os/codebase/tree/1\n").hexdigest()
        self.session.read.return_value = page([])
        args = SimpleNamespace(expect=empty + ":1", dir=self.root, skip=[], onto=None)
        def edit_during_upload(s, data):
            (self.root / "new").write_bytes(b"changed")
            return sha256(data).hexdigest()
        with patch.object(codebase, "upload", edit_during_upload), self.assertRaisesRegex(ValueError, "changed"):
            codebase.capture(self.session, args)
        self.session.call.assert_not_called()

    def test_delete_uses_single_argument_and_put_uses_tuple(self):
        tree = {"z": ("Regular", b"new")}
        files = {"z": sha256(b"new").hexdigest()}
        edits = codebase.edits_for([row("a", b"old")], tree, files)
        self.assertEqual(list(codebase.batches(edits)), [[
            {"tag": "Delete", "value": "a"},
            {"tag": "Put", "values": ["z", {"tag": "Regular"}, files["z"]]},
        ]])
        self.assertEqual([len(x) for x in codebase.batches(edits * 129)], [256, 2])

    def test_write_only_after_complete_lookup_and_matching_receipt(self):
        for tag in ("Denied", "Unreadable"):
            self.session.read.return_value = {"tag": tag}
            with self.assertRaises(ValueError):
                codebase.upload(self.session, b"")
        self.session.call.assert_not_called()
        self.session.read.return_value = {"tag": "Absent"}
        self.session.call.return_value = "wrong"
        with self.assertRaises(ValueError):
            codebase.upload(self.session, b"")

class InstalledCommands(unittest.TestCase):
    def setUp(self):
        import owner
        import workbench
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.state = Path(scratch.name) / "deployment"
        owner.issuer(self.state, "codebase", create=True)
        self.address = "http://source.localhost:4000"
        workbench.save(self.state / "dev.json", {"project": "Example", "codebase": self.address})

    def run_command(self, *args):
        import owner
        with patch.object(sys, "argv", ["run", "--state", str(self.state), "codebase", *map(str, args)]), \
                patch("sys.stderr"), patch("builtins.print"):
            return owner.main()

    def test_installed_commands_select_the_issued_endpoint_and_only_the_required_role(self):
        import base64
        import json
        import os
        from contextlib import contextmanager

        calls = []

        @contextmanager
        def bridge(url, name, allowed, *, credential):
            session = Mock()
            session.read.return_value = {"tag": "Found", "value": {"rev": "a" * 64, "generation": 1}}
            session.call.return_value = {"rev": "a" * 64, "generation": 1}
            claims = json.loads(base64.urlsafe_b64decode(bytes.fromhex(credential).split(b".")[1] + b"==="))
            self.assertEqual(claims["aud"], "codebase")
            self.assertNotEqual(os.environ.get(name), credential)
            calls.append((url, claims["sub"], allowed))
            yield session

        with patch.dict(os.environ, {"CODEBASE_URL": "http://other.test", "CODEBASE_CREDENTIAL": "outside"}), \
                patch.object(codebase.drive, "bridge", bridge):
            self.assertEqual(self.run_command("head", "main"), 0)
            self.assertEqual(self.run_command("open", "next", "--target", "main"), 0)
            self.assertEqual(os.environ["CODEBASE_CREDENTIAL"], "outside")
        endpoint = "ws://source.localhost:4000/hirsel"
        self.assertEqual(calls, [(endpoint, "reader:dev", []), (endpoint, "owner", ["codebase/open_change"])])

    def test_installed_capture_does_not_transfer_private_deployment_state(self):
        with patch.object(codebase.drive, "bridge") as start:
            for path in (self.state, self.state.parent, self.state / "agents", self.state / "os"):
                with self.subTest(path=path):
                    self.assertEqual(self.run_command("capture", path, "--change", "x", "--expect", "0"*64 + ":1"), 1)
            with self.assertRaises(SystemExit):
                self.run_command("--url", "ws://other.localhost", "head", "main")
            start.assert_not_called()

    def test_local_digest_needs_no_installation(self):
        root = self.state.parent / "example"
        root.mkdir()
        (root / "app.hirsel").write_text("example")
        self.state = root.parent / "no-installation"
        with patch.object(codebase.drive, "bridge") as start:
            self.assertEqual(self.run_command("digest", root), 0)
            start.assert_not_called()

class Confirmation(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.empty = {"rev": codebase.local_digest({}), "generation": 1}
        self.s = Mock()
        self.ask = SimpleNamespace(dir=self.root, skip=[], expect=codebase.show(self.empty),
                                   change="review", onto=None)
        printer = patch("builtins.print")
        self.output = printer.start()
        self.addCleanup(printer.stop)

    def test_equal_source_leaves_a_pending_proposal_at_the_same_generation(self):
        change = {"tip": self.empty, "state": {"tag": "Proposed", "value": 2}}
        self.s.read.side_effect = [page([]), {"tag": "Found", "value": change}]
        self.s.call.return_value = {"tag": "Saved", "value": dict(self.empty, generation=2)}
        codebase.capture(self.s, self.ask)
        self.s.call.assert_not_called()
        self.output.assert_called_once_with(codebase.show(self.empty))

    def test_same_bytes_at_a_later_generation_do_not_confirm_a_capture(self):
        self.ask.onto = self.ask.expect
        later = dict(self.empty, generation=3)
        new = dict(self.empty, generation=2)
        for saved, tip, base in [(later, later, self.empty), (new, later, self.empty), (new, new, later)]:
            self.s.read.side_effect = [page([]), {"tag": "Found", "value": {"tip": tip, "base": base}}]
            self.s.call.return_value = {"tag": "Saved", "value": saved}
            with self.subTest(saved=saved, tip=tip, base=base), self.assertRaises(codebase.drive.Unconfirmed):
                codebase.capture(self.s, self.ask)
            self.output.assert_not_called()

    def test_bad_first_receipt_cannot_drive_the_next_batch(self):
        for i in range(257):
            (self.root / str(i)).write_bytes(b"one")
        self.s.read.return_value = page([])
        self.s.call.return_value = {"tag": "Saved", "value": dict(self.empty, generation=2)}
        with patch.object(codebase, "upload", return_value=sha256(b"one").hexdigest()), \
                self.assertRaises(codebase.drive.Unconfirmed):
            codebase.capture(self.s, self.ask)
        self.assertEqual(self.s.call.call_count, 1)
        self.output.assert_not_called()
