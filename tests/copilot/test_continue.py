"""The two agents receive the exchanges they missed, only with the next explicit message."""

from pathlib import Path

import pytest

from tests.conversations.test_codex_sessions import _history, _open
from tests.copilot.stage import Stage, submit, window
from tests.drivers.test_claude_app_tools import BEGIN, END
from tests.profiles.test_profile_launch_api import AUTH
from tests.providers.stage import event, opened, sent
from tests.test_handovers_server import says
from viki_agent.conversations.continuation import MAX_QUOTE_BYTES, Exchange, Gap, split


def test_copilot_to_claude_and_back(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [{"say": "Checked"}]})
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        sid = chat["session_id"]
        event(ws, sent(ws, chat, "Start here"), "turn.done")
        large = "Old details " + "x" * MAX_QUOTE_BYTES
        posted = submit(client, chat, large)
        assert posted.status_code == 202, posted.text
        assert event(ws, [], "turn.done")["data"]["status"] == "success"
        for prompt in ("Review", "Finish"):
            assert event(ws, sent(ws, chat, prompt), "turn.done")["data"]["status"] == "success"

    stage.claude.script = [*BEGIN, says("Run the tests"), END]
    with stage.client() as client, window(client) as ws:
        copilot = _open(ws, sid, existing_only=True)
        claude = opened(ws, "claude")
        posted = submit(client, claude, "What next?", source=copilot)
        assert posted.status_code == 202, posted.text
        assert event(ws, [], "turn.done")["data"]["status"] == "success"
        (child,) = stage.claude.children
        (raw,) = [
            f["message"]["content"] for f in child.process.replayer.seen if f["type"] == "user"
        ]
        question, quote = split(raw)
        assert question == "What next?" and quote
        assert len(raw.rsplit("\n", 1)[-1].encode()) <= MAX_QUOTE_BYTES
        assert isinstance(quote[0], Exchange) and quote[0].user == "Start here"
        assert isinstance(quote[1], Gap)
        assert quote[2:] == (
            Exchange("copilot", "Review", "Checked"),
            Exchange("copilot", "Finish", "Checked"),
        )
        assert len(stage.calls("session/prompt")) == 4

        posted = submit(client, copilot, "Go ahead", source=claude)
        assert posted.status_code == 202, posted.text
        assert event(ws, [], "turn.done")["data"]["status"] == "success"
        raw = stage.calls("session/prompt")[-1]["prompt"][0]["text"]
        assert split(raw) == ("Go ahead", (Exchange("claude", "What next?", "Run the tests"),))
        (row,) = client.get("/api/sessions", headers=AUTH).json()["sessions"]
        assert [part["session_id"] for part in row["parts"]] == [sid, claude["session_id"], sid]
    with stage.client() as client, window(client) as ws:
        page = _history(ws, _open(ws, sid, existing_only=True))
        last = [e["data"] for e in page["events"] if e["type"] == "user.message"][-1]
        assert last["text"] == "Go ahead"
        assert last["earlier"]["messages"] == [
            {"agent": "claude", "user": "What next?", "assistant": "Run the tests"}
        ]
