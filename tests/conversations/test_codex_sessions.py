"""A window can use both agents and reopen Codex history without a provider account."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient, WebSocketTestSession

from tests.profiles.test_profile_launch_api import HANG_GUARD_S, TOKEN, Rig, authed, ident, recv
from viki_agent import session
from viki_agent.app.codex_login import CodexLogin
from viki_agent.conversations.codex import CodexConversations
from viki_agent.conversations.drafts import draft_scope
from viki_agent.drivers.base import Answer
from viki_agent.events import Event, ModelOption, SessionStarted, TextDone, TurnDone, Usage
from viki_agent.server import create_app

NATIVE_ID = "018d1234-7777-7999-8aaa-123456789012"


def _client(rig: Rig) -> TestClient:
    return TestClient(
        create_app(
            config=rig.config,
            token=TOKEN,
            manager=rig.manager(),
            catalog=rig.catalog,
            static_dir=None,
            workspaces=rig.workspaces,
            settings=rig.settings,
            readiness=rig.readiness,
            codex_login=CodexLogin(rig.data),
        ),
        base_url="http://127.0.0.1:8765",
    )


class FakeCodex:
    def __init__(
        self,
        model: str | None,
        thread_id: str | None,
        save_thread: Callable[[str], None],
        emit: Callable[[Event], None],
    ) -> None:
        self.model = model or "gpt-example"
        self.thread_id = thread_id
        self.save_thread = save_thread
        self.emit = emit
        self.alive = False
        self.busy = False
        self.pid = None

    async def open(self) -> SessionStarted:
        self.alive = True
        return SessionStarted(
            model=self.model,
            mode="read-only",
            effort="",
            commands=[],
            agents=[],
            models=[ModelOption(value=self.model, label=self.model)],
            cli_version="0.166.0",
            resumed=self.thread_id is not None,
        )

    async def send(self, text: str, /) -> None:
        if self.thread_id is None:
            self.save_thread(NATIVE_ID)
            self.thread_id = NATIVE_ID
        self.emit(TextDone(block_id=ident(), text=f"Codex received {text}"))
        self.emit(TurnDone(status="success", usage=Usage()))

    async def interrupt(self) -> None:
        pass

    def respond(self, tool_use_id: str, answer: Answer) -> bool:
        return False

    def pending(self) -> list[str]:
        return []

    async def set_model(self, model: str) -> None:
        self.model = model

    async def close(self) -> None:
        self.alive = False


def _open(ws: WebSocketTestSession, sid: str, **fields: Any) -> dict[str, Any]:
    request = ident()
    ws.send_json({"type": "session.open", "session_id": sid, "request_id": request, **fields})
    frame = recv(ws, HANG_GUARD_S)
    if frame["type"] == "session.snapshot":
        frame = recv(ws, HANG_GUARD_S)
        assert frame["type"] == "session.synced"
    assert frame["request_id"] == request
    return frame


def _mutate(
    ws: WebSocketTestSession, synced: dict[str, Any], kind: str, **fields: Any
) -> list[dict[str, Any]]:
    command = ident()
    ws.send_json(
        {
            "type": kind,
            "session_id": synced["session_id"],
            "generation": synced["generation"],
            "command_id": command,
            **fields,
        }
    )
    frames = []
    while (frame := recv(ws, HANG_GUARD_S)).get("command_id") != command:
        frames.append(frame)
    return [*frames, frame]


def test_window_selects_codex_and_reopens_the_same_thread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    actors: list[FakeCodex] = []

    def factory(
        exe: Path,
        cwd: Path,
        *,
        home: Path,
        model: str | None,
        thread_id: str | None,
        save_thread: Callable[[str], None],
        emit: Callable[[Event], None],
        writable: bool,
    ) -> FakeCodex:
        assert exe == tmp_path / "codex.exe"
        assert cwd == rig.vault and home == rig.data / "codex"
        assert not writable
        driver = FakeCodex(model, thread_id, save_thread, emit)
        actors.append(driver)
        return driver

    async def read(_service: CodexConversations, method: str, params: dict[str, Any]) -> dict:
        if method == "thread/list":
            return {
                "data": [
                    {"id": NATIVE_ID, "preview": "Original question"},
                    {"id": ident(), "preview": "A different native chat"},
                ]
            }
        assert method == "thread/turns/list" and params["threadId"] == NATIVE_ID
        return {
            "data": [
                {
                    "id": ident(),
                    "status": "completed",
                    "startedAt": 1000,
                    "items": [{"type": "agentMessage", "id": "answer", "text": "Previous reply"}],
                }
            ],
            "nextCursor": "opaque-page",
        }

    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(session, "CodexDriver", factory)
    monkeypatch.setattr(CodexConversations, "_read", read)
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        codex = _open(ws, sid, provider="codex", expected_model="gpt-example")
        assert codex["data"] == {"provider": "codex", "model": "gpt-example"}
        assert not actors  # A pending draft has no model usage or native thread.
        frames = _mutate(ws, codex, "turn.send", text="Original question")
        assert frames[0]["type"] == "session.started"
        assert frames[0]["data"]["provider"] == "codex"
        assert frames[-1]["data"]["status"] == "applied"
        assert not rig.drivers
        assert _open(ws, sid, provider="claude")["type"] == "session.open.refused"
        assert _open(ws, ident(), provider="claude")["data"] == {}
        assert rig.drivers  # The two providers coexist in one VIKI window.
    assert all(not actor.alive for actor in actors)

    with _client(rig) as client:
        listing = client.get("/api/sessions", headers={"Authorization": f"Bearer {TOKEN}"})
        rows = listing.json()["sessions"]
        assert [(row["session_id"], row["title"], row["provider"]) for row in rows] == [
            (sid, "Original question", "codex")
        ]
        with authed(client) as ws:
            reopened = _open(ws, sid, existing_only=True)
            assert reopened["data"] == codex["data"]
            ws.send_json(
                {
                    "type": "history.more",
                    "session_id": sid,
                    "generation": reopened["generation"],
                    "request_id": ident(),
                }
            )
            history = recv(ws, HANG_GUARD_S)
            assert history["type"] == "history.page"
            assert history["data"]["events"][1]["data"]["text"] == "Previous reply"
            assert history["data"]["next_before_uuid"] != "opaque-page"
            frames = _mutate(ws, reopened, "turn.send", text="Continue")
            assert frames[0]["data"]["resumed"] is True
    assert len(actors) == 2 and actors[-1].thread_id == NATIVE_ID


def test_a_foreign_scope_binding_refuses_without_falling_back_to_claude(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    store = rig.state.store
    store.create_codex_session(sid, draft_scope(tmp_path / "another"), None, "2000-01-01")
    store.bind_codex_thread(sid, NATIVE_ID)
    with _client(rig) as client, authed(client) as ws:
        assert _open(ws, sid)["type"] == "session.open.refused"
        assert _open(ws, sid, provider="codex")["type"] == "session.open.refused"
    assert not rig.drivers


def test_a_bound_draft_reopens_without_a_native_thread(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    rig.state.store.create_codex_session(sid, draft_scope(rig.vault), "gpt-example", "2000-01-01")
    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"] == {"provider": "codex", "model": "gpt-example"}
        assert not rig.drivers
