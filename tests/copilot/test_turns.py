"""What happens to each message while the agent is still answering."""

from pathlib import Path

import pytest

from tests.conversations.test_codex_sessions import _history, _mutate, _open
from tests.copilot.stage import Stage, submit, window
from tests.fake_acp import SESSION
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, recv
from tests.providers.stage import event, opened, sent


def test_join_stop_send_again_and_close(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The agent finishes the first reply on receipt of the extra message, the second on Stop.
    script = {
        "session/prompt": [
            [{"say": "First"}, {"late": True}],
            [{"say": "Part way"}, {"late": True}],
            [{"say": "Last"}],
        ]
    }
    stage = Stage(tmp_path, monkeypatch, script)
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        sid = chat["session_id"]
        frames = sent(ws, chat, "Start")
        assert event(ws, frames, "text.delta")["data"]["text"] == "First"
        posted = submit(client, chat, "Add a note")
        assert posted.status_code == 202, posted.text
        joined = event(ws, [], "steer.pending")
        assert joined["data"]["text"] == "Add a note"
        frames = []
        assert event(ws, frames, "steer.ended")["data"] == {
            "steer_id": joined["data"]["steer_id"],
            "outcome": "started",
        }
        assert event(ws, frames, "user.message")["data"]["text"] == "Add a note"
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert stage.calls("_session/steering") == [
            {"sessionId": SESSION, "prompt": [{"type": "text", "text": "Add a note"}]}
        ]
        assert len(stage.calls("session/prompt")) == 1

        event(ws, sent(ws, chat, "More"), "text.delta")
        interrupted = _mutate(ws, chat, "turn.interrupt")
        assert event(ws, interrupted, "turn.done")["data"]["status"] == "cancelled"
        assert stage.calls("session/cancel") == [{"sessionId": SESSION}]
        again = sent(ws, chat, "Finish")
        assert event(ws, again, "text.done")["data"]["text"] == "Last"
        assert event(ws, again, "turn.done")["data"]["status"] == "success"
        (process,) = stage.processes
        assert process.returncode is None
        assert _mutate(ws, chat, "session.close")[-1]["data"]["status"] == "applied"
        assert process.returncode is not None
    with stage.client() as client, window(client) as ws:
        events = _history(ws, _open(ws, sid, existing_only=True))["events"]
        assert [e["data"]["text"] for e in events if e["type"] == "user.message"] == [
            "Start",
            "Add a note",
            "More",
            "Finish",
        ]
        assert [e["data"]["status"] for e in events if e["type"] == "turn.done"] == [
            "success",
            "cancelled",
            "success",
        ]


def test_a_message_copilot_cannot_take_waits_for_its_own_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    script = {
        "session/prompt": [[{"say": "Busy"}, {"late": True}], [{"say": "Next"}]],
        "_session/steering": [{"reply": {"outcome": "promptRequired"}}],
    }
    stage = Stage(tmp_path, monkeypatch, script)
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        event(ws, sent(ws, chat, "Start"), "text.delta")
        posted = submit(client, chat, "Wait for me")
        assert posted.status_code == 202, posted.text
        first = []
        assert event(ws, first, "turn.done")["data"]["status"] == "success"
        pending = event(ws, first, "steer.pending")["data"]
        next_turn = []
        assert event(ws, next_turn, "steer.ended")["data"] == {
            "steer_id": pending["steer_id"],
            "outcome": "started",
        }
        assert event(ws, next_turn, "user.message")["data"]["text"] == "Wait for me"
        assert event(ws, next_turn, "text.done")["data"]["text"] == "Next"
        assert event(ws, next_turn, "turn.done")["data"]["status"] == "success"
        assert len(stage.calls("_session/steering")) == 1
        assert [p["prompt"][0]["text"] for p in stage.calls("session/prompt")] == [
            "Start",
            "Wait for me",
        ]
        assert _mutate(ws, chat, "session.close")[-1]["data"]["status"] == "applied"
    with stage.client() as client, window(client) as ws:
        reopened = _open(ws, chat["session_id"], existing_only=True)
        messages = [e for e in _history(ws, reopened)["events"] if e["type"] == "user.message"]
        assert [e["data"]["text"] for e in messages] == ["Start", "Wait for me"]


def test_a_message_cannot_join_without_a_writable_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [{"say": "Working"}, {"hang": True}]})
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        event(ws, sent(ws, chat, "Start"), "text.delta")
        stage.log(chat["session_id"]).unlink()
        posted = submit(client, chat, "Keep this")
        assert posted.status_code == 202, posted.text
        while (frame := recv(ws, HANG_GUARD_S))["type"] != "error":
            assert frame["type"] != "user.message"
        assert "record" in frame["data"]["message"]
        assert not stage.calls("_session/steering")
