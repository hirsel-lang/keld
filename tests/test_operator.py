import base64
import io
import os
import json
from hashlib import sha256
from pathlib import Path
import shutil
import subprocess
import tempfile
import sys
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import bundle
import drive
import hub
import owner


class Workspace(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.workspace = self.root / "source"
        self.workspace.mkdir()
        (self.workspace / "hirsel.hcfg").write_bytes(b"workspace")
        (self.workspace / "hirsel.lock").write_bytes(b"lock")

    def test_published_inputs(self):
        for other in (".git/a.hirsel", "vendor/foreign.hirsel", "local.key", ".env", "node_modules/a.hirsel"):
            file = self.workspace / other
            file.parent.mkdir(exist_ok=True)
            file.write_bytes(b"excluded")
        (self.workspace / "draft.hirsel").write_bytes(b"\xff\x00")
        self.assertEqual(bundle.capture(self.workspace, "."), {
            "hirsel.hcfg": b"workspace", "hirsel.lock": b"lock", "draft.hirsel": b"\xff\x00"})
        (self.workspace / "draft-link.hirsel").symlink_to(self.workspace / "local.key")
        with self.assertRaises(ValueError):
            bundle.capture(self.workspace, ".")

    def test_roots(self):
        for path in ("", ".", "/a", "../a", "web/.", "web///x", "a\\c", "a/../b", "a/\x00"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                bundle.plain(path)
        with self.assertRaises(ValueError):
            bundle.assets([("web", self.workspace), ("web/src", self.workspace)])

    def test_blob_sharing_charges_both_paths(self):
        web = self.root / "web"
        web.mkdir()
        for path in ["one", "two"]:
            (web / path).write_bytes(b"abc")
        data, blobs = bundle.assets([("web", web)])
        digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        self.assertEqual(data, {"roots": ["web"], "files": [
            {"path": "web/one", "len": 3, "digest": digest}, {"path": "web/two", "len": 3, "digest": digest}]})
        self.assertEqual(blobs, {digest: b"abc"})

    def test_invalid_frozen_package_stops_before_upload(self):
        project = owner.ROOT / "dev/desktop"
        root = "824d5d896962e61293cae8f05f16106e01997a035622d4f466f833f6cee25465"
        (self.root / root[:2]).mkdir()
        (self.root / root[:2] / root[2:]).write_bytes(b"different package")
        with self.assertRaisesRegex(ValueError, root + " is damaged"):
            hub.publish(None, project, ".", [], [], self.root)

    def test_stale_workspace_stops_before_upload(self):
        files = bundle.capture(owner.ROOT / "os", "hub")
        original = files["hub/hirsel.hcfg"]
        files["hub/hirsel.hcfg"] = original.replace(b'1.0.0', b'1.0.1', 1)
        self.assertNotEqual(files["hub/hirsel.hcfg"], original)
        bundle.write_sources(self.workspace, files)
        with self.assertRaisesRegex(ValueError, "hirsel.lock"):
            hub.publish(None, self.workspace, "hub", [], [], self.root)
        self.assertEqual(bundle.capture(self.workspace, "."), files)

    def test_headless_export_needs_only_the_hub_and_its_operator(self):
        for name in ("run", "tools/bundle.py", "tools/drive.py", "tools/hub.py", "tools/owner.py"):
            (self.workspace / name).parent.mkdir(exist_ok=True)
            shutil.copy(owner.ROOT / name, self.workspace / name)
        shutil.copytree(owner.ROOT / "os", self.workspace / "os")
        state = self.root / "private"
        command = [self.workspace / "run", "--state", state]
        refused = subprocess.run([*command, "start", "--agents"], capture_output=True, text=True)
        self.assertEqual(refused.returncode, 2)
        self.assertIn("unrecognized arguments: --agents", refused.stderr)
        self.assertFalse(state.exists())
        root = Path(subprocess.check_output([*command, "prepare"], text=True).strip())
        self.assertEqual(root, state / "os")
        self.assertEqual(bundle.capture(root, ".").keys(), bundle.capture(owner.ROOT / "os", ".").keys())
        self.assertEqual({p.name for p in state.iterdir()}, {"hub.key", "os"})

    def test_prepare_prints_a_private_app_directory_for_hirsel_to_provision(self):
        state = self.root / "private"
        with patch.object(sys, "argv", ["run", "--state", str(state), "prepare", "--agents"]), \
                patch("sys.stdout", new_callable=io.StringIO) as out:
            owner.main()
        app = Path(out.getvalue().strip())
        self.assertEqual(app, state / "agents")
        self.assertEqual(app.stat().st_mode & 0o777, 0o700)
        self.assertTrue((app / "app.hirsel").is_file())
        self.assertFalse((app / ".hirsel-dev").exists())
        self.assertEqual(owner.prepare(state, agents=True), app)
        app.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "must be private"):
            owner.prepare(state, agents=True)
        other = self.root / "redirect"
        app.rename(other)
        app.symlink_to(other, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "Invalid deployment directory"):
            owner.prepare(state, agents=True)

    def test_verifier_and_persistence(self):
        private = self.root / "private"
        with patch.object(owner, "ROOT", self.workspace):
            (self.workspace / "os").mkdir()
            (self.workspace / "os" / "hirsel.hcfg").write_text("app")
            (self.workspace / "os" / "hirsel.lock").write_text("lock")
            target = owner.prepare(private)
            trust = target / "hub/trust.hirsel"
            jwks = json.loads(json.loads(trust.read_text().split(" = ")[1]))
            raw = (private / "hub.key").read_bytes()
            self.assertNotIn(raw, trust.read_bytes())
            key = owner.issuer(private, "hub")
            def decode(text):
                return base64.urlsafe_b64decode(text + "===")
            verify = Ed25519PublicKey.from_public_bytes(decode(jwks["keys"][0]["x"]))
            with patch.object(owner.time, "time", return_value=1337):
                token = owner.issue(key, "hirsel-os", "hub", "admin")
            message, sig = token.rsplit(".", 1)
            verify.verify(decode(sig), message.encode("ascii"))
            self.assertEqual(json.loads(decode(message.split(".")[1])),
                             {"iss": "hirsel-os", "aud": "hub", "sub": "admin", "iat": 1337, "exp": 2237})
            owner.prepare(private)
            self.assertEqual((private / "hub.key").read_bytes(), raw)
            (private / "hub.key").unlink()
            with self.assertRaises(FileNotFoundError):
                owner.prepare(private)
            private.chmod(0o755)
            with self.assertRaises(ValueError):
                owner.issuer(private, "hub", create=True)


class ChildListener(unittest.TestCase):
    def test_follow_the_full_issued_origin_and_require_it_to_be_separate(self):
        import headless

        addr = "127.0.0.1:31249"
        reach = {"place": {"text": "child"}, "base": "http://child.localhost:31250/hirsel"}
        with patch.object(headless, "HTTPConnection") as dial, patch("builtins.print"):
            http = dial.return_value
            reply = http.getresponse.return_value
            reply.read.return_value = b'{"phase":"ready"}'
            for code in (200, 404):
                reply.status = code
                headless.status(addr, reach, code)
                dial.assert_called_once_with("127.0.0.1", 31250, timeout=10)
                http.request.assert_called_once_with("GET", "/hirsel/status", headers={"Host": "child.localhost:31250"})
                http.close.assert_called_once_with()
                dial.reset_mock()
            for base in ("http://child.localhost:31249/hirsel", "http://old.localhost:31250/hirsel",
                         "http://child.localhost:31250/other", "http://child.example:31250/hirsel",
                         "http://child.localhost:31250/hirsel?x=1", "http://127.0.0.1:31250/hirsel"):
                with self.subTest(base=base), self.assertRaises(AssertionError):
                    headless.status(addr, dict(reach, base=base), 200)
                dial.assert_not_called()


class Bridge(unittest.TestCase):
    def test_operator_passes_the_grant_to_its_bridge_only(self):
        with tempfile.TemporaryDirectory() as work, patch.dict(os.environ, {"HUB_JWT_HEX": "outside"}):
            state = Path(work).resolve() / "operator"
            owner.issuer(state, "hub", create=True)
            url = "ws://localhost:31249/hirsel"
            for action, args in [("apps", ["list"]), ("mcp", ["--allow", "main/list_apps"])]:
                with self.subTest(action=action), patch.object(sys, "argv",
                        ["run", "--state", str(state), action, "--url", url, *args]), \
                        patch("owner.shutil.which", return_value="/local/hirsel"), \
                        patch("owner.os.execve") as execute, patch("hub.bridge") as connect, patch("builtins.print"):
                    owner.main()
                    self.assertEqual(os.environ["HUB_JWT_HEX"], "outside")
                    if action == "apps":
                        execute.assert_not_called()
                        self.assertEqual(connect.call_args.args, (url, "HUB_JWT_HEX", ["main/list_apps"]))
                        token = connect.call_args.kwargs["credential"]
                    else:
                        connect.assert_not_called()
                        _, command, environ = execute.call_args.args
                        self.assertEqual(command[-2:], ["--allow", "main/list_apps"])
                        token = environ["HUB_JWT_HEX"]
                        self.assertNotIn(token, command)
                    claims = json.loads(base64.urlsafe_b64decode(bytes.fromhex(token).split(b".")[1] + b"==="))
                    self.assertEqual((claims["aud"], claims["sub"], claims["exp"] - claims["iat"]),
                                     ("hub", "admin", 900))

    def test_only_an_interactive_start_shows_the_ram_and_only_on_stderr(self):
        class Terminal(io.StringIO):
            def __init__(self, tty):
                super().__init__()
                self.tty = tty

            def isatty(self):
                return self.tty

            def fileno(self):
                return 2

        with tempfile.TemporaryDirectory() as work:
            state = Path(work).resolve() / "operator"
            cases = [(["start"], True, True, {"TERM": "xterm"}, 80, True),
                     (["start"], True, True, {"TERM": "xterm"}, 38, True),
                     (["start"], True, True, {"TERM": "xterm"}, 37, False),
                     (["start", "--json"], True, True, {"TERM": "xterm"}, 80, False),
                     (["start"], False, True, {"TERM": "xterm"}, 80, False),
                     (["start"], True, False, {"TERM": "xterm"}, 80, False),
                     (["start"], True, True, {"TERM": "dumb"}, 80, False),
                     (["start"], True, True, {"TERM": ""}, 80, False),
                     (["start"], True, True, {}, 80, False),
                     (["start"], True, True, {"TERM": "xterm", "NO_COLOR": "1"}, 80, False),
                     (["prepare"], True, True, {"TERM": "xterm"}, 80, False)]
            for argv, out_tty, err_tty, env, columns, shown in cases:
                out, err = Terminal(out_tty), Terminal(err_tty)
                with self.subTest(argv=argv, out=out_tty, err=err_tty, env=env, columns=columns), \
                        patch.object(sys, "argv", ["run", "--state", str(state), *argv]), \
                        patch.dict(os.environ, env, clear=True), patch.object(sys, "stdout", out), \
                        patch.object(sys, "stderr", err), patch("owner.os.chdir"), \
                        patch("owner.shutil.which", return_value="/local/hirsel"), \
                        patch("owner.os.get_terminal_size", return_value=os.terminal_size((columns, 24))), \
                        patch("owner.os.execv") as execute:
                    owner.main()
                    self.assertEqual(err.getvalue(), owner.RAM if shown else "")
                    if argv == ["prepare"]:
                        execute.assert_not_called()
                    else:
                        self.assertEqual(out.getvalue(), "")
                        execute.assert_called_once()
                        self.assertEqual("--json" in execute.call_args.args[1], "--json" in argv)

    def test_credential_destinations(self):
        for bad in ["https://place", "ws://remote.invalid", "ws://localhost.attacker",
                    "wss://user@host", "wss://host?a", "ws://local host", "wss://host#fragment",
                    "wss://host:0", "wss://host:99999"]:
            with self.subTest(url=bad), self.assertRaises(ValueError):
                drive.endpoint(bad)
        for good in ["ws://127.0.0.1:7777/hirsel", "wss://apps.example/hirsel", "ws://birth.localhost:9444/hirsel"]:
            self.assertEqual(drive.endpoint(good), good)

    def session(self, *fates):
        self.input = io.StringIO()
        lines = [json.dumps({"id": i, "jsonrpc": "2.0", "result": {"structuredContent": f}})
                 for i, f in enumerate(fates, 1)]
        return drive.Session(type("Bridge", (), {"stdin": self.input, "stdout": iter(lines)}))

    def catalog_session(self, *values):
        return self.session(*({"tag": "Returned", "value": {"tag": "Ok", "value": v}} for v in values))

    def test_home_catalog_exposes_only_inventory(self):
        args = hub.parser().parse_args(["catalog"])
        self.assertEqual(hub.operations(args), ["main/list_apps", "main/describe", "main/service"])
        children = [dict(key=f"{n:02x}", reach={"place": {"text": f"p{n}"},
                    "base": f"http://p{n}.localhost:31337/hirsel"}) for n in range(65)]
        page = dict(revision="aa" * 32, children=children[:64], services=["agent", "compiler"])
        descriptions = [dict(revision=page["revision"], child=hub.some(child),
                             activation=hub.some((1 << 64) - 1)) for child in children]
        tail = dict(page, children=children[64:])
        agent = dict(key=b"primary".hex(), reach={"place": {"text": "a"}, "base": "http://a.localhost:31337/hirsel"})
        session = self.catalog_session(page, *descriptions[:64], tail, descriptions[-1], hub.some(agent), hub.NONE)
        self.assertEqual(hub.run(session, args), {
            "apps": [dict(child, activation="18446744073709551615") for child in children],
            "services": [dict(name="agent", reach=agent["reach"]), dict(name="compiler", reach=None)]})
        calls = [json.loads(line)["params"] for line in self.input.getvalue().splitlines()]
        self.assertEqual(calls[65], {"name": "main.list_apps",
                                     "arguments": {"after": hub.some(children[63]["reach"]["place"]), "limit": 64}})
        self.assertEqual({call["name"] for call in calls}, {"main.list_apps", "main.describe", "main.service"})
        for change in ({"revision": "bb" * 32}, {"services": []}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "between pages"):
                hub.catalog(self.catalog_session(page, *descriptions[:64], dict(tail, **change)))

    def test_home_catalog_rejects_mixed_observations(self):
        child = {"key": "ff", "reach": {"place": {"text": "first"}, "base": "http://first.localhost/hirsel"}}
        page = dict(revision="aa" * 32, children=[child], services=[])
        seen = dict(revision=page["revision"], child=hub.some(child), activation=hub.some(1))
        replacement = dict(child, reach={"place": {"text": "next"}, "base": "http://next.localhost/hirsel"})
        for change in ({"revision": "bb" * 32}, {"child": hub.some(replacement)}, {"child": hub.NONE},
                       {"activation": hub.NONE}, {"activation": hub.some(1 << 64)}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                hub.catalog(self.catalog_session(page, dict(seen, **change)))
        with self.assertRaisesRegex(ValueError, "changed"):
            hub.catalog(self.catalog_session(dict(page, children=[child, child]), seen, seen))

    def test_refusal_error_and_lost_reply(self):
        for result in [{"tag": "NotSent"}, {"tag": "Returned", "value": {"tag": "Error", "value": {"tag": "Stale"}}}]:
            with self.subTest(result=result), self.assertRaises(drive.Refused):
                self.session(result).call("main/install")
        for reply in [[], [{}], [{"tag": "Abandoned"}], [{"tag": "LocallyUnknown"}], [{"tag": "InDoubt"}],
                      [{"tag": "Returned", "value": {"tag": "Error",
                                                     "value": {"tag": "Move", "value": {"tag": "InDoubt"}}}}]]:
            with self.subTest(reply=reply), self.assertRaises(drive.Unconfirmed):
                self.session(*reply).call("main/upgrade")
            self.assertEqual(len(self.input.getvalue().splitlines()), 1)

    def test_dropped_reply_can_only_match_the_exact_recovered_cut(self):
        from receipts import confirm_reply, lose_reply

        busy = {"tag": "Returned", "value": {"tag": "Error", "value": {"tag": "Busy"}}}
        pending = self.session(busy)
        with self.assertRaises(drive.Refused) as refused:
            lose_reply(pending, "main/fork", name="branch")
        self.assertEqual(refused.exception.outcome, {"tag": "Busy"})
        self.assertEqual(pending.serial, 1)
        receipt = {"name": "branch", "place": "child", "cut": "01" * 101}
        fate = {"tag": "Returned", "value": {"tag": "Ok", "value": receipt}}
        first = dict(fate, deliveryVersion=107)
        client = self.session(first, dict(fate, deliveryVersion=285))
        lost = lose_reply(client, "main/fork", name="branch")
        self.assertEqual(len(self.input.getvalue().splitlines()), 1)
        self.assertEqual(lost, {"deliveryVersion": 107, "digest": sha256(owner.encoded(first).encode()).hexdigest()})
        with self.assertRaisesRegex(AssertionError, "lost reply"):
            confirm_reply(dict(lost, deliveryVersion=285), receipt)
        confirm_reply(lost, client.call("main/fork", name="branch"))
        self.assertEqual([json.loads(r)["id"] for r in self.input.getvalue().splitlines()], [1, 2])
        for key in ("name", "place", "cut"):
            with self.subTest(field=key):
                with self.assertRaisesRegex(AssertionError, "lost reply"):
                    confirm_reply(lost, {**receipt, key: "02" * 101})

    def test_read_requires_a_complete_cut(self):
        for complete in [True, False]:
            session = self.session()
            answer = {"tag": "Found", "value": "a"}
            cut = {"tag": "Cut", "value": answer, "complete": complete}
            resource = {"uri": "hirsel://place/main/read_head?args=%22a%2Bb%22", "text": json.dumps(cut)}
            session.proc.stdout = iter([json.dumps({"id": 1, "jsonrpc": "2.0", "result": {"contents": [resource]}})])
            if complete:
                self.assertEqual(session.read("main/read_head", "a+b"), answer)
            else:
                with self.assertRaisesRegex(ValueError, "complete"):
                    session.read("main/read_head", "a+b")

    def test_publish_exposes_the_operation_before_a_lost_reply(self):
        ticket = "ab" * 16
        for replies in [(), ("ff" * 16,), (ticket,)]:
            session = self.catalog_session(*replies)
            with patch.object(hub.os, "urandom", return_value=bytes.fromhex(ticket)), \
                    patch.object(bundle, "locked_packages", return_value={}), \
                    patch.object(hub.sys, "stderr", new_callable=io.StringIO) as stderr:
                if replies == (ticket,):
                    self.assertEqual(hub.submit(session, owner.ROOT / "os", "hub", [], [], None), ticket)
                else:
                    with self.assertRaises(drive.Unconfirmed):
                        hub.submit(session, owner.ROOT / "os", "hub", [], [], None)
                self.assertEqual(stderr.getvalue(), "Publication ticket " + ticket + "\n")
            request, = self.input.getvalue().splitlines()
            params = json.loads(request)["params"]
            self.assertEqual(params["name"], "main.publish")
            self.assertEqual(params["arguments"]["operation"], ticket)
            self.assertEqual(params["arguments"]["tree"]["assets"], hub.NONE)

    def test_publication_uncertainty_never_submits_again(self):
        ticket = "ab" * 16
        cli = hub.parser()
        args = cli.parse_args(["--url", "ws://localhost/hirsel", "publication", ticket])
        for failure in ({"tag": "InDoubt"}, {"tag": "PublicationFailed", "value": {"tag": "InDoubt"}}):
            session = self.session({"tag": "Returned", "value": {"tag": "Error", "value": failure}})
            with patch.object(hub, "bridge") as bridge, patch.object(hub.sys, "stderr", new_callable=io.StringIO) as stderr:
                bridge.return_value.__enter__.return_value = session
                self.assertEqual(hub.execute(cli, args), 3)
                self.assertIn("apps publication", stderr.getvalue())
            call, = self.input.getvalue().splitlines()
            self.assertEqual(json.loads(call)["params"], {"name": "main.publication", "arguments": {"ticket": ticket}})

    def test_build_awaits_ticket_without_submission_replay(self):
        ticket = "fb" * 16
        published = {"template": {"hash": "af" * 32}}
        replies = [hub.NONE, hub.NONE, hub.some(published)]
        session = self.session(*[{"tag": "Returned", "value": {"tag": "Ok", "value": v}} for v in replies])
        with patch.object(hub.time, "sleep"):
            self.assertEqual(hub.publication(session, ticket), published)
        requests = [json.loads(line)["params"] for line in self.input.getvalue().splitlines()]
        self.assertEqual(requests, [{"name": "main.publication", "arguments": {"ticket": ticket}}] * 3)

    def test_multiple_upload_pages(self):
        blobs = {}
        for data in [b"y" * 65536 + b"x", b"second", b"unchanged"]:
            blobs[sha256(data).hexdigest()] = data
        first, second, _ = blobs
        upload = {"handle": "01"*16}
        result = {"handle": "02"*16}
        replies = [upload, {"next": hub.some(1), "digests": [first]}, None, None,
                   {"next": hub.NONE, "digests": [second]}, None, result]
        session = self.session(*[{"tag": "Returned", "value": {"tag": "Ok", "value": v}} for v in replies])
        self.assertEqual(hub.transfer(session, "assets", {}, blobs), result)
        requests = [json.loads(line)["params"] for line in self.input.getvalue().splitlines()]
        self.assertEqual([r["name"] for r in requests], ["main.begin_assets", "main.need", "main.put",
                         "main.put", "main.need", "main.put", "main.finish_assets"])
        self.assertEqual(requests[4]["arguments"], {"upload": upload, "cursor": 1})
        self.assertEqual(requests[3]["arguments"], {"upload": upload, "digest": first,
                                                   "offset": 65536, "chunk": "78"})
        self.assertEqual(requests[5]["arguments"]["digest"], second)

    def test_observation_is_specific_to_url_key_and_birth(self):
        seen = {"key": "aa", "url": "ws://localhost", "child": hub.some({
            "key": "aa", "reach": {"place": {"text": "birth-7"}}})}
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / "observed"
            file.write_text(json.dumps(seen))
            for url, key in [("ws://localhost", "bb"), ("ws://localhost:9000", "aa")]:
                with self.assertRaises(ValueError):
                    hub.predecessor(file, url, key)
            self.assertEqual(hub.predecessor(file, "ws://localhost", "aa")[1], {"text": "birth-7"})

    def test_same_observation_and_decision_replay_the_same_host_intent(self):
        seen = {"key": "aa", "url": "ws://localhost", "template": hub.template("0" * 64),
                "active": True, "activation": hub.some(17)}
        birth = {"text": "first"}
        goal = hub.template("a" * 64)
        call = hub.upgrade_intent(seen, birth, goal, "Cancel")
        self.assertEqual(call, hub.upgrade_intent({**seen, "revision": "new-hub"}, birth, goal, "Cancel"))
        self.assertEqual(16, len(bytes.fromhex(call["request_id"])))
        self.assertEqual(call["activation"], 17)
        self.assertNotIn("revision", call)
        for args in [
            ({**seen, "activation": hub.some(19)}, birth, goal, "Cancel"),
            (seen, {"text": "second"}, goal, "Cancel"),
            (seen, birth, hub.template("b" * 64), "Cancel"),
            (seen, birth, goal, "Release"),
        ]:
            self.assertNotEqual(call["request_id"], hub.upgrade_intent(*args)["request_id"])
        for bad in (None, hub.NONE, hub.some(True), hub.some(-1), hub.some(1 << 64)):
            with self.assertRaises(ValueError):
                hub.upgrade_intent({**seen, "activation": bad}, birth, goal, "Cancel")

    def test_scope_by_invocation(self):
        for verb, expected in [(["list"], ["main/list_apps"]), (["inspect", "app"], ["main/describe"]),
                               (["remove", "app", "--observation", "r"], ["main/remove", "main/describe"])]:
            self.assertEqual(hub.operations(hub.parser().parse_args(verb)), expected)


if __name__ == "__main__":
    unittest.main()
