from pathlib import Path
import base64
import json
import os
import sys
import tempfile
import unittest
from contextlib import nullcontext
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import owner
import bundle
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
        self.places.update(accounts="https://accounts.example.org", accountsView="https://balance.example.org",
                           agentsView="https://inbox.example.org")
        for label in ("codebase", "agent", "accounts"):
            owner.issuer(self.root, label, create=True)

    def test_shipped_verifiers_have_no_issuers(self):
        for path in ["dev/codebase/place/trust.hirsel", "agents/manager/trust.hirsel", "accounts/place/trust.hirsel",
                     "dev/analysis/place/trust.hirsel", "os/hub/trust.hirsel"]:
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

    def test_reach_binds_the_wire_path_to_the_issued_birth(self):
        for origin in ("http://c123.localhost:4000", "https://c123.apps.test"):
            reach = {"base": origin + "/hirsel", "place": {"text": "c123"}}
            self.assertEqual(workbench.reach_origin(reach), origin)
            self.assertEqual(workbench.wire(origin), reach["base"].replace("http", "ws", 1))
            for bad in (origin, origin + "/place/c123/hirsel", origin + "/hirsel?token=a",
                        origin + "/hirsel#x", origin + "/hirsel/", origin.replace("c123", "c1234") + "/hirsel"):
                with self.subTest(value=bad), self.assertRaises(ValueError):
                    workbench.reach_origin(dict(reach, base=bad))

    def test_private_export_and_specific_audiences(self):
        info = workbench.sign_in(self.root, self.places)
        self.assertNotIn("agent", info)
        self.assertNotIn("accounts", info)
        self.assertEqual(claims(info["codebase"]["token"])["sub"], "owner")
        agents = workbench.sign_in(self.root, self.places, view="agents")
        self.assertEqual((claims(agents["agent"]["token"])["aud"], claims(agents["agent"]["token"])["sub"]),
                         ("agent", "personal"))
        self.assertEqual(claims(agents["accounts"]["token"])["sub"], "viewer")
        self.assertNotIn("codebase", agents)
        self.assertNotIn("compiler", agents)
        self.assertNotIn("access", agents["agent"])
        self.assertEqual(agents["browser"], self.places["agentsView"])
        self.assertFalse(agents["forkReady"])
        self.assertTrue(workbench.sign_in(self.root, dict(self.places, forkReady=True), view="agents")["forkReady"])
        self.assertEqual(info["agentsView"], agents["browser"] + "/")
        with self.assertRaises(ValueError):
            workbench.sign_in(self.root, self.places, reader=True, view="agents")
        for viewer, role in [(False, "owner"), (True, "viewer")]:
            result = workbench.sign_in(self.root, self.places, reader=viewer, view="accounts")
            self.assertEqual(claims(result["accounts"]["token"])["sub"], role)
            self.assertNotIn("agent", result)
            self.assertFalse(result["providerReady"])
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

    def test_install_checks_the_reviewed_inventory_and_freezes_the_exact_bytes(self):
        sdk = self.root / "sdk"
        for name in ("client", "codebase", "agent", "compiler"):
            directory = sdk / name
            directory.mkdir(parents=True)
            modules = ["memory.js", "live.js"] if name == "client" else ["entries.js"]
            for module in modules:
                (directory / module).write_bytes(b"// original")
            (directory / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
        public = self.root / "release"
        workbench.assemble(public, {key: sdk for key in ("codebase", "compiler")})
        digest = workbench.desktop_digest(public)
        frozen = self.root / "staged"
        workbench.reviewed_desktop(frozen, public, digest, True)
        with self.assertRaisesRegex(ValueError, "inventory"):
            workbench.reviewed_desktop(self.root / "wrong-mode", public, digest, False)
        (public / "sdk/compiler/entries.js").write_bytes(b"// changed")
        self.assertEqual((frozen / "sdk/compiler/entries.js").read_bytes(), b"// original")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            workbench.reviewed_desktop(self.root / "changed", public, digest, True)
        for filename in ("extra.js", "web/dev.js"):
            target = public / filename
            target.write_bytes(b"// changed")
            with self.assertRaisesRegex(ValueError, "inventory"):
                workbench.reviewed_desktop(self.root / filename.replace("/", "-"), public,
                                           workbench.desktop_digest(public), True)
            target.unlink()

    def test_prepared_clients_bind_sources_compiler_and_the_modules_released(self):
        def generate(cmd, **kwargs):
            package = Path(cmd[cmd.index("--output") + 1])
            for path, modules in ((package, ["entries.js"]), (package.parent / "client", ["live.js", "memory.js"])):
                path.mkdir(parents=True)
                (path / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
                for module in modules:
                    (path / module).write_bytes(b"// original " + module.encode())

        clients, dest = self.root / "clients", self.root / "bundle"
        with patch.object(workbench, "compiler_digest", return_value="compiler") as compiler, \
                patch.object(workbench.subprocess, "run", side_effect=generate) as build:
            for c in workbench.CLIENTS:
                workbench.prepare_client(c, clients, self.root)
            with self.assertRaises(FileExistsError):
                workbench.prepare_client("agent", clients, self.root)
            workbench.desktop(dest, None, True, sdk=clients)
            self.assertEqual(build.call_count, len(workbench.CLIENTS))
            self.assertFalse((dest / "sdk/agent").exists())
            self.assertNotIn("bindings/start.js", bundle.files_below(dest))
            for view in workbench.VIEW_CLIENTS:
                release = self.root / view
                workbench.desktop(release, None, False, sdk=clients, view=view)
                self.assertEqual(set(p.name for p in (release / "sdk").iterdir()) if (release / "sdk").exists() else set(),
                                 (set(workbench.VIEW_CLIENTS[view]) | {"client"}) if view != "loops" else set())
                self.assertNotIn("bindings/codebase.js", bundle.files_below(release))
                workbench.reviewed_desktop(self.root / ("check-" + view), release,
                                           workbench.desktop_digest(release), False, view=view)
            self.assertFalse(any(dest.rglob("receipt.json")))
            other = self.root / "different"
            compiler.return_value = "other"
            with self.assertRaisesRegex(ValueError, "Rebuild the codebase"):
                workbench.desktop(other, None, True, sdk=clients)
            compiler.return_value = "compiler"
            with patch.object(workbench, "client_input", return_value="changed"), \
                    self.assertRaisesRegex(ValueError, "Rebuild the codebase"):
                workbench.desktop(other, None, True, sdk=clients)
            (clients / "agent/sdk/agent/entries.js").write_bytes(b"// changed")
            with self.assertRaisesRegex(ValueError, "Rebuild the agent"):
                workbench.desktop(other, None, False, sdk=clients, view="agents")
            self.assertFalse(other.exists())
            self.assertEqual(build.call_count, len(workbench.CLIENTS))

    def test_clients_disagreeing_on_shared_code_or_missing_entry_are_refused(self):
        sdk = self.root / "clients"
        bindings = {"codebase": sdk / "one", "compiler": sdk / "two"}
        for component, path in bindings.items():
            for name in (component, "client"):
                directory = path / name
                directory.mkdir(parents=True)
                modules = ["memory.js", "live.js"] if name == "client" else ["entries.js"]
                for module in modules:
                    (directory / module).write_text("// " + component)
                (directory / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
        with self.assertRaisesRegex(ValueError, "did not agree"):
            workbench.public_files(bindings)
        (sdk / "two/compiler/modules.json").write_text(json.dumps(["modules.json"]))
        with self.assertRaisesRegex(ValueError, "inventory"):
            workbench.public_files(bindings)

    def test_bundle_requires_an_empty_destination_outside_the_checkout(self):
        with patch.object(workbench, "generate") as generate:
            with self.assertRaises(FileExistsError):
                workbench.desktop(self.root, self.root, False)
            with self.assertRaises(ValueError):
                workbench.desktop(owner.ROOT / "bundle", self.root, False)
            generate.assert_not_called()

    def test_setup_resumes_from_a_reviewed_desktop_without_rebuilding_it(self):
        state = self.root / "private"
        owner.prepare(state, dev=True)
        args = owner.operator().parse_args(["setup", "--through", "desktop", "--dev",
                                            "--url", "ws://localhost:5000/hirsel"])
        client = Mock()
        name = workbench.hub.name("dev-desktop")
        source = workbench.hub.template("a" * 64)
        reach = {"base": self.places["desktop"] + "/hirsel", "place": {"text": "ui"}}
        live = {"tag": "Some", "value": {"key": name, "reach": reach}}
        current = {"active": True, "child": live, "activation": workbench.hub.some(17)}
        workbench.save(state / "dev-desktop.json", dict(current, url=args.url, key=name, template=source))
        services = {"services": ["agent", "compiler", "accounts"]}
        client.call.side_effect = [services, current, services, dict(current, active=False), {"services": []}]
        with (patch.object(workbench, "bridge", return_value=nullcontext(client)),
              patch.object(workbench, "desktop") as build, patch("builtins.print")):
            workbench.setup(state, args)
            with self.assertRaisesRegex(ValueError, "no longer active"):
                workbench.setup(state, args)
            with self.assertRaisesRegex(ValueError, "does not have"):
                workbench.setup(state, args)
            args.bundle = [str(self.root / "sdk"), "0" * 64]
            with self.assertRaisesRegex(ValueError, "already installed"):
                workbench.setup(state, args)
            build.assert_not_called()
        self.assertFalse((state / "dev.json").exists())
        self.assertEqual([c.args[0] for c in client.call.call_args_list],
                         ["main/list_apps", "main/reconcile"] * 2 + ["main/list_apps"])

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
        for label, place in [("agent", "manager"), ("compiler", "analysis/place"), ("accounts", "accounts/place")]:
            keys = owner.encoded(owner.jwks(owner.issuer(state, label)))
            trust = (deployed / place / "trust.hirsel").read_text()
            self.assertIn(keys, trust)
            if label == "agent":
                self.assertIn("places.seed_bytes(browser)", (deployed / "manager/main.hirsel").read_text())
                self.assertIn("trust.services", (deployed / "manager/main.hirsel").read_text())
            else:
                self.assertIn("places.seed_bytes(seed)", trust)
                self.assertIn(owner.encoded(owner.jwks(owner.issuer(state, "session"))), trust)
            self.assertNotIn((state / f"{label}.key").read_bytes(), trust.encode())
        self.assertEqual(owner.prepare(state, dev=True), deployed)
        with_viewer = (deployed / "accounts/place/hirsel.hcfg").read_text()
        self.assertIn('function: Some("offline")', with_viewer)
        self.assertNotIn("Secret(", with_viewer)
        self.assertNotIn("Net(", with_viewer)
        self.assertFalse(distribution.provider_enabled(deployed))
        manifest = deployed / "accounts/place/hirsel.hcfg"
        manifest.write_bytes((owner.ROOT / "accounts/place/hirsel.hcfg").read_bytes())
        with self.assertRaisesRegex(ValueError, "Review Accounts"):
            owner.prepare(state, dev=True)
        owner.prepare(state, dev=True, openrouter=True)
        self.assertTrue(distribution.provider_enabled(deployed))
        self.assertIn('Sealed("accounts_openrouter")', (deployed / "accounts/place/hirsel.hcfg").read_text())
        self.assertEqual(owner.prepare(state, dev=True), deployed)
        self.assertTrue(distribution.provider_enabled(deployed))
        owner.prepare(state, dev=True, openrouter=False)
        self.assertFalse(distribution.provider_enabled(deployed))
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
        self.assertNotIn("access", profile["compiler"])
        self.assertNotIn("agent", profile)
        alone = dict(places)
        del alone["agent"]
        self.assertNotIn("access", workbench.sign_in(self.root, alone)["compiler"])
        self.assertNotIn("compiler", workbench.sign_in(self.root, places, reader=True))
        with self.assertRaises(ValueError):
            workbench.sign_in(self.root, dict(places, compiler=places["agent"]))

    def test_service_receipt_rejects_rebirth_and_changed_desktop(self):
        from unittest.mock import Mock
        service = Mock()
        url = "ws://localhost:3000/hirsel"
        ui = "http://ui.localhost:3000"
        reach = {"base": "http://agent.localhost:3000/hirsel", "place": {"text": "agent"}}
        live = {"tag": "Some", "value": {"reach": reach}}
        service.call.side_effect = [
            {"tag": "None"}, {"tag": "Created", "value": reach}, live, live, live,
            {"tag": "Some", "value": {"reach": dict(reach, place={"text": "second"})}},
        ]
        for _ in range(2):
            self.assertEqual(workbench.provision(service, self.root, url, "agent", ui), "http://agent.localhost:3000")
        self.assertEqual(service.call.call_args_list[1].kwargs["seed"], ui.encode().hex())
        for changed in ("http://other.localhost:3000", ui):
            with self.assertRaises(ValueError):
                workbench.provision(service, self.root, url, "agent", changed)
        self.assertEqual(sum(call.args == ("main/provision",) for call in service.call.call_args_list), 1)

    def test_setup_resumes_only_the_reviewed_activation_and_issued_origin(self):
        hub = workbench.hub
        url = "ws://localhost:5000/hirsel"
        key = hub.name("dev-desktop")
        template = hub.template("a" * 64)
        reach = {"base": self.places["desktop"] + "/hirsel", "place": {"text": "ui"}}
        live = hub.some({"key": key, "reach": reach})
        receipt = {"url": url, "key": key, "active": True, "child": live,
                   "template": template, "activation": hub.some(17), "revision": "old"}
        record = self.root / "dev-desktop.json"
        workbench.save(record, receipt)
        session = Mock()
        now = {"active": True, "child": live, "activation": hub.some(17), "revision": "restarted"}
        def installed():
            return workbench.install(session, self.root, url, "dev-desktop", None, ".", [], None)
        session.call.return_value = now
        self.assertEqual(installed(), self.places["desktop"])
        moved = dict(reach, base="http://ui.localhost:4001/hirsel")
        changed = dict(reach, place={"text": "other"}, base="http://other.localhost:4000/hirsel")
        for update in ({"activation": hub.some(19)}, {"activation": hub.NONE},
                       {"child": hub.some({"key": key, "reach": moved})},
                       {"child": hub.some({"key": key, "reach": changed})}, {"child": hub.NONE}):
            session.call.return_value = dict(now, **update)
            with self.subTest(update=update), self.assertRaises(ValueError):
                installed()
        self.assertEqual(json.loads(record.read_text()), receipt)
        session.call.return_value = now
        for stale in (dict(receipt, activation=hub.NONE), dict(receipt, active=False)):
            workbench.save(record, stale, replace=True)
            with self.subTest(receipt=stale), self.assertRaises(ValueError):
                installed()
        self.assertTrue(all(call.args == ("main/reconcile",) for call in session.call.call_args_list))
