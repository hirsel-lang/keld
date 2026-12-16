from pathlib import Path
import base64
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import owner
import workbench


def claims(token):
    return json.loads(base64.urlsafe_b64decode(token.split(".")[1] + "==="))


class Workbench(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.places = {"project": "Hirsel", "desktop": "http://ui.localhost:4000",
                       "codebase": "http://project.localhost:4000", "agent": "https://agent.example.org"}
        for label in ("codebase", "agent"):
            owner.issuer(self.root, label, create=True)

    def test_shipped_verifiers_have_no_issuers(self):
        for path in ["dev/codebase/place/trust.hirsel", "dev/agent/manager/trust.hirsel", "os/hub/trust.hirsel"]:
            with self.subTest(path=path):
                data = (owner.ROOT / path).read_text()
                self.assertIn(json.dumps('{"keys":[]}'), data)

    def test_isolated_endpoints(self):
        for invalid in ("http://example.org", "https://x/release", "file:///dir", "https://a@b", "https://x?auth"):
            with self.subTest(origin=invalid), self.assertRaises(ValueError):
                workbench.browser_origin(invalid)
        self.assertEqual(workbench.wire("https://x/"), "wss://x/hirsel")
        self.assertEqual(workbench.wire("http://x.localhost:84"), "ws://x.localhost:84/hirsel")
        with self.assertRaises(ValueError):
            workbench.sign_in(self.root, {**self.places, "codebase": self.places["desktop"]})

    def test_private_export_and_specific_audiences(self):
        info = workbench.sign_in(self.root, self.places)
        token = info["agent"]["token"]
        access = info["agent"]["access"]
        self.assertEqual((claims(token)["aud"], claims(token)["sub"]), ("agent", "dev"))
        self.assertEqual((claims(access)["aud"], claims(access)["sub"]), ("codebase", "agent:dev"))
        self.assertEqual(claims(info["codebase"]["token"])["sub"], "owner")
        self.assertNotEqual(info["codebase"]["token"], access)
        path = self.root / "profile.json"
        workbench.save(path, info)
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            workbench.save(path, {})
        self.assertEqual(json.loads(path.read_text()), info)
        with self.assertRaises(ValueError):
            workbench.save(owner.ROOT / "public.json", info)
        reader = workbench.sign_in(self.root, self.places, reader=True)
        self.assertNotIn("agent", reader)
        self.assertEqual(claims(reader["codebase"]["token"])["sub"], "reader:dev")

    def test_public_bundle_excludes_keys_and_test_code(self):
        sdk = self.root / "sdk"
        for name, modules in [("client", ["memory.js", "live.js"]), ("codebase", ["entries.js"])]:
            directory = sdk / name
            directory.mkdir(parents=True)
            for module in modules:
                (directory / module).write_bytes(b"// fixture\n")
            (directory / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
            (directory / "unlisted.js").write_bytes(b"// ignored")
        public = workbench.public_files({"codebase": sdk})
        self.assertFalse(any("test/" in path or "unlisted" in path or path.endswith(".md") for path in public))
        self.assertIn("web/dev.css", public)
        self.assertIn("bindings/entry.js", public)
        self.assertEqual(public["index.html"], (owner.ROOT / "dev/bindings/index.html").read_bytes())
        key = owner.issuer(self.root, "codebase")
        trust = workbench.trust(key, self.places["desktop"])
        self.assertIn(self.places["desktop"].encode(), trust)
        self.assertNotIn((self.root / "codebase.key").read_bytes(), trust)
        self.assertNotIn(b"ISSUER_JWKS", b"".join(public.values()))
        (sdk / "client/modules.json").write_text(json.dumps(["modules.json", "../secret.js"]))
        with self.assertRaises(ValueError):
            workbench.public_files({"codebase": sdk})

    def test_pinned_distribution(self):
        import distribution
        state = self.root / "host"
        deployed = owner.prepare(state, dev=True)
        self.assertEqual((deployed / "hub/lifecycle.hirsel").read_bytes(),
                         (owner.ROOT / "os/hub/lifecycle.hirsel").read_bytes())
        self.assertEqual((deployed / "ceiling/hirsel.hcfg").read_bytes(),
                         (owner.ROOT / "os/ceiling/hirsel.hcfg").read_bytes())
        self.assertIn('Service(name: "agent"', (deployed / "hub/boot.hirsel").read_text())
        self.assertNotIn('Service(name: "sessions"', (deployed / "hub/boot.hirsel").read_text())
        self.assertEqual((deployed / "hirsel.lock").read_bytes(),
                         (distribution.DIST / "workspace.lock").read_bytes())
        for label, place in [("agent", "manager"), ("compiler", "analysis/place")]:
            keys = owner.encoded(owner.jwks(owner.issuer(state, label)))
            trust = (deployed / place / "trust.hirsel").read_text()
            self.assertIn(keys, trust)
            self.assertIn("places.seed_bytes(seed)", trust)
            self.assertNotIn((state / f"{label}.key").read_bytes(), trust.encode())
        self.assertEqual(owner.prepare(state, dev=True), deployed)
        with self.assertRaises(ValueError):
            (deployed / "extra.hirsel").write_text("extra")
            owner.prepare(state, dev=True)
        ordinary = owner.prepare(state)
        self.assertFalse((ordinary / "session").exists())
        self.assertIn("list.new()", (ordinary / "hub/boot.hirsel").read_text())

    def test_compiler_is_not_a_reader_operation(self):
        owner.issuer(self.root, "compiler", create=True)
        places = dict(self.places, compiler="http://compiler.localhost:4000")
        profile = workbench.sign_in(self.root, places)
        self.assertEqual(claims(profile["compiler"]["token"])["aud"], "compiler")
        self.assertEqual(claims(profile["compiler"]["token"])["sub"], "dev")
        self.assertNotIn("compiler", workbench.sign_in(self.root, places, reader=True))
        with self.assertRaises(ValueError):
            workbench.sign_in(self.root, dict(places, compiler=places["agent"]))

    def test_service_receipt_rejects_rebirth_and_changed_desktop(self):
        from unittest.mock import Mock
        service = Mock()
        url = "ws://localhost:3000/hirsel"
        ui = "http://ui.localhost:3000"
        reach = {"base": "http://agent.localhost:3000", "place": {"text": "first"}}
        live = {"tag": "Some", "value": {"reach": reach}}
        service.call.side_effect = [
            {"tag": "None"}, {"tag": "Created", "value": reach}, live, live, live,
            {"tag": "Some", "value": {"reach": dict(reach, place={"text": "second"})}},
        ]
        for _ in range(2):
            self.assertEqual(workbench.provision(service, self.root, url, "agent", ui), reach["base"])
        self.assertEqual(service.call.call_args_list[1].kwargs["seed"], ui.encode().hex())
        for changed in ("http://other.localhost:3000", ui):
            with self.assertRaises(ValueError):
                workbench.provision(service, self.root, url, "agent", changed)
        self.assertEqual(sum(call.args == ("main/provision",) for call in service.call.call_args_list), 1)
