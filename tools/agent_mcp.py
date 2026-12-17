"""Open one personal Agents session to an external MCP client through the Hirsel MCP bridge."""

from __future__ import annotations

from hashlib import sha256
import json
import os
import re
import shutil
import stat

from owner import issuer, mcp_credential, private_path
from workbench import wire

OPERATIONS = ("main/app_tools", "main/app_call")
CREDENTIAL_ENV = "AGENT_MCP_JWT_HEX"


def subject(name, birth):
    if not re.fullmatch(r"[a-z0-9_-]{1,64}", name):
        raise ValueError("A session name is 1 to 64 characters of a-z, 0-9, _ and -")
    if not birth or not birth.isprintable() or any(c.isspace() for c in birth):
        raise ValueError("Supply the session birth exactly as Agents shows it")
    return sha256(("personal\n" + name + "\n" + birth).encode("utf-8")).hexdigest()


def run(args):
    state = args.state.absolute()
    sub = subject(args.session, args.birth)
    install = state / "dev.json"
    private_path(install, stat.S_ISREG)
    agent = json.loads(install.read_text()).get("agent")
    if not agent:
        raise ValueError("This installation does not include the Agents service")
    url = wire(agent)
    token = mcp_credential(issuer(state, "agent"), "agent-mcp", sub)
    tool = os.environ.get("HIRSEL", "hirsel")
    executable = shutil.which(tool)
    if not executable:
        raise ValueError("Install Hirsel or set HIRSEL to the path of its executable")
    cmd = [tool, "mcp", "--url", url, "--credential-env", CREDENTIAL_ENV]
    for entry in OPERATIONS:
        cmd.extend(["--allow", entry])
    os.execve(executable, cmd, {**os.environ, CREDENTIAL_ENV: token})
