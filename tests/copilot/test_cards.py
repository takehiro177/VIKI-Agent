"""A command and an edit pass through the installed hook and the window's cards."""

from pathlib import Path

import pytest
from starlette.testclient import WebSocketTestSession

from tests.conversations.test_codex_sessions import _mutate
from tests.copilot.stage import Stage, window
from tests.fake_acp import SESSION, Frame
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S, ident, recv
from tests.providers.stage import event, opened, sent

COMMAND = {"call": "bash", "args": {"command": "echo ready"}}
EDIT = {"call": "create", "args": {"path": "notes.txt", "file_text": "Ready"}}


def answer(ws: WebSocketTestSession, chat: Frame, card: Frame, *, allow: bool) -> list[Frame]:
    key = card["data"]["tool_use_id"]
    frames = _mutate(
        ws,
        chat,
        "permission.respond",
        tool_use_id=key,
        native_request=card["native_request"],
        allow=allow,
    )
    assert frames[-1]["data"]["status"] == "applied", frames
    assert event(ws, frames, "request.answered")["data"]["tool_use_id"] == key
    assert event(ws, frames, "tool.done")["data"]["is_error"] is not allow
    return frames


def test_deny_after_reload_then_allow_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [COMMAND, {"say": "Still here"}]})
    with stage.client() as client:
        with window(client) as ws:
            chat = opened(ws, "copilot")
            sid = chat["session_id"]
            original = event(ws, sent(ws, chat, "Try it"), "permission.requested")
            assert original["data"]["host_command"] == "echo ready"
        with window(client) as ws:
            ws.send_json({"type": "session.open", "session_id": sid, "request_id": ident()})
            snapshot, chat = recv(ws, HANG_GUARD_S), recv(ws, HANG_GUARD_S)
            assert (snapshot["type"], chat["type"]) == ("session.snapshot", "session.synced")
            items = snapshot["data"]["events"]
            (card,) = [f for f in items if f["type"] == "permission.requested"]
            assert card["data"] == original["data"]
            assert card["native_request"] == original["native_request"]
            path = f"/api/v2/sessions/{sid}/requests"
            (pending,) = client.get(path, headers=AUTH).json()["requests"]
            assert pending["tool_use_id"] == card["data"]["tool_use_id"]
            for attempt, allow in enumerate((False, True, False)):
                if attempt:
                    card = event(ws, sent(ws, chat, "Again"), "permission.requested")
                frames = answer(ws, chat, card, allow=allow)
                assert event(ws, frames, "text.done")["data"]["text"] == "Still here"
                assert event(ws, frames, "turn.done")["data"]["status"] == "success"
            assert client.get(path, headers=AUTH).json()["requests"] == []
            assert [f["result"]["outcome"]["optionId"] for f in stage.frames if "result" in f] == [
                "no",
                "yes",
                "no",
            ]


def test_mode_changes_restart_with_the_same_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [EDIT, COMMAND]})
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        for index, mode in enumerate(("ask", "accept_edits", "full_access")):
            if index:
                changed = _mutate(ws, chat, "session.set_mode", mode=mode)
                assert changed[-1]["data"]["status"] == "applied"
                assert stage.processes[-1].returncode is not None
            frames = sent(ws, chat, "Write and run")
            assert event(ws, frames, "session.started")["data"]["mode"] == mode
            assert len(stage.processes) == index + 1
            if mode == "ask":
                card = event(ws, frames, "permission.requested")
                assert "notes.txt" in card["data"]["file_change"]
                frames = answer(ws, chat, card, allow=True)
            assert not event(ws, frames, "tool.done")["data"]["is_error"]
            if mode == "full_access":
                assert event(ws, frames, "turn.done")["data"]["status"] == "success"
                assert not any(f["type"] == "permission.requested" for f in frames)
                assert [f["data"]["is_error"] for f in frames if f["type"] == "tool.done"] == [
                    False,
                    False,
                ]
            else:
                card = event(ws, frames, "permission.requested")
                assert card["data"]["host_command"] == "echo ready"
                frames = answer(ws, chat, card, allow=False)
                assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        assert [p["sessionId"] for p in stage.calls("session/load")] == [SESSION, SESSION]
