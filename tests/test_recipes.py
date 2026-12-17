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
        self.root = owner.prepare(self.state, agents=True, dev=True)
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
                                         ("analysis", "analysis/place"), ("accounts", "accounts/place")]):
            with self.assertRaisesRegex(ValueError, "Build the " + name):
                distribution.launch_args(self.state)
            digest = str(i + 1) * 64

            def emit(cmd, **kwargs):
                self.assertEqual(cmd, ["hirsel", "build", str(self.root / path), "--backend", "cranelift",
                                      "--emit", "recipe", "--frozen", "--code-store", str(self.state / "code"),
                                      "--package-store", str(self.store), "--json"])
                return self.report(cmd, digest)
            pins.append(self.build(name, emit))
            expected.extend(["--recipe", f"{name}={digest}"])
        self.assertEqual(len(set(p["workspace"] for p in pins)), 1)
        self.assertEqual(distribution.launch_args(self.state), expected)
        private = self.root / ".hirsel-dev"
        private.mkdir(mode=0o700)
        (private / "state").write_bytes(b"private host data")
        self.assertEqual(owner.prepare(self.state, agents=True), self.root)
        self.assertEqual(distribution.launch_args(self.state), expected)
        self.assertEqual((private / "state").read_bytes(), b"private host data")
        for file in ("manager/trust.hirsel", "session/agent.hirsel", "accounts/place/trust.hirsel",
                     "hirsel.lock", "vendor/codebase.hpkg", "vendor/lash-f571f30f934d.hpkg"):
            with self.subTest(path=file):
                source = self.root / file
                original = source.read_bytes()
                source.write_bytes(original + b"\n")
                with self.assertRaisesRegex(ValueError, "Rebuild"):
                    distribution.launch_args(self.state)
                source.write_bytes(original)
        (self.state / "session.recipe.json").write_text(json.dumps(pins[0]))
        with self.assertRaisesRegex(ValueError, "Rebuild the session"):
            distribution.launch_args(self.state)

    def test_only_the_hosted_manager_reaches_the_delegated_sessions(self):
        standalone = (distribution.ROOT / "agents/manager/hirsel.hcfg").read_text()
        hosted = (self.root / "manager/hirsel.hcfg").read_text()
        grant = 'Places(parameter: "sessions", class: "sessions")'
        self.assertNotIn("Places(", standalone)
        self.assertEqual(hosted.count("Places("), 1)
        self.assertIn(grant, hosted)
        self.assertIn('function: Some("main")', hosted)
        self.assertEqual(hosted.replace('function: Some("main")', 'function: Some("standalone")')
                         .replace("            " + grant + ",\n", ""), standalone)
        with self.assertRaisesRegex(ValueError, "standalone agent manager"):
            distribution.hosted_manager(hosted.encode())

    def test_hub_service_slots_exclude_delegated_sessions(self):
        for dev in (False, True):
            with self.subTest(dev=dev):
                boot = distribution.distribution(dev=dev)["hub/boot.hirsel"].decode()
                declarations = boot.split("pub fn main(", 1)[1].split(") ->", 1)[0]
                names = [arg.split(":")[0].strip() for arg in declarations.split(",") if arg.strip()]
                self.assertEqual(names[7], "sessions")
                services = ["agents", "accounts"]
                if dev:
                    services.insert(1, "compilers")
                slots = ", ".join(f"{names.index(name)}u32" for name in services)
                self.assertIn(f"fn service_slots() -> List[u32] {{\n    [{slots}]\n}}", boot)

    def test_one_session_key_reaches_every_session_verifier(self):
        files = distribution.distribution()
        before = dict(files)
        distribution.public_keys(files, "session", '"session-key"')
        distribution.public_keys(files, "accounts", '"owner-key"')
        for path in ("accounts/place/trust.hirsel", "analysis/place/trust.hirsel"):
            self.assertIn(b'pub const SESSION_JWKS: String = "session-key"\n', files[path])
        self.assertIn(b'pub const ISSUER_JWKS: String = "owner-key"\n', files["accounts/place/trust.hirsel"])
        self.assertEqual({k for k in files if files[k] != before[k]},
                         {"accounts/place/trust.hirsel", "analysis/place/trust.hirsel"})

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

    def test_only_agents_gets_the_pins_and_approval_is_always_explicit(self):
        for i, key in enumerate(distribution.TEMPLATES):
            self.build(key, lambda cmd, **kw: self.report(cmd, str(i) * 64))

        def command(*args):
            with patch.dict("os.environ", {"HIRSEL": "/local/hirsel", "HIRSEL_PLACE_TEST_HOST": ""}), \
                    patch.object(sys, "argv", ["run", "--state", str(self.state), "start", *args]), \
                    patch("owner.shutil.which", return_value="/local/hirsel"), \
                    patch("owner.os.chdir") as move, patch("owner.os.execv") as launch:
                owner.main()
                move.assert_called_once_with(self.root if "--agents" in args else self.state / "os")
                return launch.call_args.args[1]

        limits = ["--set", "host.places.image_bytes=67108864", "--set", "host.places.publish.memory_bytes=1073741824"]
        compiler = ["--set", "host.registry.check.cpu_seconds=20", "--set", "host.registry.check.wall_ms=20000",
                    "--set", "host.registry.check.memory_bytes=536870912"]
        args = ["/local/hirsel", "dev", *distribution.launch_args(self.state), "--no-reload", *limits, *compiler]
        self.assertEqual(command("--agents"), args)
        self.assertEqual(command("--agents", "--approve-classes", "a" * 64), args + ["--approve-classes", "a" * 64])
        self.assertEqual(command(), ["/local/hirsel", "dev", ".", *limits])
        review = ["--json", "--approve-classes", "a" * 64]
        for name in ("hub/agents", "hub/compilers", "hub/sessions", "hub/accounts"):
            with self.subTest(name=name):
                stage = [*review, "--prepare-class", name]
                self.assertEqual(command("--agents", *stage), args + stage)

    def test_partial_or_open_class_preparation_is_rejected_before_launch(self):
        for args in (["--agents", "--prepare-class", "hub/agents"],
                     ["--approve-classes", "a" * 64, "--prepare-class", "hub/sessions"],
                     ["--agents", "--approve-classes", "a" * 64, "--prepare-class", "hub/apps"]):
            with self.subTest(args=args), patch.object(sys, "argv", ["run", "start", *args]), \
                    patch("owner.prepare") as stage, patch("sys.stderr"), self.assertRaises(SystemExit) as exc:
                owner.main()
            self.assertEqual(exc.exception.code, 2)
            stage.assert_not_called()
