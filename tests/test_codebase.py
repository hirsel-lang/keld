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
