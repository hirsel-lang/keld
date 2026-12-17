import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from cryptography.exceptions import InvalidSignature

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
import owner

RECORDER = """#!/usr/bin/env python3
import json, os, sys
with open(os.environ["RECORD"], "w") as out:
    json.dump({"argv": sys.argv, "token": os.environ.get("AGENT_MCP_JWT_HEX")}, out)
"""

LAUNCH = """import argparse, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import agent_mcp
agent_mcp.run(argparse.Namespace(state=Path(sys.argv[2]), session=sys.argv[3], birth=sys.argv[4]))
"""


def unpad(part):
    return base64.urlsafe_b64decode(part + b"=" * (-len(part) % 4))


class AgentMcp(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        root = Path(work.name).resolve()
        self.state = root / "operator"
        self.hub = owner.issuer(self.state, "hub", create=True)
        self.agent = owner.issuer(self.state, "agent", create=True)
        self.record = root / "record.json"
        self.hirsel = root / "hirsel"
        self.hirsel.write_text(RECORDER)
        self.hirsel.chmod(0o700)

    def launch(self, places):
        install = self.state / "dev.json"
        install.write_text(json.dumps(places))
        install.chmod(0o600)
        env = {**os.environ, "HIRSEL": str(self.hirsel), "RECORD": str(self.record)}
        return subprocess.run([sys.executable, "-c", LAUNCH, str(TOOLS), str(self.state), "s1", "p1"],
                              env=env, capture_output=True, text=True)

    def test_bridge_gets_only_the_session_operations_and_a_scoped_agent_credential(self):
        done = self.launch({"agent": "http://m1.localhost:31250", "codebase": "http://c1.localhost:31251"})
        self.assertEqual(done.returncode, 0, done.stderr)
        seen = json.loads(self.record.read_text())
        self.assertEqual(seen["argv"][1:], [
            "mcp", "--url", "ws://m1.localhost:31250/hirsel", "--credential-env", "AGENT_MCP_JWT_HEX",
            "--allow", "main/app_tools", "--allow", "main/app_call"])
        compact = bytes.fromhex(seen["token"])
        self.assertNotIn(seen["token"], " ".join(seen["argv"]))
        header, claims, signature = compact.split(b".")
        claims = json.loads(unpad(claims))
        self.assertEqual((claims["iss"], claims["aud"], claims["sub"], claims["exp"] - claims["iat"]),
                         ("hirsel-os", "agent-mcp",
                          "7d74691a0846a386382a2d2536749381c41a4b9d86c8ff08a0594498bbdbffce", 900))
        message = header + b"." + compact.split(b".")[1]
        self.agent.public_key().verify(unpad(signature), message)
        with self.assertRaises(InvalidSignature):
            self.hub.public_key().verify(unpad(signature), message)

    def test_an_installation_without_agents_opens_no_bridge(self):
        done = self.launch({"codebase": "http://c1.localhost:31251"})
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("does not include the Agents service", done.stderr)
        self.assertFalse(self.record.exists())


if __name__ == "__main__":
    unittest.main()
