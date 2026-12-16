from pathlib import Path
import json
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import distribution
import owner


class Recipes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.root = owner.prepare(self.state, dev=True)
        self.store = self.state / "packages"

    def report(self, command, root):
        data = {"exit": 0, "outcome": {"kind": "Published"}, "result": {"recipe": root}}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(data).encode())

    def build(self, key, fake):
        with patch.object(subprocess, "run", side_effect=fake):
            return distribution.build_recipe(self.state, "hirsel", key, self.store)

    def test_pins_are_selected_by_template_key_and_require_the_same_workspace(self):
        pins = []
        expected = ["app.hirsel", "--backend", "cranelift", "--code-store", str(self.state / "code")]
        for i, (name, path) in enumerate([("agent", "manager"), ("session", "session"),
                                         ("analysis", "analysis/place")]):
            with self.assertRaisesRegex(ValueError, "Build the " + name):
                distribution.dev_args(self.state)
            digest = str(i + 1) * 64

            def emit(cmd, **kwargs):
                self.assertEqual(cmd, ["hirsel", "build", str(self.root / path), "--backend", "cranelift",
                                      "--emit", "recipe", "--frozen", "--code-store", str(self.state / "code"),
                                      "--package-store", str(self.store), "--json"])
                return self.report(cmd, digest)
            pins.append(self.build(name, emit))
            expected.extend(["--recipe", f"{name}={digest}"])
        self.assertEqual(len(set(p["workspace"] for p in pins)), 1)
        self.assertEqual(distribution.dev_args(self.state), expected)
        private = self.root / ".hirsel-dev"
        private.mkdir(mode=0o700)
        (private / "state").write_bytes(b"private host data")
        self.assertEqual(owner.prepare(self.state, dev=True), self.root)
        self.assertEqual(distribution.dev_args(self.state), expected)
        self.assertEqual((private / "state").read_bytes(), b"private host data")
        for file in ("manager/trust.hirsel", "session/dev.hirsel", "hirsel.lock", "vendor/codebase.hpkg"):
            with self.subTest(path=file):
                source = self.root / file
                original = source.read_bytes()
                source.write_bytes(original + b"\n")
                with self.assertRaisesRegex(ValueError, "Rebuild"):
                    distribution.dev_args(self.state)
                source.write_bytes(original)
        (self.state / "session.recipe.json").write_text(json.dumps(pins[0]))
        with self.assertRaisesRegex(ValueError, "Rebuild the session"):
            distribution.dev_args(self.state)

    def test_one_prepared_class_matches_the_reviewed_recipe_without_starting_any_place(self):
        from installed import prepared

        recipe = "a" * 64
        line = {"event": "class-prepared", "member": "hub", "class": "agents", "recipe": recipe}
        final = {"outcome": {"kind": "ClassPrepared"}}

        def verify(*rows):
            output = "\n".join(json.dumps({"payload": row}) for row in rows)
            prepared(output, "hub/agents", recipe)

        verify(line, final)
        for rows in ([final], [line, line, final], [dict(line, member="other"), final],
                     [dict(line, recipe="b"*64), final], [dict(line, **{"class": "compilers"}), final],
                     [line, {"event": "child"}, final], [line, {"event": "address"}, final],
                     [line, {"state": "Serving"}, final], [line, {"outcome": {"kind": "ClassesPrepared"}}]):
            with self.subTest(rows=rows), self.assertRaises(AssertionError):
                verify(*rows)

    def test_only_success_commits_a_receipt(self):
        key = "session"
        self.build(key, lambda cmd, **kw: self.report(cmd, "a" * 64))
        pin = self.state / "session.recipe.json"
        saved = pin.read_bytes()
        for value in ("bad", None, "A" * 64, "a" * 65):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "No confirmed recipe"):
                self.build(key, lambda cmd, **kw: self.report(cmd, value))
        with self.assertRaisesRegex(ValueError, "build failed"):
            self.build(key, lambda cmd, **kw: subprocess.CompletedProcess(cmd, 2, b"refused"))

        def moved(cmd, **kwargs):
            (self.root / "app.hirsel").write_text("changed")
            return self.report(cmd, "b" * 64)
        with self.assertRaisesRegex(ValueError, "changed during"):
            self.build(key, moved)
        self.assertEqual(pin.read_bytes(), saved)
        self.assertEqual(pin.stat().st_mode & 0o777, 0o600)

    def test_only_dev_gets_the_three_pins_and_approval_is_always_explicit(self):
        for i, key in enumerate(distribution.TEMPLATES):
            self.build(key, lambda cmd, **kw: self.report(cmd, str(i) * 64))

        def command(*args):
            with patch.dict("os.environ", {"HIRSEL": "/local/hirsel", "HIRSEL_PLACE_TEST_HOST": ""}), \
                    patch.object(sys, "argv", ["run", "--state", str(self.state), "start", *args]), \
                    patch("owner.shutil.which", return_value="/local/hirsel"), \
                    patch("owner.os.chdir") as move, patch("owner.os.execv") as launch:
                owner.main()
                move.assert_called_once_with(self.root if "--dev" in args else self.state / "os")
                return launch.call_args.args[1]

        limits = ["--set", "host.places.image_bytes=67108864", "--set", "host.places.publish.memory_bytes=1073741824"]
        args = ["/local/hirsel", "dev", *distribution.dev_args(self.state), "--no-reload", *limits]
        self.assertEqual(command("--dev"), args)
        self.assertEqual(command("--dev", "--approve-classes", "a" * 64), args + ["--approve-classes", "a" * 64])
        self.assertEqual(command(), ["/local/hirsel", "dev", ".", *limits])
        review = ["--json", "--approve-classes", "a" * 64]
        for name in ("hub/agents", "hub/compilers", "hub/sessions"):
            with self.subTest(name=name):
                stage = [*review, "--prepare-class", name]
                self.assertEqual(command("--dev", *stage), args + stage)

    def test_partial_or_open_class_preparation_is_rejected_before_launch(self):
        for args in (["--dev", "--prepare-class", "hub/agents"],
                     ["--approve-classes", "a" * 64, "--prepare-class", "hub/sessions"],
                     ["--dev", "--approve-classes", "a" * 64, "--prepare-class", "hub/apps"]):
            with self.subTest(args=args), patch.object(sys, "argv", ["run", "start", *args]), \
                    patch("owner.prepare") as stage, patch("sys.stderr"), self.assertRaises(SystemExit) as exc:
                owner.main()
            self.assertEqual(exc.exception.code, 2)
            stage.assert_not_called()
