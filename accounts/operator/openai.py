"""Owner-only Sign in with ChatGPT. No Hub, agent or web bundle receives a token."""
from __future__ import annotations

from contextlib import contextmanager, nullcontext
import fcntl
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import re
import secrets
import select
import stat
import sys
import termios
import time
from urllib.parse import parse_qs, urlencode, urlsplit
import uuid
import webbrowser

from owner import ROOT, b64, private_path

AUTH = "https://auth.openai.com"
API = "https://api.openai.com/v1"
CLIENT = "dynamic_agent_client"
DIRECT = "chatgpt.tokens.use.direct"
IDENTITY = "openid profile email"
PLAN = f"{IDENTITY} offline_access resource.invoke {DIRECT}"
TERMINAL = {"invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
            "refresh_token_invalidated", "refresh_token_reused"}


class Failed(ValueError):
    """Only fixed messages, never URLs, claims, codes or response bodies."""


class ProviderError(Failed):
    def __init__(self, status, code=None):
        self.status = status
        self.code = code
        if code == "invalid_client":
            message = "OpenAI rejected the HirselOS client registration (invalid_client)."
        else:
            message = f"OpenAI returned HTTP {status}." if status else "Could not reach OpenAI over HTTPS."
        super().__init__(message)


def require(ok, message="OpenAI returned an invalid response."):
    if not ok:
        raise Failed(message)


def request(url, *, form=None, bearer=None, empty=False):
    """Use only the two first-party origins. Never follow a redirect with credentials."""
    parts = urlsplit(url)
    origin = API if bearer is not None else AUTH
    require(url.startswith(origin + "/") and not parts.fragment and not parts.query and url.isascii())
    headers = {"Accept": "application/json", "User-Agent": "HirselOS"}
    data = None
    if form is not None:
        data = urlencode(form).encode("ascii")
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    if bearer is not None:
        headers["Authorization"] = "Bearer " + bearer
    conn = http.client.HTTPSConnection(parts.hostname, timeout=15)
    try:
        conn.request("GET" if data is None else "POST", parts.path, body=data, headers=headers)
        response = conn.getresponse()
        raw = response.read(2**20 + 1)
        require(len(raw) <= 2**20)
        if response.status != 200:
            try:
                error = json.loads(raw).get("error")
                code = error.get("code") if isinstance(error, dict) else error
            except (ValueError, AttributeError):
                code = None
            raise ProviderError(response.status, code if isinstance(code, str) else None)
        if empty:
            require(not raw)
            return
        try:
            result = json.loads(raw)
        except ValueError:
            raise Failed("Invalid JSON from OpenAI.") from None
        require(isinstance(result, dict))
        return result
    except (OSError, http.client.HTTPException):
        raise ProviderError(0) from None
    finally:
        conn.close()


def discovery(field):
    data = request(AUTH + "/.well-known/openid-configuration")
    uri = data.get(field)
    require(data.get("issuer") == AUTH and isinstance(uri, str) and uri.startswith(AUTH + "/"),
            "OpenAI discovery did not confirm the expected issuer and endpoint.")
    return uri


def jwt_module():
    try:
        import jwt
        if hasattr(jwt, "PyJWK"):
            return jwt
    except ImportError:
        pass
    raise Failed("Install PyJWT[crypto] 2.x in the operator's Python environment for OpenAI sign-in.")


def validate(token, client, nonce, subject):
    jwt = jwt_module()
    try:
        header = jwt.get_unverified_header(token)
        require(header.get("alg") == "RS256" and header.get("kid") and not header.get("crit"))
        keys = request(discovery("jwks_uri"))["keys"]
        matches = [key for key in keys if key.get("kid") == header["kid"] and key.get("kty") == "RSA"
                   and key.get("use", "sig") == "sig" and key.get("alg", "RS256") == "RS256"]
        require(len(matches) == 1)
        key = jwt.PyJWK.from_dict(matches[0], algorithm="RS256").key
        claims = jwt.decode(token, key, algorithms=["RS256"], issuer=AUTH, audience=client,
                            options={"require": ["iss", "aud", "exp", "sub"]})
        require(claims["iss"] == AUTH and claims.get("azp", client) == client)
        if isinstance(claims["aud"], list) and len(claims["aud"]) > 1:
            require(claims.get("azp") == client)
        if nonce is not None:
            require(claims.get("nonce") == nonce)
        require(isinstance(claims["sub"], str) and claims["sub"])
        require(subject is None or subject == claims["sub"],
                "This is a different OpenAI account. Choose a new account label.")
        return claims
    except (jwt.PyJWTError, TypeError, KeyError, AttributeError, OverflowError):
        raise Failed("OpenAI identity verification failed. No account was switched.") from None


def token_set(reply, client, previous, nonce=None):
    """Validate a whole replacement before changing the saved registration."""
    scope = reply.get("scope")
    require(scope is None or isinstance(scope, str))
    scopes = scope.split() if scope is not None else (previous["scopes"] if nonce is None else [])
    identity = reply.get("id_token")
    identity_expiry = previous.get("expires_at")
    if nonce is not None or identity is not None:
        require(isinstance(identity, str))
        claims = validate(identity, client, nonce, previous.get("subject"))
        identity_expiry = int(claims["exp"])
        subject, email = claims["sub"], claims.get("email", "")
        require(isinstance(email, str))
    else:
        identity, subject, email = previous["id_token"], previous["subject"], previous["email"]
    saved = dict(client_id=client, subject=subject, email=email, id_token=identity, scopes=scopes)
    if DIRECT not in scopes:
        # Identity-only authorization needs no inference bearer credential.
        saved["expires_at"] = identity_expiry
    else:
        require(isinstance(reply.get("token_type"), str) and reply["token_type"].lower() == "bearer")
        require(isinstance(reply.get("access_token"), str) and re.fullmatch(r"[!-~]+", reply["access_token"]))
        require(type(reply.get("expires_in")) is int and reply["expires_in"] > 0)
        saved.update(access_token=reply["access_token"], expires_at=int(time.time()) + reply["expires_in"])
    if "refresh_token" in reply or DIRECT in scopes or nonce is None:
        require(isinstance(reply.get("refresh_token"), str) and re.fullmatch(r"[!-~]+", reply["refresh_token"]))
        saved["refresh_token"] = reply["refresh_token"]
    return saved


@contextmanager
def vault(state):
    from workbench import save
    require(not state.resolve().is_relative_to(ROOT), "Use private state outside the source tree.")
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    private_path(state, stat.S_ISDIR)
    directory = state / "accounts-openai"
    directory.mkdir(mode=0o700, exist_ok=True)
    private_path(directory, stat.S_ISDIR)
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Failed("Another OpenAI account operation is in progress.") from None
        path = directory / "registrations.json"
        if path.exists() or path.is_symlink():
            private_path(path, stat.S_ISREG)
            data = json.loads(path.read_bytes())
        else:
            data = dict(host=uuid.uuid4().urn, accounts={})
            save(path, data)

        def commit():
            save(path, data, replace=True)
            os.fsync(fd)

        yield data, commit
    finally:
        os.close(fd)


def authorization(host, redirect, previous):
    verifier = secrets.token_urlsafe(48)
    params = dict(client_id=previous.get("client_id", CLIENT), ext_agent_host_id=host,
                  redirect_uri=redirect, resource=API, response_type="code",
                  scope=PLAN,
                  state=secrets.token_urlsafe(), nonce=secrets.token_urlsafe(),
                  code_challenge_method="S256", code_challenge=b64(hashlib.sha256(verifier.encode()).digest()))
    if params["client_id"] == CLIENT:
        params["agent_name_hint"] = "HirselOS"
    elif "scopes" in previous and DIRECT not in previous["scopes"]:
        params["prompt"] = "consent"
    return params, verifier


def exchange(params, verifier, previous, fields):
    if fields.get("error") == "invalid_client":
        raise ProviderError(400, "invalid_client")
    require("error" not in fields, "OpenAI sign-in was declined or interrupted.")
    client = fields.get("client_id", params["client_id"])
    require(re.fullmatch(r"oaiapp_[A-Za-z0-9_-]+", client) and params["client_id"] in (CLIENT, client),
            "OpenAI did not confirm the expected client registration.")
    require(fields.get("code"), "No authorization code was returned.")
    reply = request(AUTH + "/api/accounts/oauth/token", form=dict(
        grant_type="authorization_code", client_id=client, code=fields["code"], code_verifier=verifier,
        redirect_uri=params["redirect_uri"], resource=API))
    return token_set(reply, client, previous, params["nonce"])


def callback_fields(url, params):
    """A pasted redirect is data. Never make an HTTP request to a supplied URL."""
    prefix = params["redirect_uri"] + "?"
    if not url.startswith(prefix) or len(url) > 8192 or "#" in url or not re.fullmatch(r"[!-~]+", url):
        return None
    try:
        query = parse_qs(url[len(prefix):], keep_blank_values=True, max_num_fields=16, errors="strict")
    except ValueError:
        return None
    if any(len(v) != 1 for v in query.values()) or query.get("state") != [params["state"]]:
        return None
    return {k: v[0] for k, v in query.items()}


@contextmanager
def private_input(stream):
    if not stream.isatty():
        yield stream
        return
    original = termios.tcgetattr(stream)
    hidden = original.copy()
    hidden[3] &= ~termios.ECHO
    termios.tcsetattr(stream, termios.TCSAFLUSH, hidden)
    try:
        yield stream
    finally:
        termios.tcsetattr(stream, termios.TCSAFLUSH, original)
        print(file=sys.stderr)


def login(data, label, commit, *, port=0, launch=True, remote=False):
    jwt_module()
    accounts = data["accounts"]
    previous = accounts.get(label, {})
    start = "/" + secrets.token_urlsafe(24)
    done = False
    failure = None

    def finish(fields):
        record = exchange(params, verifier, previous, fields)
        require(all(name == label or item["client_id"] != record["client_id"]
                    for name, item in accounts.items()), "Select the existing account label to sign in.")
        accounts[label] = record
        commit()

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # The request line can contain a one-use code.

        def reply(self, status, message):
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(("<!doctype html><meta charset=utf-8><title>HirselOS Accounts</title>"
                              "<h1>HirselOS Accounts</h1>" + message).encode())

        def do_GET(self):
            nonlocal done, failure
            if self.headers.get_all("Host") != [authority] or len(self.path) > 8192:
                return self.reply(400, "Invalid request.")
            if self.path == start:
                from html import escape
                return self.reply(200, "<p>Review permission to use your ChatGPT plan with HirselOS. Agents receive no access.</p>"
                                  f'<a href="{escape(target)}">Continue with ChatGPT</a>')
            if not self.path.startswith("/auth/callback?"):
                return self.reply(404, "Unknown request.")
            fields = callback_fields(origin + self.path, params)
            if fields is None:
                return self.reply(400, "Invalid sign-in state.")
            done = True
            failure = Failed("Sign-in was interrupted.")
            try:
                finish(fields)
                failure = None
            except (ValueError, OSError, KeyError, TypeError) as exc:
                failure = exc if isinstance(exc, Failed) else Failed("Could not verify or store this sign-in.")
                return self.reply(400, "Sign-in failed. Check your HirselOS terminal.")
            permission = ("ChatGPT plan access granted. Agents still have no access. "
                          '<a href="https://chatgpt.com/settings/usage">Manage usage</a>'
                          if DIRECT in accounts[label]["scopes"] else "ChatGPT plan access is off.")
            return self.reply(200, f"<p>Signed in to OpenAI. {permission}</p><p>You can close this tab.</p>")

    class Listener(HTTPServer):
        def get_request(self):
            sock, addr = super().get_request()
            sock.settimeout(3)
            return sock, addr

        def handle_error(self, *args):
            nonlocal done, failure
            # BaseServer would write a traceback containing provider details.
            if not isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError, TimeoutError)):
                done = True
                failure = Failed("Could not complete the OpenAI sign-in callback.")

    with Listener(("127.0.0.1", port), Callback) as server:
        authority = f"127.0.0.1:{server.server_port}"
        origin = "http://" + authority
        params, verifier = authorization(data["host"], origin + "/auth/callback", previous)
        target = AUTH + "/api/accounts/authorize?" + urlencode(params)
        with private_input(sys.stdin) if remote else nullcontext() as stream:
            if remote:
                print("Continue with ChatGPT to review plan access on your browser device\n" + target, file=sys.stderr)
                print("After sign-in the page may fail to load. Paste the full redirect URL here and press Enter.",
                      file=sys.stderr, flush=True)
            else:
                print("Open this local page to continue with ChatGPT", origin + start, file=sys.stderr, flush=True)
                if launch:
                    webbrowser.open(origin + start)
            pending = b""
            deadline = time.monotonic() + 300
            while not done:
                remaining = deadline - time.monotonic()
                require(remaining > 0, "Sign-in expired. Start a new login.")
                ready, _, _ = select.select([server, stream] if remote else [server], [], [], remaining)
                if server in ready:
                    server.handle_request()
                    continue
                if stream not in ready:
                    continue
                chunk = os.read(stream.fileno(), 8194)
                require(chunk or pending, "Missing redirect URL.")
                pending += chunk or b"\n"
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    fields = callback_fields(line.strip().decode("ascii", "replace"), params)
                    if fields is not None:
                        return finish(fields)
                    print("That URL does not match this login. Paste the full redirect URL.", file=sys.stderr, flush=True)
                require(len(pending) <= 8193, "Redirect URL too long.")
        if failure:
            raise failure


def disconnect(accounts, label, commit):
    old = accounts[label]
    accounts[label] = {k: old[k] for k in ("client_id", "subject", "email")}
    commit()


def logout(accounts, label, commit):
    record = accounts[label]
    if "refresh_token" not in record:
        disconnect(accounts, label, commit)
        return
    try:
        for pause in (0, 1, 2):
            time.sleep(pause)
            try:
                request(discovery("revocation_endpoint"), form=dict(client_id=record["client_id"],
                        token=record["refresh_token"], token_type_hint="refresh_token"), empty=True)
                return
            except ProviderError as exc:
                if exc.status and exc.status < 500 or pause == 2:
                    raise
    except Failed:
        raise Failed("Signed out locally. Remote revocation was not confirmed. Disconnect HirselOS in ChatGPT Settings.") from None
    finally:
        disconnect(accounts, label, commit)


def models(accounts, label, commit):
    record = accounts[label]
    require(DIRECT in record.get("scopes", []), "ChatGPT plan access is off. Run openai login and review consent.")
    if record["expires_at"] <= time.time() + 60:
        try:
            reply = request(AUTH + "/api/accounts/oauth/token", form=dict(
                grant_type="refresh_token", client_id=record["client_id"],
                refresh_token=record["refresh_token"], resource=API))
        except ProviderError as exc:
            if exc.code in TERMINAL:
                disconnect(accounts, label, commit)
                raise Failed("OpenAI requires a new sign-in for this account.") from None
            raise
        record = token_set(reply, record["client_id"], record)
        accounts[label] = record
        commit()
    require(DIRECT in record["scopes"], "ChatGPT plan access is off. Run openai login and review consent.")
    result = request(API + "/models", bearer=record["access_token"])
    require(isinstance(result.get("models"), list))
    visible = []
    for model in result["models"]:
        require(isinstance(model, dict))
        if model.get("visibility") == "list":
            require(isinstance(model.get("slug"), str) and isinstance(model.get("display_name"), str))
            visible.append({"slug": model["slug"], "name": model["display_name"]})
    return visible


def summary(record):
    if "id_token" not in record or (record["expires_at"] <= time.time() and "refresh_token" not in record):
        return {"signed_in": False}
    return dict(signed_in=True, email=record["email"], plan_consent=DIRECT in record["scopes"],
                expires_at=record["expires_at"], agent_access=False)


def view_status(state):
    """Read the last atomic snapshot without acquiring the interactive login lock."""
    directory = state / "accounts-openai"
    path = directory / "registrations.json"
    try:
        private_path(state, stat.S_ISDIR)
        private_path(directory, stat.S_ISDIR)
        private_path(path, stat.S_ISREG)
        accounts = json.loads(path.read_bytes())["accounts"]
    except FileNotFoundError:
        return "disconnected"
    signed_in = [summary(record) for record in accounts.values()]
    if any(item.get("plan_consent") for item in signed_in):
        return "connected"
    return "identity" if any(item["signed_in"] for item in signed_in) else "disconnected"


def execute(args, *, state):
    if args.operation == "status" and getattr(args, "view", False):
        print(json.dumps({"connection": view_status(state)}))
        return
    label = args.account
    require(re.fullmatch(r"[a-z0-9_-]{1,48}", label), "Use a short lowercase account label.")
    with vault(state) as (data, commit):
        accounts = data["accounts"]
        if args.operation == "status":
            print(json.dumps({name: summary(record) for name, record in accounts.items()}))
            return
        if args.operation == "login":
            require(0 <= args.port <= 65535, "Invalid loopback port.")
            login(data, label, commit, port=args.port, launch=not args.no_browser, remote=args.remote)
        else:
            require(label in accounts, "No such account. Run openai login first.")
            if args.operation == "logout":
                logout(accounts, label, commit)
            elif args.operation == "models":
                print(json.dumps(models(accounts, label, commit)))
                return
        print(json.dumps({label: summary(accounts[label])}))


def commands(parser):
    parser.set_defaults(execute=execute, account="personal")
    actions = parser.add_subparsers(dest="operation", required=True)
    sign_in = actions.add_parser("login", help="sign in and request ChatGPT plan consent")
    mode = sign_in.add_mutually_exclusive_group()
    mode.add_argument("--no-browser", action="store_true", help="print the local sign-in page without opening it")
    mode.add_argument("--remote", action="store_true", help="open OpenAI on another device and paste the redirect here")
    sign_in.add_argument("--port", type=int, default=0, help="loopback port, automatically selected by default")
    status = actions.add_parser("status", help="list saved registrations without showing credentials")
    status.add_argument("--view", action="store_true", help="only report whether a sign-in and plan consent exist")
    for action in (sign_in, actions.add_parser("models", help="read the account's visible ChatGPT models"),
                   actions.add_parser("logout", help="revoke this session and clear its local tokens")):
        action.add_argument("--account", default="personal", help="separate local label for each user and workspace")
