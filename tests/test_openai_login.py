"""Loopback OAuth with an ephemeral issuer and synthetic users. No provider traffic."""
from argparse import Namespace
from contextlib import redirect_stderr, redirect_stdout
import hashlib
from html import unescape
import http.client
from io import StringIO
import json
import os
from pathlib import Path
import pty
import re
import select
import subprocess
import sys
import termios
import tempfile
from threading import Thread
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

from cryptography.hazmat.primitives.asymmetric import rsa
import jwt

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tools")]
from accounts.operator import openai as oa


class Login(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.jwk = dict(json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(cls.key.public_key())), kid="demo")

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name)
        self.file = self.state / "accounts-openai/registrations.json"
        self.client = "oaiapp_fixture"
        self.claims = {}
        self.replies = []
        self.visits = []
        self.params = {}
        self.granted = oa.PLAN
        self.fields = dict(code="private-code", client_id=self.client)
        self.refresh_error = None
        self.revoked = True
        self.output = StringIO()
        self.errors = StringIO()
        for stub in (patch.object(oa, "request", side_effect=self.provider),
                     patch.object(oa.webbrowser, "open", side_effect=self.browser)):
            stub.start()
            self.addCleanup(stub.stop)

    def provider(self, url, *, form=None, bearer=None, empty=False):
        self.visits.append(url)
        if url == oa.AUTH + "/.well-known/openid-configuration":
            return dict(issuer=oa.AUTH, jwks_uri=oa.AUTH + "/keys", revocation_endpoint=oa.AUTH + "/revoke")
        if url == oa.AUTH + "/keys":
            return {"keys": [self.jwk]}
        if url == oa.AUTH + "/revoke":
            assert empty and form["client_id"] == self.client and form["token_type_hint"] == "refresh_token"
            if not self.revoked:
                raise oa.ProviderError(503)
            return
        if url == oa.API + "/models":
            assert bearer == self.expected_bearer
            return {"models": [{"visibility": "hide"}, {"visibility": "list", "slug": "one", "display_name": "First"}]}
        assert url == oa.AUTH + "/api/accounts/oauth/token"
        assert form["resource"] == oa.API and form["client_id"] == self.client
        if form["grant_type"] == "refresh_token":
            assert form["refresh_token"] == "private-refresh" and "scope" not in form
            if self.refresh_error:
                raise self.refresh_error
            return dict(access_token="fresh", refresh_token="replacement", token_type="Bearer", expires_in=3600)
        assert form["redirect_uri"] == self.params["redirect_uri"]
        assert form["code"] == "private-code" and form["grant_type"] == "authorization_code"
        assert oa.b64(hashlib.sha256(form["code_verifier"].encode()).digest()) == self.params["code_challenge"]
        claims = dict(iss=oa.AUTH, sub="alice", email="alice@example.test", aud=self.client,
                      exp=int(time.time()) + 600, nonce=self.params["nonce"])
        claims.update(self.claims)
        token = jwt.encode(claims, self.key, algorithm="RS256", headers={"kid": "demo"})
        reply = dict(id_token=token, scope=self.granted)
        if oa.DIRECT in self.granted:
            reply.update(access_token="private-access", refresh_token="private-refresh", token_type="Bearer", expires_in=3600)
        return reply

    def browser(self, link):
        def visit():
            page = urlsplit(link)
            def get(path, headers=None):
                conn = http.client.HTTPConnection(page.hostname, page.port, timeout=4)
                try:
                    conn.request("GET", path, headers=headers or {})
                    response = conn.getresponse()
                    self.replies.append(response.status)
                    return response.read().decode()
                finally:
                    conn.close()
            welcome = get(page.path)
            target = unescape(re.search(r'href="([^"]+)"', welcome)[1])
            self.params = {key: v[0] for key, v in parse_qs(urlsplit(target).query).items()}
            callback = "/auth/callback?"
            state = self.params["state"]
            get(callback + "state=invalid")
            get(callback + urlencode({"state": state}) + "&state=duplicate")
            get(callback + urlencode({"state": state}), {"Host": "wrong.example"})
            get(callback + urlencode({"state": state, "scope": oa.PLAN, **self.fields}))
        self.worker = Thread(target=visit)
        self.worker.start()

    def run_cli(self, operation, label="personal"):
        args = Namespace(account=label, operation=operation, port=0, no_browser=False, remote=False)
        self.replies = []
        with redirect_stdout(self.output), redirect_stderr(self.errors):
            try:
                oa.execute(args, state=self.state)
            finally:
                if operation == "login":
                    self.worker.join(5)
                    self.assertFalse(self.worker.is_alive())
        return json.loads(self.output.getvalue().splitlines()[-1])

    def saved(self):
        return json.loads(self.file.read_bytes())

    def test_view_status_is_anonymous_and_does_not_block_during_sign_in(self):
        def view():
            out = StringIO()
            with redirect_stdout(out):
                oa.execute(Namespace(operation="status", view=True), state=self.state)
            return json.loads(out.getvalue())

        self.assertEqual(view(), {"connection": "disconnected"})
        self.assertFalse(self.file.exists())
        self.run_cli("login")
        with oa.vault(self.state):
            self.assertEqual(view(), {"connection": "connected"})
        self.granted = oa.IDENTITY
        self.run_cli("login")
        self.assertEqual(view(), {"connection": "identity"})
        self.run_cli("logout")
        self.assertEqual(view(), {"connection": "disconnected"})

    def test_remote_command_hides_paste_and_refuses_wrong_callback_before_exchange(self):
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        with subprocess.Popen([ROOT / "run", "--state", self.state, "openai", "login", "--remote"],
                              stdin=slave, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as command:
            try:
                self.assertTrue(select.select([command.stderr], [], [], 5)[0])
                self.assertIn(b"Continue with ChatGPT", command.stderr.readline())
                target = urlsplit(command.stderr.readline().decode().strip())
                self.assertEqual(target.scheme + "://" + target.netloc + target.path,
                                 oa.AUTH + "/api/accounts/authorize")
                params = parse_qs(target.query)
                self.assertEqual(params["scope"], [oa.PLAN])
                self.assertFalse(termios.tcgetattr(slave)[3] & termios.ECHO)
                url = params["redirect_uri"][0] + "?" + urlencode(dict(
                    state=params["state"][0], error="access_denied", error_description="private-reason"))
                for bad in (url.replace("127.0.0.1", "localhost"), url + "#fragment", url + "&state=extra"):
                    os.write(master, (bad + "\n").encode())
                os.write(master, (url + "\n").encode())
                out, err = command.communicate(timeout=5)
            finally:
                if command.poll() is None:
                    command.terminate()
        self.assertEqual(command.returncode, 1)
        self.assertEqual(err.count(b"does not match"), 3)
        self.assertIn(b"declined", err)
        self.assertNotIn(b"private-reason", out + err)
        self.assertTrue(termios.tcgetattr(slave)[3] & termios.ECHO)
        self.assertEqual(self.saved()["accounts"], {})

    def test_remote_plan_exchange(self):
        real = oa.authorization
        read, write = os.pipe()
        def capture(host, redirect, previous):
            self.params, verifier = real(host, redirect, previous)
            url = redirect + "?" + urlencode(dict(state=self.params["state"], **self.fields))
            os.write(write, (url + "\n").encode())
            return self.params, verifier
        with os.fdopen(read) as source, os.fdopen(write, "w"), patch.object(sys, "stdin", source), \
                patch.object(oa, "authorization", side_effect=capture), redirect_stderr(self.errors), \
                redirect_stdout(self.output):
            args = Namespace(account="work", operation="login", port=0, remote=True, no_browser=False)
            oa.execute(args, state=self.state)
        self.assertTrue(self.run_cli("status")["work"]["plan_consent"])
        self.assertNotIn("private-code", self.output.getvalue() + self.errors.getvalue())
        oa.webbrowser.open.assert_not_called()

    def test_browser_registration_return_and_logout(self):
        result = self.run_cli("login")
        self.assertEqual(self.replies, [200, 400, 400, 400, 200])
        self.assertTrue(result["personal"]["plan_consent"])
        self.assertFalse(result["personal"]["agent_access"])
        self.assertEqual(self.params["client_id"], oa.CLIENT)
        self.assertEqual(self.params["agent_name_hint"], "HirselOS")
        self.assertEqual(self.params["code_challenge_method"], "S256")
        self.assertEqual(self.params["scope"], oa.PLAN)
        self.assertRegex(self.params["redirect_uri"], r"^http://127\.0\.0\.1:\d+/auth/callback$")
        original = self.params
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.file.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.run_cli("status"), result)
        self.expected_bearer = "private-access"
        self.assertEqual(self.run_cli("models"), [{"slug": "one", "name": "First"}])
        self.run_cli("logout")
        self.assertIn(oa.AUTH + "/revoke", self.visits)
        self.assertEqual(set(self.saved()["accounts"]["personal"]), {"subject", "client_id", "email"})
        del self.fields["client_id"]
        self.run_cli("login")
        self.assertEqual(self.params["client_id"], self.client)
        self.assertNotIn("agent_name_hint", self.params)
        self.assertEqual(self.params["ext_agent_host_id"], original["ext_agent_host_id"])
        for field in ("state", "nonce", "code_challenge"):
            self.assertNotEqual(self.params[field], original[field])
        for private in ("private-code", "private-access", "private-refresh", "id_token", original["state"]):
            self.assertNotIn(private, self.output.getvalue() + self.errors.getvalue())

    def test_no_scope_inference_from_callback(self):
        self.granted = oa.IDENTITY
        result = self.run_cli("login")
        self.assertFalse(result["personal"]["plan_consent"])
        with self.assertRaisesRegex(oa.Failed, "plan access is off"):
            self.run_cli("models")
        self.assertNotIn(oa.API + "/models", self.visits)
        self.run_cli("logout")
        self.assertFalse(self.run_cli("status")["personal"]["signed_in"])

    def test_declined_registration_and_invalid_client_never_exchange(self):
        for fields in ({"error": "access_denied"}, {"code": "private-code"},
                       dict(self.fields, client_id=oa.CLIENT)):
            self.fields = fields
            with self.assertRaises(oa.Failed):
                self.run_cli("login")
            self.assertEqual(self.replies[-1], 400)
            self.assertEqual(self.visits, [])
            self.assertEqual(self.saved()["accounts"], {})

    def test_wrong_identity_or_client_cannot_replace_account(self):
        self.run_cli("login")
        original = self.saved()
        for claims in ({"nonce": "wrong"}, {"iss": "https://wrong.example"}, {"aud": "wrong"},
                       {"exp": 1}, {"sub": "bob"}, {"azp": "other"}, {"aud": [self.client, "other"]}):
            self.claims = claims
            with self.subTest(claims=claims), self.assertRaises(oa.Failed):
                self.run_cli("login")
            self.assertEqual(self.saved(), original)
        self.claims = {}
        self.fields["client_id"] = "oaiapp_different"
        with self.assertRaises(oa.Failed):
            self.run_cli("login")
        self.assertEqual(self.saved(), original)

    def test_bad_signature_cannot_replace_registration(self):
        self.run_cli("login")
        original = self.saved()
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        with self.assertRaisesRegex(oa.Failed, "identity verification failed"):
            self.run_cli("login")
        self.assertEqual(self.saved(), original)

    def test_provider_errors_never_echo_callback_details(self):
        self.fields = dict(error="invalid_client", error_description="private-reason")
        with self.assertRaisesRegex(oa.Failed, "invalid_client") as caught:
            self.run_cli("login")
        self.assertNotIn("private-reason", str(caught.exception) + self.errors.getvalue())
        self.assertEqual(self.visits, [])

    def test_distinct_workspaces_keep_separate_sessions(self):
        self.run_cli("login")
        original = self.saved()["accounts"]["personal"]
        self.client = self.fields["client_id"] = "oaiapp_second"
        self.run_cli("login", "work")
        self.assertEqual(self.params["client_id"], oa.CLIENT)
        self.run_cli("logout", "work")
        self.assertEqual(self.saved()["accounts"]["personal"], original)

    def test_refresh_rotates_once_and_preserves_or_clears_on_failure(self):
        self.run_cli("login")
        with oa.vault(self.state) as (data, commit):
            data["accounts"]["personal"]["expires_at"] = 1
            commit()
        old = self.saved()
        self.refresh_error = oa.ProviderError(503)
        with self.assertRaises(oa.ProviderError):
            self.run_cli("models")
        self.assertEqual(self.saved(), old)
        self.refresh_error = None
        self.expected_bearer = "fresh"
        self.run_cli("models")
        self.assertEqual(self.saved()["accounts"]["personal"]["refresh_token"], "replacement")
        self.run_cli("models")
        self.file.write_text(json.dumps(old))
        self.refresh_error = oa.ProviderError(400, "invalid_grant")
        with self.assertRaisesRegex(oa.Failed, "new sign-in"):
            self.run_cli("models")
        self.assertNotIn("refresh_token", self.saved()["accounts"]["personal"])

    def test_unconfirmed_revocation_clears_local_session(self):
        self.run_cli("login")
        self.revoked = False
        with patch.object(oa.time, "sleep"), self.assertRaisesRegex(oa.Failed, "not confirmed"):
            self.run_cli("logout")
        self.assertEqual(self.visits.count(oa.AUTH + "/revoke"), 3)
        self.assertFalse(self.run_cli("status")["personal"]["signed_in"])

    def test_private_exclusive_state(self):
        with oa.vault(self.state):
            with self.assertRaisesRegex(oa.Failed, "in progress"):
                self.run_cli("status")
        os.chmod(self.file, 0o644)
        with self.assertRaises(ValueError):
            self.run_cli("status")
