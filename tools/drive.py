"""Small synchronous client for the installed Hirsel MCP bridge."""

from __future__ import annotations

import json
import os
import subprocess
from contextlib import contextmanager
from urllib.parse import quote, urlsplit


class Refused(Exception):
    def __init__(self, outcome):
        self.outcome = outcome
        super().__init__(json.dumps(outcome, ensure_ascii=False))


class Unconfirmed(Exception):
    """The owner may have committed. Inspect state before attempting another write."""


def endpoint(value):
    url = urlsplit(value)
    if (url.username is not None or not url.hostname or url.fragment or url.query
            or url.port == 0 or any(c.isspace() for c in value) or '\\' in value):
        raise ValueError("Supply the Place Wire URL without credentials or query parameters")
    if url.scheme == "ws":
        if url.hostname != "127.0.0.1" and url.hostname != "localhost" and not url.hostname.endswith(".localhost"):
            raise ValueError("Use wss:// for non-local Places")
    elif url.scheme != "wss":
        raise ValueError("A Place endpoint must use wss:// or local ws://")
    return value


class Session:
    def __init__(self, proc):
        self.proc = proc
        self.serial = 0

    def _send(self, message):
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", **message}, separators=(",", ":")) + "\n")
        self.proc.stdin.flush()

    def request(self, method, params):
        self.serial += 1
        self._send({"id": self.serial, "method": method, "params": params})
        for line in self.proc.stdout:
            response = json.loads(line)
            if "id" not in response:
                continue
            if response["id"] != self.serial or response.get("jsonrpc") != "2.0":
                raise ValueError("Mismatched MCP response")
            if "error" in response:
                raise Refused(response["error"])
            return response["result"]
        raise EOFError("The Hirsel MCP bridge closed unexpectedly")

    def initialize(self):
        info = self.request("initialize", {
            "protocolVersion": "2025-11-25",
            "clientInfo": {"name": "hirsel-os", "version": "1"},
            "capabilities": {},
        })
        if info.get("protocolVersion") != "2025-11-25":
            raise ValueError("Unsupported MCP protocol version")
        self._send({"method": "notifications/initialized"})

    def call(self, operation, /, **arguments):
        try:
            result = self.request("tools/call", {"name": operation.replace("/", "."), "arguments": arguments})
            fate = result["structuredContent"]
            if fate["tag"] in ("InDoubt", "LocallyUnknown", "Abandoned"):
                raise Unconfirmed(fate["tag"])
            if result.get("isError") or fate["tag"] != "Returned":
                raise Refused(fate)
            value = fate["value"]
            if value["tag"] == "Error":
                error = value["value"]
                inner = error
                while isinstance(inner, dict) and "tag" in inner:
                    if inner["tag"] == "InDoubt":
                        raise Unconfirmed(operation)
                    inner = inner.get("value")
                raise Refused(error)
            if value["tag"] != "Ok":
                raise ValueError("Unexpected Place result")
            return value["value"]
        except (OSError, EOFError, KeyError, TypeError, ValueError) as error:
            raise Unconfirmed(f"Missing reliable outcome for {operation}") from error

    def read(self, entry, *args):
        return self.cut(entry, *args)["value"]

    def cut(self, entry, *args):
        uri = "hirsel://place/" + entry
        if args:
            (arg,) = args
            uri += "?args=" + quote(json.dumps(arg, separators=(",", ":")), safe="")
        response = self.request("resources/read", {"uri": uri})
        (item,) = response["contents"]
        if item["uri"] != uri:
            raise ValueError("Mismatched MCP resource")
        cut = json.loads(item["text"])
        if cut.get("tag") != "Cut" or cut.get("complete") is not True:
            raise ValueError("Missing complete query result")
        return cut


@contextmanager
def bridge(url, credential_env, allowed, *, credential=None, timeout_ms=None):
    if not (os.environ.get(credential_env) if credential is None else credential):
        raise ValueError(f"{credential_env} must contain a hex-encoded Place credential")
    command = [os.environ.get("HIRSEL", "hirsel"), "mcp", "--url", endpoint(url),
               "--credential-env", credential_env]
    if timeout_ms is not None:
        command.extend(["--set", f"cli.call_timeout_ms={timeout_ms}"])
    for entry in sorted(set(allowed)):
        command.extend(["--allow", entry])
    env = None if credential is None else {**os.environ, credential_env: credential}
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8", env=env) as proc:
        session = Session(proc)
        try:
            session.initialize()
            yield session
        finally:
            proc.stdin.close()
        if proc.wait() != 0:
            raise OSError("Hirsel MCP bridge did not exit cleanly")
