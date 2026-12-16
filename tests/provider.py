"""Opt-in operator test for one synthetic model turn. Never part of the default suite."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
import time

from agent import manager, NONE, birth
from installed import drive, owner, workbench
import json

SYSTEM = "Answer the arithmetic question with only the decimal integer. Do not call any tools."
QUESTION = "What is 23 times 17?"
IDENTITY = "personal"
NAME = "check-provider-" + sha256(QUESTION.encode()).hexdigest()[:16]
KEY = sha256((SYSTEM + "\n" + QUESTION).encode()).hexdigest()[:32]


def verify(status, page):
    assert status["active"] == NONE and status["last"]["tag"] == "Some"
    run, phase = status["last"]["value"]
    assert run == 0 and phase["tag"] == "Finished"
    finish = phase["value"]["tag"]
    if finish != "Answered":
        raise RuntimeError(f"Provider turn ended with {finish}")
    assert page["next_pos"] == status["next_pos"]
    entries = [item for _, item in page["entries"]]
    questions = [e["value"] for e in entries if e["tag"] == "User"]
    answers = [e["value"] for e in entries if e["tag"] == "Assistant"]
    assert questions == [QUESTION] and len(answers) == 1
    answer, = answers
    assert not answer["calls"] and answer["text"].strip() == str(23 * 17)
    assert answer["usage"]["input"] > 0 and answer["usage"]["output"] > 0
    return answer["usage"]


def exercise(state, submit):
    record = state / "synthetic-provider.json"
    if submit:
        if record.exists():
            raise SystemExit("The one-turn intent already exists. Use --observe to check it.")
        services = json.loads((state / "dev.json").read_text())
        token = owner.mcp_credential(owner.issuer(state, "accounts"), "accounts", "viewer")
        with drive.bridge(workbench.wire(services["accounts"]), "TEST_ACCOUNTS_CREDENTIAL",
                          ["main/status"], credential=token) as accounts:
            allowance = accounts.call("main/status")
        if allowance["state"]["tag"] != "Enabled" or allowance["used"] >= allowance["limit"]:
            raise SystemExit("Enable a specific model and allowance in Accounts first")
        offer = allowance["offer"]
        with manager(state, IDENTITY, ["create", "inspect", "status", "submit", "sessions"]) as agent:
            assert NAME not in agent.call("main/sessions")
            opened = agent.call("main/create", name=NAME, system={"tag": "Some", "value": SYSTEM},
                                model=offer["model"])
            observed = birth(agent, NAME)
            assert opened["place"] == observed["text"]
            session = {"name": NAME, "expected": observed}
            status = agent.call("main/status", **session)
            assert status["active"] == NONE and status["last"] == NONE
            workbench.save(record, {"place": observed, "request": KEY, "offer": offer})
            result = agent.call("main/submit", session=session, client_key=KEY, text=QUESTION,
                                offer=offer, scope={"tag": "Chat"})
            assert result["run"] == 0
            print("Submitted one synthetic turn with no project attached", flush=True)
    saved = json.loads(record.read_text())
    with manager(state, IDENTITY, ["inspect", "status", "transcript"]) as reader:
        assert birth(reader, NAME) == saved["place"] and saved["request"] == KEY
        session = {"name": NAME, "expected": saved["place"]}
        status = reader.call("main/status", **session)
        while status["active"] != NONE:
            time.sleep(1)
            status = reader.call("main/status", **session)
        assert status["model"] == saved["offer"]["model"]
        assert status["scope"] == {"tag": "Some", "value": {"tag": "Chat"}}
        page = reader.call("main/transcript", session=session, limit=64, **{"from": 0})
        usage = verify(status, page)
        print("Independent transcript read confirmed 391 and no tool calls. Usage", usage, flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group(required=True)
    mode.add_argument("--one-live-turn", action="store_true", help="send a real billable model request")
    mode.add_argument("--observe", action="store_true", help="only inspect an existing result")
    args = cli.parse_args()
    exercise(Path(os.environ["OS_STATE"]), args.one_live_turn)
