from pathlib import Path
import base64
import json
import os
import sys
import tempfile
import unittest
from contextlib import nullcontext
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import owner
import bundle
import distribution
import workbench


def claims(token):
    return json.loads(base64.urlsafe_b64decode(token.split(".")[1] + "==="))


def entries_module(*identities):
    rows = ",\n".join(
        "{identity:Uint8Array.from([" + ",".join(str(b) for b in entry.encode("utf-8")) + "])}"
        for entry in identities
    )
    return f"export const want = [\n{rows}\n];\n".encode("utf-8")


def sample_app(root, name="sample", *, package="place", view=True, title=None, subject=None,
               entry="\u0003local/sample@1/x", key="small", action="paint", tool="app_sample_paint_small"):
    """A reviewed app source shaped like Mosaic, with escapes the staged literal must carry."""
    app_dir = root / name
    (app_dir / package).mkdir(parents=True)
    (app_dir / "hirsel.hcfg").write_text(f'pkg_v1.Workspace(members: ["{package}"])\n')
    (app_dir / "hirsel.lock").write_text("lock\n")
    (app_dir / package / "hirsel.hcfg").write_text(f'pkg_v1.Package(name: "local/{name}", version: "1.0.0")\n')
    (app_dir / package / "trust.hirsel").write_text(
        'pub const ISSUER_JWKS: String = "{\\"keys\\":[]}"\n'
        'pub const SESSION_JWKS: String = "{\\"keys\\":[]}"\n\n'
        'pub fn trusted_origins() -> List[String] {\n'
        '    list.new()\n'
        '}\n'
    )
    if view:
        web = app_dir / "web"
        web.mkdir()
        (web / "index.html").write_text(f'<!doctype html><html lang="en" data-app="{name}"><title>{title or name}</title></html>\n')
        (web / "entry.js").write_text('import {start} from "./bindings/start.js";\n')
    manifest = {
        "app": name, "entry": entry, "permissions": [{
            "key": key, "action": action, "name": "Paint “few”", "description": 'Quote " and \\(x)',
            "tool": tool, "input": {"type": "object"}}],
    }
    if package != "place":
        manifest["package"] = package
    if title is not None:
        manifest["title"] = title
    if subject is not None:
        manifest["subject"] = subject
    (app_dir / "agent-tools.json").write_text(json.dumps(manifest, ensure_ascii=False))
    return app_dir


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

    def test_default_desktop_uses_dev_assets(self):
        main = (owner.ROOT / "dev/desktop/main.hirsel").read_text()
        self.assertIn('pub const VIEW_ASSETS: String = ""\n', main)

    def test_isolated_endpoints(self):
        for invalid in ("http://example.org", "https://x/release", "file:///dir", "https://a@b", "https://x?auth"):
            with self.subTest(origin=invalid), self.assertRaises(ValueError):
                workbench.browser_origin(invalid)
        self.assertEqual(workbench.wire("https://x/"), "wss://x/hirsel")
        self.assertEqual(workbench.wire("http://x.localhost:84"), "ws://x.localhost:84/hirsel")
        with self.assertRaises(ValueError):
            workbench.sign_in(self.root, {**self.places, "codebase": self.places["desktop"]}, view="dev")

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
        info = workbench.sign_in(self.root, self.places, view="dev")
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
        reader = workbench.sign_in(self.root, self.places, view="dev", reader=True)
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
            component = package.name
            for path, modules in ((package, ["entries.js"]), (package.parent / "client", ["live.js", "memory.js"])):
                path.mkdir(parents=True)
                (path / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
                for module in modules:
                    if module == "entries.js" and component not in workbench.CORE_CLIENTS:
                        (path / module).write_bytes(entries_module(distribution.app_spec(component)["entry"]))
                    else:
                        (path / module).write_bytes(b"// original " + module.encode())

        clients, dest = self.root / "clients", self.root / "bundle"
        all_clients = workbench.client_names()
        all_views = workbench.view_names()
        with patch.object(workbench, "compiler_digest", return_value="compiler") as compiler, \
                patch.object(workbench.subprocess, "run", side_effect=generate) as build:
            for c in all_clients:
                workbench.prepare_client(c, clients, self.root)
            with self.assertRaises(FileExistsError):
                workbench.prepare_client("agent", clients, self.root)
            workbench.desktop(dest, None, True, sdk=clients)
            self.assertEqual(build.call_count, len(all_clients))
            self.assertFalse((dest / "sdk/agent").exists())
            self.assertNotIn("bindings/start.js", bundle.files_below(dest))
            self.assertNotIn("bindings/view.js", bundle.files_below(dest))
            for view in all_views:
                release = self.root / view
                workbench.desktop(release, None, False, sdk=clients, view=view)
                expected = workbench.components_for(view, False)
                self.assertEqual(set(p.name for p in (release / "sdk").iterdir()) if (release / "sdk").exists() else set(),
                                 (set(expected) | {"client"}) if expected else set())
                released_files = bundle.files_below(release)
                self.assertNotIn("bindings/codebase.js", released_files)
                if expected:
                    self.assertIn("bindings/view.js", released_files)
                else:
                    self.assertNotIn("bindings/view.js", released_files)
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
            self.assertEqual(build.call_count, len(all_clients))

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
        owner.prepare(state, agents=True, dev=True)
        args = owner.operator().parse_args(["setup", "--through", "desktop", "--url", "ws://localhost:5000/hirsel"])
        client = Mock()
        views = {}
        for key, origin in (("accounts", self.places["accountsView"]), ("agents", self.places["agentsView"]),
                            ("dev-desktop", self.places["desktop"])):
            name = workbench.hub.name(key)
            reach = {"base": origin + "/hirsel", "place": {"text": urlsplit(origin).hostname.split(".")[0]}}
            views[key] = {"active": True, "child": {"tag": "Some", "value": {"key": name, "reach": reach}},
                          "activation": workbench.hub.some(17)}
            workbench.save(state / (key + ".json"),
                           dict(views[key], url=args.url, key=name, template=workbench.hub.template("a" * 64)))
        services = {"services": ["agent", "compiler", "accounts"]}
        resumed = [views["accounts"], views["agents"], views["dev-desktop"]]
        client.call.side_effect = [services, *resumed, services, *resumed[:2], dict(resumed[2], active=False),
                                   {"services": ["agent", "accounts"]}]
        with (patch.object(workbench, "bridge", return_value=nullcontext(client)),
              patch.object(workbench, "desktop") as build, patch("builtins.print")):
            workbench.setup(state, args)
            with self.assertRaisesRegex(ValueError, "no longer active"):
                workbench.setup(state, args)
            with self.assertRaisesRegex(ValueError, "does not run the prepared"):
                workbench.setup(state, args)
            args.bundle = [str(self.root / "sdk"), "0" * 64]
            with self.assertRaisesRegex(ValueError, "already installed"):
                workbench.setup(state, args)
            build.assert_not_called()
        self.assertFalse((state / "dev.json").exists())
        self.assertEqual([c.args[0] for c in client.call.call_args_list],
                         (["main/list_apps"] + ["main/reconcile"] * 3) * 2 + ["main/list_apps"])

    def test_agents_setup_installs_no_dev_and_pins_only_selected_apps(self):
        state = self.root / "private"
        apps_root = self.root / "apps"
        apps_root.mkdir()
        tools = sample_app(apps_root, subject="artist")
        with patch.object(distribution, "APPS_ROOT", apps_root):
            owner.prepare(state, agents=True)
            args = owner.operator().parse_args(["setup", "--url", "ws://localhost:5000/hirsel"])
            views = {"accounts": self.places["accountsView"], "agents": self.places["agentsView"],
                     "sample": "http://view.localhost:5000"}
            place = {"base": "http://c9.localhost:5000/hirsel", "place": {"text": "c9"}}
            hub_state = {"services": ["agent", "accounts"]}

            def run(state, args, services=hub_state):
                client = Mock()
                client.call.return_value = services
                provisioned = {"accounts": self.places["accounts"], "agent": self.places["agent"]}
                with (patch.object(workbench, "bridge", return_value=nullcontext(client)),
                      patch.object(workbench, "install_view", side_effect=lambda s, st, u, k, *a: views[k]) as view,
                      patch.object(workbench, "install_app", return_value=place) as app,
                      patch.object(workbench, "provision", side_effect=lambda s, st, u, n, ui, links=None:
                                   provisioned[n]) as service,
                      patch.object(workbench, "install_libraries") as libraries, patch("builtins.print")):
                    workbench.setup(state, args)
                return view, app, service, libraries

            view, app, service, libraries = run(state, args)
            self.assertEqual([c.args[3] for c in view.call_args_list], ["accounts", "agents"])
            app.assert_not_called()
            libraries.assert_not_called()
            self.assertFalse((state / "sample.key").exists())
            self.assertEqual([c.args[3] for c in service.call_args_list], ["accounts", "agent"])
            routes = service.call_args_list[1].kwargs["links"]
            self.assertEqual(routes, {"origin": self.places["agentsView"], "accounts": "wss://accounts.example.org/hirsel",
                                      "project": None, "apps": []})
            installed = json.loads((state / "dev.json").read_text())
            self.assertFalse({"desktop", "codebase", "compiler", "project"} & installed.keys())
            self.assertNotIn("project", workbench.sign_in(state, installed, view="agents"))
            with self.assertRaisesRegex(ValueError, "desktop"):
                workbench.sign_in(state, installed, view="dev")
            for refused in (["--through", "codebase"], ["--bundle", str(self.root), "0" * 64],
                            ["--through", "sample"], ["--app-bundle", "sample", str(self.root), "0" * 64]):
                with self.subTest(args=refused), self.assertRaises(ValueError):
                    run(state, owner.operator().parse_args(["setup", "--url", args.url, *refused]))
            with self.assertRaisesRegex(ValueError, "does not run the prepared"):
                run(state, args, {"services": ["agent", "compiler", "accounts"]})

            owner.prepare(state, agents=True, apps=["sample"])
            owner.issuer(state, "sample", create=True)
            view, app, service, _ = run(state, args)
            self.assertEqual([c.args[3] for c in view.call_args_list], ["accounts", "agents", "sample"])
            self.assertEqual(app.call_args.args[3:5], ("sample", views["sample"]))
            self.assertEqual(service.call_args_list[1].kwargs["links"]["apps"],
                             [{"app": "sample", "birth": "c9", "url": "ws://c9.localhost:5000/hirsel"}])
            profile = workbench.sign_in(state, json.loads((state / "dev.json").read_text()), view="sample")
            self.assertEqual(profile["browser"], views["sample"])
            self.assertEqual((claims(profile["sample"]["token"])["aud"], claims(profile["sample"]["token"])["sub"]),
                             ("sample", "artist"))
            self.assertEqual(profile["sample"]["url"], "ws://c9.localhost:5000/hirsel")

            manifest = tools / "agent-tools.json"
            changed = json.loads(manifest.read_text())
            changed["permissions"][0]["description"] = "Paint the whole board"
            manifest.write_text(json.dumps(changed))
            with patch.object(workbench, "bridge") as bridge, self.assertRaisesRegex(ValueError, "Prepare again"):
                workbench.setup(state, args)
            bridge.assert_not_called()

    def test_reviewed_tools_stage_exactly_into_the_manager(self):
        apps_root = self.root / "apps"
        apps_root.mkdir()
        tools = sample_app(apps_root)
        data = json.loads((tools / "agent-tools.json").read_text())
        with patch.object(distribution, "APPS_ROOT", apps_root):
            self.assertIn(b'APP_MANIFESTS: String = "[]"\n', distribution.distribution()["manager/trust.hirsel"])
            staged = distribution.distribution(apps=["sample"])["manager/trust.hirsel"]
            expected = ('pub const APP_MANIFESTS: String = "[{\\"app\\":\\"sample\\",\\"entry\\":'
                        '\\"\\\\u0003local/sample@1/x\\",\\"key\\":\\"small\\",\\"action\\":\\"paint\\",'
                        '\\"name\\":\\"Paint “few”\\",\\"description\\":\\"Quote \\\\\\" and \\\\\\\\(x)\\",'
                        '\\"tool\\":\\"app_sample_paint_small\\",\\"input\\":'
                        '\\"{\\\\\\"type\\\\\\":\\\\\\"object\\\\\\"}\\"}]"\n')
            self.assertEqual([line for line in staged.decode().splitlines(True) if "const APP_MANIFESTS" in line],
                             [expected])
            invalid = [("app", "other"), ("entry", ""), ("extra", 1), ("package", "../os"),
                       ("title", 'Bad "Quote"'), ("title", "   "), ("subject", "bad subject")]
            permission = [("tool", "sample_paint"), ("key", "a b"), ("action", "x" * 65), ("input", {"type": "array"}),
                          ("input", '{"type":"object"}'), ("name", " "), ("extra", "x")]
            cases = [dict(data, **{k: v}) for k, v in invalid]
            cases += [dict(data, permissions=[dict(data["permissions"][0], **{k: v})]) for k, v in permission]
            cases += [dict(data, permissions=data["permissions"] * 2),
                      dict(data, permissions=[dict(data["permissions"][0], key=f"k{i}", tool=f"app_t{i}")
                                              for i in range(33)]),
                      dict(data, permissions=[dict(data["permissions"][0], description="x" * 33000)])]
            for case in cases:
                (tools / "agent-tools.json").write_text(json.dumps(case))
                with self.subTest(case=case), self.assertRaises(ValueError):
                    distribution.distribution(apps=["sample"])
            (tools / "agent-tools.json").write_text(json.dumps(data))
            state = self.root / "chosen"
            owner.prepare(state, agents=True)
            (tools / "agent-tools.json").write_text(json.dumps(cases[0]))
            with self.assertRaises(ValueError):
                owner.prepare(state, agents=True, apps=["sample"])
            self.assertEqual(distribution.selection(state)["apps"], [])
            with self.assertRaises(ValueError):
                distribution.choose(state, apps=["unknown"])
            with self.assertRaises(ValueError):
                distribution.choose(state, apps=["mosaic"])

    def test_distinct_second_opt_in_app_and_native_app_flow_without_operator_edits(self):
        apps_root = self.root / "apps"
        apps_root.mkdir()
        notes = sample_app(apps_root, "notes", package="service", title="Field Notes", subject="writer",
                           entry="\u0003local%2Fnotes@1/notes/agent_action", key="notes_read",
                           action="list", tool="app_notes_list")
        ledger = sample_app(apps_root, "ledger", view=False, entry="\u0003local%2Fledger@1/ledger/agent_action",
                            key="ledger_read", action="balance", tool="app_ledger_balance")
        sample_app(apps_root, "agents")
        linked = apps_root / "linked"
        linked.symlink_to(notes, target_is_directory=True)
        bad_manifest = apps_root / "badlink"
        bad_manifest.mkdir()
        (bad_manifest / "agent-tools.json").symlink_to(notes / "agent-tools.json")

        with patch.object(distribution, "APPS_ROOT", apps_root):
            self.assertEqual(distribution.discover_apps(), ("ledger", "notes"))
            self.assertEqual(workbench.client_names(), (*workbench.CORE_CLIENTS, "ledger", "notes"))
            self.assertEqual(workbench.view_names(), (*workbench.CORE_VIEW_CLIENTS, "notes"))
            self.assertEqual(workbench.view_title("notes"), "Field Notes")
            with self.assertRaisesRegex(ValueError, "no browser view"):
                workbench.view_title("ledger")
            cli = owner.operator()
            cli.parse_args(["prepare", "--agents", "--apps", "notes", "ledger"])
            cli.parse_args(["sdk", "notes", "--out", str(self.root / "s")])
            cli.parse_args(["sdk", "ledger", "--out", str(self.root / "s")])
            cli.parse_args(["bundle", "--view", "notes", "--out", str(self.root / "b")])
            cli.parse_args(["bundle", "--view", "loops", "--out", str(self.root / "b")])
            cli.parse_args(["connect", "--view", "notes"])
            for refused in (["prepare", "--agents", "--apps", "mosaic"],
                            ["prepare", "--agents", "--apps", "agents"],
                            ["prepare", "--agents", "--apps", "linked"],
                            ["prepare", "--agents", "--apps", "badlink"],
                            ["bundle", "--view", "ledger", "--out", str(self.root / "b")],
                            ["connect", "--view", "ledger"],
                            ["connect", "--view", "loops"]):
                with self.subTest(argv=refused), patch("sys.stderr"), self.assertRaises(SystemExit) as exc:
                    cli.parse_args(refused)
                self.assertEqual(exc.exception.code, 2)

            def fake_sdk(cmd, **kwargs):
                package = Path(cmd[cmd.index("--output") + 1])
                comp = package.name
                for path, modules in ((package, ["entries.js"]), (package.parent / "client", ["live.js", "memory.js"])):
                    path.mkdir(parents=True)
                    (path / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
                    for module in modules:
                        if module == "entries.js" and comp not in workbench.CORE_CLIENTS:
                            (path / module).write_bytes(entries_module(distribution.app_spec(comp)["entry"]))
                        else:
                            (path / module).write_bytes(b"// " + module.encode())

            clients = self.root / "clients"
            with patch.object(workbench, "compiler_digest", return_value="c1"), \
                    patch.object(workbench.subprocess, "run", side_effect=fake_sdk):
                workbench.prepare_client("notes", clients, self.root)
                workbench.prepare_client("ledger", clients, self.root)
                bundle_dir = self.root / "notes-bundle"
                workbench.desktop(bundle_dir, None, False, sdk=clients, view="notes")
                workbench.reviewed_desktop(self.root / "notes-frozen", bundle_dir,
                                           workbench.desktop_digest(bundle_dir), False, view="notes")
                with self.assertRaisesRegex(ValueError, "no browser view"):
                    workbench.desktop(self.root / "ledger-bundle", None, False, sdk=clients, view="ledger")

            def wrong_entry_sdk(cmd, **kwargs):
                package = Path(cmd[cmd.index("--output") + 1])
                for path, modules in ((package, ["entries.js"]), (package.parent / "client", ["live.js", "memory.js"])):
                    path.mkdir(parents=True)
                    (path / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
                    for module in modules:
                        body = entries_module("\u0003local%2Fnotes@1/notes/other") if module == "entries.js" else b"// ok"
                        (path / module).write_bytes(body)

            with patch.object(workbench, "compiler_digest", return_value="c1"), \
                    patch.object(workbench.subprocess, "run", side_effect=wrong_entry_sdk), \
                    self.assertRaisesRegex(ValueError, "not exported by its Place SDK"):
                workbench.prepare_client("notes", self.root / "bad-clients", self.root)

            state = self.root / "private-apps"
            owner.prepare(state, agents=True, dev=True, apps=["notes", "ledger"])
            args = cli.parse_args(["setup", "--url", "ws://localhost:5000/hirsel"])
            client = Mock()
            client.call.return_value = {"services": ["agent", "accounts", "compiler"]}
            views = {"accounts": self.places["accountsView"], "agents": self.places["agentsView"],
                     "dev-desktop": self.places["desktop"], "notes": "http://notes-ui.localhost:5000"}
            reaches = {
                "dev-codebase": {"base": "http://cb.localhost:5000/hirsel", "place": {"text": "cb"}},
                "notes-place": {"base": "http://n1.localhost:5000/hirsel", "place": {"text": "n1"}},
                "ledger-place": {"base": "http://l1.localhost:5000/hirsel", "place": {"text": "l1"}},
            }
            staged_trust = {}
            def fake_install(s, st, u, key, ws, pkg, dirs, store):
                if key in ("notes-place", "ledger-place"):
                    staged_trust[key] = (ws / pkg / "trust.hirsel").read_text()
                return reaches[key]
            provisioned = {"accounts": self.places["accounts"], "compiler": "http://comp.localhost:5000",
                           "agent": self.places["agent"]}
            with (patch.object(workbench, "bridge", return_value=nullcontext(client)),
                  patch.object(workbench, "install_view", side_effect=lambda s, st, u, k, *a: views[k]) as iv,
                  patch.object(workbench, "install", side_effect=fake_install),
                  patch.object(workbench, "provision", side_effect=lambda s, st, u, n, ui, links=None:
                               provisioned[n]) as prov,
                  patch.object(workbench, "install_libraries") as libs,
                  patch.object(workbench, "ensure_main_target") as main_target,
                  patch.object(workbench.subprocess, "run", side_effect=fake_sdk),
                  patch("builtins.print")):
                workbench.setup(state, args)
            self.assertEqual([c.args[3] for c in iv.call_args_list], ["accounts", "agents", "dev-desktop", "notes"])
            self.assertIn('["http://notes-ui.localhost:5000"]', staged_trust["notes-place"])
            self.assertIn("list.new()", staged_trust["ledger-place"])
            self.assertIn(owner.encoded(owner.jwks(owner.issuer(state, "session"))), staged_trust["ledger-place"])
            self.assertIn(notes, libs.call_args.args[3])
            self.assertIn(ledger, libs.call_args.args[3])
            main_target.assert_called_once()
            routes = prov.call_args_list[2].kwargs["links"]
            self.assertEqual(routes["apps"], [
                {"app": "ledger", "birth": "l1", "url": "ws://l1.localhost:5000/hirsel"},
                {"app": "notes", "birth": "n1", "url": "ws://n1.localhost:5000/hirsel"},
            ])
            installed = json.loads((state / "dev.json").read_text())
            self.assertNotIn("ledgerView", installed)
            notes_profile = workbench.sign_in(state, installed, view="notes")
            self.assertEqual(claims(notes_profile["notes"]["token"])["sub"], "writer")
            with self.assertRaisesRegex(ValueError, "no browser view"):
                workbench.sign_in(state, installed, view="ledger")
            with self.assertRaisesRegex(ValueError, "no browser view"):
                workbench.setup(state, cli.parse_args(
                    ["setup", "--url", args.url, "--app-bundle", "ledger", str(self.root), "0" * 64]))

    def test_plain_hub_setup_installs_dev_desktop_and_codebase_without_services(self):
        state = self.root / "plain"
        owner.prepare(state)
        cli = owner.operator()
        args = cli.parse_args(["setup", "--url", "ws://localhost:5000/hirsel", "--project", "Solo"])
        client = Mock()
        client.call.return_value = {"services": []}
        cb_reach = {"base": "http://cb.localhost:5000/hirsel", "place": {"text": "cb"}}
        staged = {}
        def fake_install(s, st, u, key, ws, pkg, dirs, store):
            staged[key] = (ws / pkg / "trust.hirsel").read_text()
            return cb_reach
        with (patch.object(workbench, "bridge", return_value=nullcontext(client)),
              patch.object(workbench, "install_view", return_value=self.places["desktop"]) as iv,
              patch.object(workbench, "install", side_effect=fake_install),
              patch.object(workbench, "provision") as prov,
              patch.object(workbench, "install_libraries") as libs,
              patch.object(workbench, "ensure_main_target") as main_target,
              patch("builtins.print")):
            workbench.setup(state, args)
        iv.assert_called_once()
        self.assertEqual(iv.call_args.args[3:5], ("dev-desktop", "dev"))
        self.assertFalse(iv.call_args.args[7])
        self.assertIn('SESSION_JWKS: String = ""', staged["dev-codebase"])
        prov.assert_not_called()
        libs.assert_not_called()
        main_target.assert_called_once()
        for label in ("agent", "accounts", "compiler", "session"):
            self.assertFalse((state / f"{label}.key").exists())
        installed = json.loads((state / "dev.json").read_text())
        self.assertEqual(installed, {"desktop": self.places["desktop"], "codebase": "http://cb.localhost:5000",
                                     "project": "Solo"})
        dev_profile = workbench.sign_in(state, installed, view="dev")
        self.assertEqual(claims(dev_profile["codebase"]["token"])["sub"], "owner")
        self.assertNotIn("compiler", dev_profile)
        self.assertNotIn("agentsView", dev_profile)
        reader = workbench.sign_in(state, installed, view="dev", reader=True)
        self.assertEqual(claims(reader["codebase"]["token"])["sub"], "reader:dev")
        for view in ("agents", "accounts"):
            with self.subTest(view=view), self.assertRaises(ValueError):
                workbench.sign_in(state, installed, view=view)
        for refused in (["--through", "agents"], ["--through", "accounts"],
                        ["--agents-bundle", str(self.root), "0" * 64],
                        ["--accounts-bundle", str(self.root), "0" * 64]):
            with self.subTest(args=refused), self.assertRaises(ValueError):
                workbench.setup(state, cli.parse_args(["setup", "--url", args.url, *refused]))
        client.call.return_value = {"services": ["agent", "accounts"]}
        with patch.object(workbench, "bridge", return_value=nullcontext(client)), \
                self.assertRaisesRegex(ValueError, "runs services"):
            workbench.setup(state, args)
        owner.prepare(state, agents=True)
        with self.assertRaisesRegex(ValueError, "separate state directories"):
            workbench.setup(state, args)
        with self.assertRaisesRegex(ValueError, "Prepare the Hub"):
            workbench.setup(self.root / "empty-state", args)

    def test_app_place_trusts_only_its_owner_view_and_agent_sessions(self):
        source = (owner.ROOT / "mosaic/place/trust.hirsel").read_bytes()
        empty = json.dumps('{"keys":[]}')
        for name in ("ISSUER_JWKS", "SESSION_JWKS"):
            self.assertIn(f'pub const {name}: String = {empty}\n', source.decode())
        keys = {name: owner.issuer(self.root, name, create=True) for name in ("mosaic", "session")}
        staged = workbench.app_trust(source, keys["mosaic"], keys["session"], "http://view.localhost:4000").decode()
        self.assertIn(f'pub const ISSUER_JWKS: String = {owner.encoded(owner.jwks(keys["mosaic"]))}\n', staged)
        self.assertIn(f'pub const SESSION_JWKS: String = {owner.encoded(owner.jwks(keys["session"]))}\n', staged)
        self.assertIn('    ["http://view.localhost:4000"]\n', staged)
        self.assertNotIn("list.new()", staged)
        for name in ("mosaic", "session"):
            self.assertNotIn((self.root / f"{name}.key").read_bytes(), staged.encode())
        for broken in (source.replace(b"SESSION_JWKS", b"SESSIONS"), source.replace(b"list.new()", b"[]")):
            with self.assertRaises(ValueError):
                workbench.app_trust(broken, keys["mosaic"], keys["session"], "http://view.localhost:4000")
        with self.assertRaises(ValueError):
            workbench.app_trust(source, keys["mosaic"], keys["session"], "http://view.localhost:4000/path")

    def test_pinned_distribution(self):
        import distribution
        state = self.root / "host"
        deployed = owner.prepare(state, agents=True, dev=True)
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
        self.assertEqual(owner.prepare(state, agents=True), deployed)
        with_viewer = (deployed / "accounts/place/hirsel.hcfg").read_text()
        self.assertIn('function: Some("offline")', with_viewer)
        self.assertNotIn("Secret(", with_viewer)
        self.assertNotIn("Net(", with_viewer)
        self.assertFalse(distribution.provider_enabled(state))
        manifest = deployed / "accounts/place/hirsel.hcfg"
        manifest.write_bytes((owner.ROOT / "accounts/place/hirsel.hcfg").read_bytes())
        with self.assertRaisesRegex(ValueError, "Review Accounts"):
            owner.prepare(state, agents=True)
        owner.prepare(state, agents=True, openrouter=True)
        self.assertTrue(distribution.provider_enabled(state))
        self.assertIn('Sealed("accounts_openrouter")', (deployed / "accounts/place/hirsel.hcfg").read_text())
        self.assertEqual(owner.prepare(state, agents=True), deployed)
        self.assertTrue(distribution.provider_enabled(state))
        owner.prepare(state, agents=True, openrouter=False)
        self.assertFalse(distribution.provider_enabled(state))
        with self.assertRaises(ValueError):
            (deployed / "extra.hirsel").write_text("extra")
            owner.prepare(state, agents=True)
        ordinary = owner.prepare(state)
        self.assertFalse((ordinary / "session").exists())
        self.assertIn("list.new()", (ordinary / "hub/boot.hirsel").read_text())

    def test_compiler_is_not_a_reader_operation(self):
        owner.issuer(self.root, "compiler", create=True)
        places = dict(self.places, compiler="http://compiler.localhost:4000")
        profile = workbench.sign_in(self.root, places, view="dev")
        self.assertEqual(claims(profile["compiler"]["token"])["aud"], "compiler")
        self.assertEqual(claims(profile["compiler"]["token"])["sub"], "dev")
        self.assertNotIn("access", profile["compiler"])
        self.assertNotIn("agent", profile)
        alone = dict(places)
        del alone["agent"]
        self.assertNotIn("access", workbench.sign_in(self.root, alone, view="dev")["compiler"])
        self.assertNotIn("compiler", workbench.sign_in(self.root, places, view="dev", reader=True))
        with self.assertRaises(ValueError):
            workbench.sign_in(self.root, dict(places, compiler=places["agent"]), view="dev")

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
        self.assertEqual(workbench.reach_origin(installed()), self.places["desktop"])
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

    def test_reusable_app_view_registration_and_staged_asset_allowlist(self):
        import subprocess
        apps_root = self.root / "apps"
        apps_root.mkdir()
        notes = sample_app(apps_root, "field-notes", package="service", title="Field Notes", subject="writer",
                           entry="\u0003local%2Ffield-notes@1/notes/agent_action", key="notes_read",
                           action="list", tool="app_notes_list")
        (notes / "web/notes.js").write_text("export const ok = true;\n")
        (notes / "web/notes.css").write_text("body { color: inherit; }\n")
        (notes / "web/logo.svg").write_text("<svg/>\n")
        (notes / "web/README.md").write_text("ignored\n")
        (notes / "web/sub").mkdir()
        (notes / "web/sub/extra.js").write_text("// ignored\n")

        def fake_sdk(cmd, **kwargs):
            package = Path(cmd[cmd.index("--output") + 1])
            comp = package.name
            for path, modules in ((package, ["entries.js"]), (package.parent / "client", ["live.js", "memory.js"])):
                path.mkdir(parents=True)
                (path / "modules.json").write_text(json.dumps(modules + ["modules.json"]))
                for module in modules:
                    if module == "entries.js" and comp not in workbench.CORE_CLIENTS:
                        (path / module).write_bytes(entries_module(distribution.app_spec(comp)["entry"]))
                    else:
                        (path / module).write_bytes(b"export const marker = 1;\n")

        with patch.object(distribution, "APPS_ROOT", apps_root):
            clients = self.root / "clients"
            with patch.object(workbench, "compiler_digest", return_value="c1"), \
                    patch.object(workbench.subprocess, "run", side_effect=fake_sdk):
                workbench.prepare_client("field-notes", clients, self.root)
                bundle_dir = self.root / "field-notes-bundle"
                workbench.desktop(bundle_dir, None, False, sdk=clients, view="field-notes")

            bundled = bundle.files_below(bundle_dir)
            self.assertIn("notes.js", bundled)
            self.assertIn("notes.css", bundled)
            self.assertIn("logo.svg", bundled)
            self.assertIn("bindings/view.js", bundled)
            self.assertNotIn("README.md", bundled)
            self.assertNotIn("sub/extra.js", bundled)

            # Tampering with bindings/view.js is rejected by reviewed_desktop even with a matching digest.
            tampered = self.root / "tampered-bundle"
            bundle.write_sources(tampered, bundled | {
                "bindings/view.js": bundled["bindings/view.js"].replace(b'"writer"', b'"owner"'),
            })
            with self.assertRaisesRegex(ValueError, "inventory"):
                workbench.reviewed_desktop(self.root / "tampered-out", tampered,
                                           workbench.desktop_digest(tampered), False, view="field-notes")

            # Stage dev/desktop with exact title and asset allowlist for this app.
            staged = workbench.stage_view_program(owner.ROOT / "dev/desktop", self.root / "staged-notes",
                                                  "field-notes", bundle_dir)
            main = (staged / "main.hirsel").read_text()
            self.assertIn('pub const VIEW_TITLE: String = "Field Notes"\n', main)
            expected_allow = "|bindings/start.js|bindings/view.js|bindings/wire.js|entry.js|logo.svg|notes.css|notes.js|"
            self.assertIn(f'pub const VIEW_ASSETS: String = "{expected_allow}"\n', main)

            # Unapproved files in web are refused when staging the desktop program.
            for bad_name in ("secret.json", "bindings/codebase.js", "sub/evil.js", "bad|name.js"):
                bad_web = self.root / ("bad-" + bad_name.replace("/", "_").replace("|", "_"))
                bundle.write_sources(bad_web, bundled | {bad_name: b"// bad\n"})
                with self.subTest(bad_name=bad_name), self.assertRaisesRegex(ValueError, "Unapproved view asset"):
                    workbench.stage_view_program(owner.ROOT / "dev/desktop", self.root / ("out-" + bad_web.name),
                                                 "field-notes", bad_web)

            # Malformed top-level asset names in <app>/web are refused during view assembly.
            bad_src = notes / "web/bad|name.js"
            bad_src.write_text("// invalid\n")
            try:
                with self.assertRaisesRegex(ValueError, "Invalid view asset name"):
                    workbench.view_files("field-notes")
            finally:
                bad_src.unlink()

            # Execute the generated bindings/view.js and bindings/start.js together in Node.
            key = owner.issuer(self.root, "field-notes", create=True)
            places = {"field-notes": "http://n1.localhost:5000", "field-notesView": "http://notes-ui.localhost:5000"}
            profile = workbench.sign_in(self.root, places, view="field-notes")
            script = """
                import assert from "node:assert/strict";
                import {pathToFileURL} from "node:url";
                const root = process.argv[1];
                const profile = JSON.parse(process.argv[2]);
                const {view} = await import(pathToFileURL(root + "/bindings/view.js").href);
                const {connections} = await import(pathToFileURL(root + "/bindings/start.js").href);
                const parsed = connections(profile, view, profile.browser);
                assert.equal(parsed["field-notes"].sub, "writer");
                const loaded = await view.load();
                assert.deepEqual(Object.keys(loaded), ["field-notes"]);
                assert.equal(loaded["field-notes"].want.length, 1);
                assert.throws(() => connections({...profile, agent: profile["field-notes"]}, view, profile.browser),
                              {code: "forbidden"});
            """
            subprocess.run(["node", "--input-type=module", "-e", script, str(bundle_dir), json.dumps(profile)],
                           check=True)
