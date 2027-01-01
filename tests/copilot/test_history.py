"""The window reads the chat even when no Copilot process is running."""

import json
from pathlib import Path

import pytest

from tests.conversations.test_codex_sessions import _history, _open
from tests.copilot.stage import Stage, window
from tests.fake_acp import SESSION
from tests.profiles.test_profile_launch_api import AUTH
from tests.providers.stage import event, opened, sent
from viki_agent import session
from viki_agent.drivers import own_chats
from viki_agent.drivers.kit import chat_log


def test_start_stream_find_and_resume(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stamp = "2026-01-01T00:00:00.000Z"
    for module, name in ((session, "now_iso"), (own_chats, "now_iso"), (chat_log, "_now")):
        monkeypatch.setattr(module, name, lambda: stamp)
    script = {
        "session/load": [{"say": "Old reply replayed by the program"}],
        "session/prompt": [{"say": "One "}, {"say": "two"}],
    }
    stage = Stage(tmp_path, monkeypatch, script)
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        sid = chat["session_id"]
        assert chat["data"]["mode"] == "ask"
        assert _history(ws, chat)["events"] == []
        menu = client.get(f"/api/v2/sessions/{sid}/inventory?skills=copilot", headers=AUTH)
        assert menu.status_code == 409 and menu.json()["error"]["code"] == "unavailable"
        assert not stage.processes
        frames = sent(ws, chat, "Count to two")
        start = event(ws, frames, "session.started")["data"]
        assert (start["provider"], start["mode"], start["resumed"]) == ("copilot", "ask", False)
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert [f["data"]["text"] for f in frames if f["type"] == "text.delta"] == ["One ", "two"]
        assert event(ws, frames, "text.done")["data"]["text"] == "One two"
        assert stage.calls("session/prompt") == [
            {"sessionId": SESSION, "prompt": [{"type": "text", "text": "Count to two"}]}
        ]
        saved = stage.rig.state.store.provider_session(sid, "copilot")
        assert saved and saved["thread_id"] == SESSION
    assert stage.log(sid).is_file()
    stamp = "2026-01-01T00:00:01.000Z"
    with stage.client() as client, window(client) as ws:
        (row,) = client.get("/api/sessions", headers=AUTH).json()["sessions"]
        assert (row["session_id"], row["provider"], row["title"]) == (
            sid,
            "copilot",
            "Count to two",
        )
        again = _open(ws, sid, existing_only=True)
        assert again["data"]["provider"] == "copilot"
        page = _history(ws, again)
        assert page["next_before_uuid"] is None
        assert [e["type"] for e in page["events"]] == [
            "user.message",
            "turn.started",
            "text.done",
            "turn.done",
        ]
        user, _, reply, done = [e["data"] for e in page["events"]]
        assert (user["text"], reply["text"], done["status"]) == (
            "Count to two",
            "One two",
            "success",
        )
        assert len(stage.processes) == 1 and stage.processes[0].returncode is not None
        frames = sent(ws, again, "Repeat")
        assert event(ws, frames, "session.started")["data"]["resumed"]
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert [f["data"]["text"] for f in frames if f["type"] == "text.done"] == ["One two"]
        assert [p["sessionId"] for p in stage.calls("session/load")] == [SESSION]
        assert len(stage.calls("session/new")) == 1
        assert stage.calls("session/prompt")[-1] == {
            "sessionId": SESSION,
            "prompt": [{"type": "text", "text": "Repeat"}],
        }
        # The window already has the live turn. History must stop just before it.
        assert _history(ws, again) == page


def test_interrupted_record_then_missing_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [{"say": "So far"}]})
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        sid = chat["session_id"]
        event(ws, sent(ws, chat, "Report"), "turn.done")
    path = stage.log(sid)
    lines = path.read_bytes().splitlines(keepends=True)
    assert json.loads(lines[-1])["type"] == "turn.done"
    # The app died during the last write, before the line was complete.
    path.write_bytes(b"".join(lines[:-1]) + lines[-1][:10])
    with stage.client() as client, window(client) as ws:
        events = _history(ws, _open(ws, sid, existing_only=True))["events"]
        assert events[-2]["data"]["text"] == "So far"
        assert events[-1]["type"] == "turn.done" and events[-1]["data"]["status"] == "cancelled"
    path.unlink()
    with stage.client() as client, window(client) as ws:
        page = _history(ws, _open(ws, sid, existing_only=True))
        assert page.get("error") == "transcript_missing", page
        assert len(stage.processes) == 1
