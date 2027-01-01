"""A window can use both agents and reopen Codex history without a provider account."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any, Literal
from unittest.mock import AsyncMock, Mock

import pytest
from starlette.testclient import TestClient, WebSocketTestSession

from tests.conversations.test_session import watch
from tests.profiles.test_profile_launch_api import (
    HANG_GUARD_S,
    TOKEN,
    WRITE,
    Rig,
    authed,
    ident,
    recv,
)
from tests.test_codex_driver import (
    TURN,
    WORKSPACE,
    _call,
    _command_request,
    _hello,
    _notify,
    _question,
    _reply,
    _setup,
    _spawn,
    _start_result,
)
from tests.vaults.test_vault_excerpts import ACTIVE, part, vault
from viki_agent import server, session
from viki_agent.code.projects import ProjectService
from viki_agent.conversations import codex
from viki_agent.conversations.codex import CodexConversations
from viki_agent.conversations.continuation import Exchange, quote
from viki_agent.conversations.drafts import draft_scope
from viki_agent.conversations.turn_parts import render_excerpt_block
from viki_agent.drivers import roster
from viki_agent.drivers.base import Answer, StartError
from viki_agent.drivers.codex import account as codex_account
from viki_agent.drivers.codex import chats
from viki_agent.drivers.codex.account import CodexAccount
from viki_agent.drivers.codex.record import CODEX
from viki_agent.events import Event, ModelOption, SessionStarted, TextDone, TurnDone, Usage
from viki_agent.messaging.bot_fence import WriteFence
from viki_agent.messaging.bot_usage import BotUsage
from viki_agent.profiles.profile_launch import ProfileLaunchService
from viki_agent.server import create_app
from viki_agent.storage import ProviderSessionRow, StateError
from viki_agent.turn_input import TurnInput

from replay import FakeSpawner, expect

NATIVE_ID = "018d1234-7777-7999-8aaa-123456789012"


async def test_codex_dispatch_reads_reviewed_excerpt_from_its_selected_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    (rig.vault / "example.md").write_text("Keep this line\n", encoding="utf-8")
    manager = rig.manager()
    manager.bind_excerpts(vault(rig.vault), ACTIVE)
    sid = ident()
    binding = rig.state.store.create_provider_session(
        "codex", sid, draft_scope(rig.vault), None, "2000-01-01", mode="full_access"
    )

    async def root(_sid: str) -> Path:
        return rig.vault

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        return FakeCodex(
            params["model"], params["thread_id"], params["save_thread"], params["emit"]
        )

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    actor = chats.open_codex(manager, binding, root=root, home=rig.data / "codex")
    received = watch(actor)

    async def intent() -> None:
        pass

    async def stale() -> TurnInput:
        return TurnInput("Discuss this", parts=(part("example.md", 1, 1, "Old line"),))

    async def fresh() -> TurnInput:
        return TurnInput("Discuss this", parts=(part("example.md", 1, 1, "Keep this line"),))

    try:
        refused = await actor.send_command(
            expected_generation=actor.generation, accept=stale, dispatch_intent=intent
        )
        assert refused.reason == "excerpt_stale"
        assert not any(event["type"] == "user.message" for event in received)
        await actor.send_command(
            expected_generation=actor.generation, accept=fresh, dispatch_intent=intent
        )
        block = render_excerpt_block("example.md", 1, 1, "Keep this line")
        reply = next(event["data"]["text"] for event in received if event["type"] == "text.done")
        assert reply == f"Codex received Discuss this\n{block}"
    finally:
        await actor.close()


@pytest.mark.parametrize("bound", [False, True])
def test_a_missing_history_is_a_loss_only_for_a_chat_that_was_bound_before(
    tmp_path: Path, bound: bool
) -> None:
    rig = Rig(tmp_path)
    binding = rig.state.store.create_provider_session(
        "codex", ident(), draft_scope(rig.vault), None, "2000-01-01", mode="full_access"
    )
    if bound:
        binding["thread_id"] = NATIVE_ID

    async def root(_sid: str) -> Path:
        return rig.vault

    actor = chats.open_codex(rig.manager(), binding, root=root, home=rig.data / "codex")
    actor.native_id = NATIVE_ID  # the first message binds a new chat
    assert actor.transcript_expected is bound


def _client(rig: Rig) -> TestClient:
    return TestClient(
        create_app(
            config=rig.config,
            token=TOKEN,
            manager=rig.manager(),
            catalog=rig.catalog,
            static_dir=None,
            workspaces=rig.workspaces,
            # As at app startup, supply the exclusions so the server binds Bot learning.
            denied_roots=lambda: (rig.home, rig.data),
            settings=rig.settings,
            readiness=rig.readiness,
            provider_accounts={"codex": CodexAccount(rig.data)},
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
            mode="full_access",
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


@pytest.mark.parametrize("source", ["transcript", "origin", "label"])
def test_codex_cannot_create_over_an_existing_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    rig, sid = Rig(tmp_path), ident()
    store = rig.state.store
    if source == "transcript":
        rig.catalog.transcripts.add(sid)
    elif source == "origin":
        rig.manager().create(sid)
        assert store.session_origin(sid) == "app"
    else:
        store.update_session_metadata(
            draft_scope(rig.vault),
            sid,
            lambda _: dict(
                session_id=sid, revision=1, title="Old", pinned=0, archived=0, unread=0, color=None
            ),
        )
    manager = rig.manager()
    monkeypatch.setattr(rig, "manager", lambda: manager)
    create = Mock(wraps=store.create_provider_session)
    monkeypatch.setattr(store, "create_provider_session", create)
    with _client(rig) as client, authed(client) as ws:
        frame = _open(ws, sid, provider="codex")
        assert frame["type"] == "session.open.refused"
        assert frame["data"] == {"reason": "unavailable"}
        create.assert_not_called()
        assert manager.get(sid) is None
        assert store.provider_session(sid, "codex") is None


def test_a_stored_chat_cannot_open_without_its_provider_account(tmp_path: Path) -> None:
    rig, sid = Rig(tmp_path), ident()
    manager = rig.manager()
    binding = rig.state.store.create_provider_session(
        "codex", sid, draft_scope(rig.vault), None, "2000-01-01", mode="ask"
    )
    app = create_app(
        config=rig.config,
        token=TOKEN,
        manager=manager,
        catalog=rig.catalog,
        static_dir=None,
        workspaces=rig.workspaces,
        provider_accounts=None,
    )
    with TestClient(app, base_url="http://127.0.0.1:8765") as client, authed(client) as ws:
        frame = _open(ws, sid, existing_only=True)
        assert frame["type"] == "session.open.refused"
        assert frame["data"] == {"reason": "unavailable"}
        assert manager.get(sid) is None
        assert rig.state.store.provider_session(sid) == binding


def test_third_provider_cannot_attach_a_stored_codex_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig, sid = Rig(tmp_path), ident()
    manager = rig.manager()
    monkeypatch.setattr(rig, "manager", lambda: manager)
    monkeypatch.setattr(server, "CHAT_AGENTS", (*server.CHAT_AGENTS, "unlisted"))
    store = rig.state.store
    binding = store.create_provider_session(
        "codex", sid, draft_scope(rig.vault), "gpt-b", "2000-01-01", mode="full_access"
    )
    with _client(rig) as client, authed(client) as ws:
        frame = _open(ws, sid, provider="unlisted")
        assert frame["type"] == "session.open.refused"
        assert frame["data"] == {"reason": "unavailable"}
        assert manager.get(sid) is None
        assert store.provider_session(sid, "codex") == binding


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


def _history(ws: WebSocketTestSession, synced: dict[str, Any]) -> dict[str, Any]:
    ws.send_json(
        {
            "type": "history.more",
            "session_id": synced["session_id"],
            "generation": synced["generation"],
            "request_id": ident(),
        }
    )
    history = recv(ws, HANG_GUARD_S)
    assert history["type"] == "history.page"
    return history["data"]


@pytest.mark.parametrize("mode", ["ask", "auto_review", "full_access"])
@pytest.mark.parametrize("project", [True, False], ids=["project", "protected_vault"])
def test_codex_uses_chat_default_and_keeps_the_choice_after_reopen(
    tmp_path: Path, mode: str, project: bool
) -> None:
    rig = Rig(tmp_path)
    rig.settings.patch(ident(), 0, {"chat.codex_mode": mode})
    sid = ident()
    if project:
        checkout = tmp_path / "project"
        checkout.mkdir()
        folder, _ = rig.workspaces.register_existing(ident(), str(checkout), kind="code")
        rig.workspaces.set_policy(
            ident(), folder.workspace_id, folder.policy_revision, "ordinary", []
        )
        rig.state.store.put_session_root(
            {
                "session_id": sid,
                "workspace_id": folder.workspace_id,
                "worktree_id": None,
                "display_root": str(checkout),
                "created_at": session.now_iso(),
            }
        )
    else:
        rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["mode"] == mode
        assert "vault_access" not in opened["data"] and "host_access" not in opened["data"]
        other = "ask" if mode != "ask" else "auto_review"
        changed = _mutate(ws, opened, "session.set_mode", mode=other)
        assert changed[-1]["data"]["status"] == "applied"
    with _client(rig) as client, authed(client) as ws:
        assert _open(ws, sid, existing_only=True)["data"]["mode"] == other


def test_codex_ignores_provider_defaults_and_reloads_the_app_setting(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    rig.state.set_defaults(replace(rig.state.defaults, mode="auto"))
    with _client(rig) as client, authed(client) as ws:
        first = _open(ws, ident(), provider="codex")
        assert first["data"]["mode"] == "full_access"
        rig.settings.patch(ident(), 0, {"chat.default_mode": "plan", "chat.codex_mode": "ask"})
        assert _open(ws, ident(), provider="codex")["data"]["mode"] == "ask"
        rig.settings.patch(ident(), 1, {"chat.codex_mode": None})
        assert _open(ws, ident(), provider="codex")["data"]["mode"] == "full_access"
        assert rig.settings.chat_defaults().mode == "plan"


@pytest.mark.parametrize("legacy", ["default", "acceptEdits", "auto", "plan", "manual"])
def test_previously_saved_modes_reopen_with_user_review(tmp_path: Path, legacy: str) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    rig.state.store.create_provider_session(
        "codex", sid, draft_scope(rig.vault), None, session.now_iso(), mode=legacy
    )
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, existing_only=True)
        assert opened["data"]["mode"] == "ask"
        assert _mutate(ws, opened, "session.set_mode", mode=legacy)[-1]["data"] == {
            "status": "rejected",
            "reason": "invalid_mode",
        }
        assert (
            _mutate(ws, opened, "session.set_mode", mode="full_access")[-1]["data"]["status"]
            == "applied"
        )
    with _client(rig) as client, authed(client) as ws:
        assert _open(ws, sid, existing_only=True)["data"]["mode"] == "full_access"


@pytest.mark.parametrize("location", ["ordinary", "protected", "existing_readonly", "chat_only"])
def test_full_access_launch_is_native_in_every_chat_location(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    location: Literal["ordinary", "protected", "existing_readonly", "chat_only"],
) -> None:
    rig = Rig(tmp_path)
    if location == "chat_only":
        rig.workspaces.select(ident(), None)
        rig.vault = rig.workspaces.resolve_active().cwd
        rig.config = replace(rig.config, vault=rig.vault)
    elif location != "existing_readonly":
        rig.workspaces.set_policy(ident(), rig.workspace_id, 1, location, [])
    active = rig.workspaces.resolve_active()
    assert active.chat_only if location == "chat_only" else active.workspace.policy == location
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    started = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(rig.vault)),
            _call(5, "turn/start"),
            _notify("turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}),
            _reply(5, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        assert opened["data"]["mode"] == "full_access"
        sent = _mutate(ws, opened, "turn.send", text="Check the folder")
        assert sent[-1]["data"]["status"] == "applied", sent
        assert sent[0]["data"]["mode"] == "full_access"
        seen = started.children[0].process.replayer.seen
        assert seen[4]["params"]["sandbox"] == "danger-full-access"
        assert seen[4]["params"]["approvalPolicy"] == "never"
        assert "mcp_servers" not in seen[4]["params"]["config"]
        assert seen[5]["params"]["sandboxPolicy"] == {"type": "dangerFullAccess"}
        assert seen[5]["params"]["approvalPolicy"] == "never"


def test_window_answers_codex_question_through_native_request(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    reply = {"id": "ask", "result": {"answers": {"color": {"answers": ["Blue"]}}}}
    started = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(rig.vault)),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=NATIVE_ID, turn={"id": TURN}),
            _reply(5, {"turn": {"id": TURN}}),
            _question(),
            expect(reply),
            _notify("turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}),
        ],
        tmp_path,
    )
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        frames = _mutate(ws, opened, "turn.send", text="Choose a color")
        assert frames[-1]["data"]["status"] == "applied"
        card = next((f for f in frames if f["type"] == "question.asked"), None)
        while card is None or card["type"] == "vault.sessions":
            card = recv(ws, HANG_GUARD_S)
        assert card["type"] == "question.asked"
        question = card["data"]["questions"][0]
        assert "id" not in question
        answered = _mutate(
            ws,
            opened,
            "question.answer",
            tool_use_id=card["data"]["tool_use_id"],
            native_request=card["native_request"],
            answers={question["question"]: "Blue"},
        )
        assert answered[-1]["data"]["status"] == "applied"
        while not any(f["type"] == "turn.done" for f in answered):
            answered.append(recv(ws, HANG_GUARD_S))
        assert any(f["type"] == "request.answered" for f in answered)
        assert started.children[0].process.replayer.seen[-1] == reply


def test_protected_codex_refuses_a_replaced_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    monkeypatch.setattr(chats, "find_codex_cli", lambda: pytest.fail("launched a replaced vault"))
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        rig.state.store.bind_provider_thread("codex", sid, NATIVE_ID)
        rig.vault.rename(tmp_path / "original")
        rig.vault.mkdir()
        refused = _mutate(ws, opened, "turn.send", text="Do not edit the new folder")
        assert refused[-1]["data"]["status"] == "rejected"
        assert any(f["type"] == "error" and "folder" in f["data"]["message"] for f in refused)


def _ask_project(rig: Rig, tmp_path: Path, *, worktree: bool) -> tuple[str, Path]:
    rig.settings.patch(ident(), 0, {"chat.codex_mode": "ask"})
    project = tmp_path / "project"
    project.mkdir()
    folder, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    rig.workspaces.set_policy(ident(), folder.workspace_id, folder.policy_revision, "ordinary", [])
    tree_id = None
    if worktree:
        project = tmp_path / "worktree"
        tree_id = _ready_tree(rig, folder.workspace_id, project)
    sid = ident()
    rig.state.store.put_session_root(
        {
            "session_id": sid,
            "workspace_id": folder.workspace_id,
            "worktree_id": tree_id,
            "display_root": str(project),
            "created_at": session.now_iso(),
        }
    )
    return sid, project


def _pending_command(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    project: Path,
    ws: WebSocketTestSession,
    opened: dict[str, Any],
) -> tuple[FakeSpawner, dict[str, Any]]:
    started = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(
                4,
                {
                    **_start_result(project, WORKSPACE),
                    "approvalPolicy": "on-request",
                    "approvalsReviewer": "user",
                },
            ),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=NATIVE_ID, turn={"id": TURN}),
            _reply(5, {"turn": {"id": TURN}}),
            _command_request(project),
            _call(6, "turn/interrupt"),
            _reply(6, {}),
            _notify(
                "turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "interrupted"}
            ),
        ],
        tmp_path,
    )
    sent = _mutate(ws, opened, "turn.send", text="Inspect Docker")
    assert sent[-1]["data"]["status"] == "applied"
    card = next((f for f in sent if f["type"] == "permission.requested"), None)
    while card is None or card["type"] == "vault.sessions":
        card = recv(ws, HANG_GUARD_S)
    assert card["type"] == "permission.requested"
    assert card["data"]["host_command"] == "docker version"
    return started, card


def test_an_open_codex_request_is_in_the_requests_route(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    sid, project = _ask_project(rig, tmp_path, worktree=False)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    path = f"/api/v2/sessions/{sid}/requests"
    headers = {"Authorization": f"Bearer {TOKEN}"}
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        raised = "2026-10-09T00:00:00.000Z"
        monkeypatch.setattr(session, "now_iso", lambda: raised)
        _, card = _pending_command(tmp_path, monkeypatch, project, ws, opened)
        monkeypatch.setattr(session, "now_iso", lambda: "2026-10-09T00:06:00.000Z")
        response = client.get(path, headers=headers)
        assert response.status_code == 200
        assert response.json() == {
            "requests": [
                {"tool_use_id": card["data"]["tool_use_id"], "run": None, "raised_at": raised}
            ]
        }
        stopped = _mutate(ws, opened, "turn.interrupt")
        assert any(f["type"] == "request.cancelled" for f in stopped)
        assert client.get(path, headers=headers).json() == {"requests": []}


@pytest.mark.parametrize("worktree", [False, True])
def test_codex_stops_a_pending_request_before_changing_mode_and_resuming(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, worktree: bool
) -> None:
    rig = Rig(tmp_path)
    sid, project = _ask_project(rig, tmp_path, worktree=worktree)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["mode"] == "ask"
        started, card = _pending_command(tmp_path, monkeypatch, project, ws, opened)
        denied = _mutate(ws, opened, "session.set_mode", mode="full_access")
        assert denied[-1]["data"] == {"status": "rejected", "reason": "turn_running"}
        stopped = _mutate(ws, opened, "turn.interrupt")
        assert any(f["type"] == "request.cancelled" for f in stopped)
        changed = _mutate(ws, opened, "session.set_mode", mode="full_access")
        assert changed[-1]["data"]["status"] == "applied"
        assert any(f["type"] == "status" and f["data"]["mode"] == "full_access" for f in changed)
        assert started.children[0].released
        assert not any(
            frame.get("id") == "command" and frame.get("result") == {"decision": "accept"}
            for frame in started.children[0].process.replayer.seen
        )
        stale = _mutate(
            ws,
            opened,
            "permission.respond",
            allow=True,
            tool_use_id=card["data"]["tool_use_id"],
            native_request=card["native_request"],
        )
        assert stale[-1]["data"] == {"status": "rejected", "reason": "stale_request"}

        resumed = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/read"),
                _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(project)}}),
                _call(5, "thread/resume"),
                _reply(5, _start_result(project)),
                _call(6, "turn/start"),
                _notify(
                    "turn/completed",
                    threadId=NATIVE_ID,
                    turn={"id": "restricted", "status": "completed"},
                ),
                _reply(6, {"turn": {"id": "restricted"}}),
            ],
            tmp_path,
        )
        assert (
            _mutate(ws, opened, "turn.send", text="Read the project")[-1]["data"]["status"]
            == "applied"
        )
        requests = resumed.children[0].process.replayer.seen
        assert requests[5]["params"]["threadId"] == NATIVE_ID
        assert requests[5]["params"]["approvalPolicy"] == "never"
        assert requests[6]["params"]["sandboxPolicy"] == {"type": "dangerFullAccess"}

    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["mode"] == "full_access"


def _create_codex_bot(client: TestClient, rig: Rig, bot_id: str) -> tuple[str, dict[str, int]]:
    response = client.post(
        "/api/v2/bots",
        headers=WRITE,
        json={
            "bot_id": bot_id,
            "profile_id": rig.profile_id,
            "workspace_id": rig.workspace_id,
            "expected_profile_revision": 1,
        },
    )
    assert response.status_code == 201, response.text
    bot = response.json()["bot"]
    rig.settings.patch(
        ident(), 0, {"bots.agents": json.dumps({bot_id: "codex"}), "chat.codex_mode": "ask"}
    )
    return bot["chat_session_id"], {"expected_state_revision": bot["state_revision"]}


@pytest.mark.parametrize("source", ["empty", "label", "transcript"])
def test_bot_chat_id_is_reserved_until_preparation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    rig = Rig(tmp_path)
    bot_id = ident()
    manager = rig.manager()
    monkeypatch.setattr(rig, "manager", lambda: manager)
    store = rig.state.store
    scope = draft_scope(rig.vault)
    with _client(rig) as client, authed(client) as ws:
        sid, request = _create_codex_bot(client, rig, bot_id)
        if source == "label":
            store.update_session_metadata(
                scope,
                sid,
                lambda _: dict(
                    session_id=sid,
                    revision=1,
                    title="Old",
                    pinned=0,
                    archived=0,
                    unread=0,
                    color=None,
                ),
            )
        if source == "transcript":
            rig.catalog.transcripts.add(sid)
        for fields in ({}, {"provider": "claude"}, {"provider": "codex"}, {"existing_only": True}):
            frame = _open(ws, sid, **fields)
            assert (
                frame["type"] == "session.open.refused" and frame["data"]["reason"] == "unavailable"
            )
        assert manager.get(sid) is None and store.get(sid) is None and not rig.drivers
        assert store.provider_session(sid, "codex") is None
        assert client.get("/api/v2/bots", headers=WRITE).status_code == 200
        if source == "empty":
            result = client.post(f"/api/v2/bots/{bot_id}/chat", headers=WRITE, json=request)
            assert result.status_code == 200 and result.json()["preview"]["runtime"] == "codex"


def test_codex_refuses_a_fork_without_creating_the_target(tmp_path: Path) -> None:
    rig, sid, target = Rig(tmp_path), ident(), ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["type"] == "session.synced"
        fork = _mutate(ws, opened, "session.fork", fork_id=target)
        assert fork[-1]["data"] == {"status": "rejected", "reason": "invalid_command"}
        assert rig.state.store.get(target) is None


def test_a_fork_cannot_copy_its_project_root_to_a_reserved_bot_chat(tmp_path: Path) -> None:
    rig, bot_id, source_id = Rig(tmp_path), ident(), ident()
    store = rig.state.store
    rig.catalog.transcripts.add(source_id)
    store.put_session_root(
        {
            "session_id": source_id,
            "workspace_id": ident(),
            "worktree_id": None,
            "display_root": str(tmp_path / "project"),
            "created_at": session.now_iso(),
        }
    )
    with _client(rig) as client, authed(client) as ws:
        sid, request = _create_codex_bot(client, rig, bot_id)
        source = _open(ws, source_id, existing_only=True)
        fork = _mutate(ws, source, "session.fork", fork_id=sid)
        assert fork[-1]["data"] == {"status": "rejected", "reason": "conflict"}
        assert store.get_session_root(sid) is None
        assert (
            client.post(f"/api/v2/bots/{bot_id}/chat", headers=WRITE, json=request).status_code
            == 200
        )


def test_window_registration_cannot_take_a_concurrently_prepared_claude_profile(
    tmp_path: Path,
) -> None:
    rig, sid = Rig(tmp_path), ident()
    stale_window = rig.manager()
    with _client(rig) as client:
        preview = rig.preview(client, sid, ident())
        assert preview["runtime"] == "claude"
        with pytest.raises(StateError) as refused:
            stale_window.create(sid, agent_cli=True)
        assert refused.value.code == "conflict"
        assert stale_window.get(sid) is None and not rig.drivers


@pytest.mark.parametrize("fields", [{}, {"provider": "claude"}, {"provider": "codex"}])
def test_open_during_bot_preparation_respects_the_committed_provider(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fields: dict[str, str]
) -> None:
    rig = Rig(tmp_path)
    bot_id = ident()
    reading, committed = threading.Event(), threading.Event()
    metadata = rig.state.store.get_session_metadata
    prepare = ProfileLaunchService.prepare

    def read_label(scope: str, session_id: str) -> dict[str, Any] | None:
        if session_id == sid:
            reading.set()
            assert committed.wait(HANG_GUARD_S)
        return metadata(scope, session_id)

    def before_attach(service: ProfileLaunchService, *args: Any, **kwargs: Any) -> dict[str, Any]:
        result = prepare(service, *args, **kwargs)
        committed.set()
        opened.result(timeout=HANG_GUARD_S)
        return result

    with _client(rig) as client, authed(client) as ws, ThreadPoolExecutor(1) as pool:
        sid, request = _create_codex_bot(client, rig, bot_id)
        monkeypatch.setattr(rig.state.store, "get_session_metadata", read_label)
        monkeypatch.setattr(ProfileLaunchService, "prepare", before_attach)
        opened = pool.submit(_open, ws, sid, **fields)
        assert reading.wait(HANG_GUARD_S)
        result = client.post(f"/api/v2/bots/{bot_id}/chat", headers=WRITE, json=request)
        assert result.status_code == 200, result.text
        frame = opened.result(timeout=HANG_GUARD_S)
        if fields.get("provider") == "claude":
            assert frame["type"] == "session.open.refused"
            frame = _open(ws, sid, existing_only=True)
        assert frame["generation"] == result.json()["preview"]["generation"]
        assert frame["data"] == {"provider": "codex", "mode": "full_access", "model": None}
        assert not rig.drivers


@pytest.mark.parametrize(
    ("mode", "error"),
    [
        ("full_access", None),
        ("ask", StartError("bad_request", "This Bot's vault is unavailable.")),
        ("auto_review", RuntimeError("resolver failed")),
    ],
)
def test_codex_bot_refuses_to_start_or_resume_without_its_fence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, error: Exception | None
) -> None:
    rig, bot_id = Rig(tmp_path), ident()
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(monkeypatch, [], tmp_path)
    with _client(rig) as client:
        sid, request = _create_codex_bot(client, rig, bot_id)
        path = f"/api/v2/bots/{bot_id}/chat"
        assert client.post(path, headers=WRITE, json=request).status_code == 200
        if mode != "full_access":
            rig.state.store.bind_provider_thread("codex", sid, NATIVE_ID)
            rig.state.store.save_provider_mode("codex", sid, mode)

    resolve = AsyncMock(return_value=None, side_effect=error)
    monkeypatch.setattr(session.SessionManager, "_resolve_bot_fence", resolve)
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, existing_only=True)
        assert opened["data"]["mode"] == mode
        frames = _mutate(ws, opened, "turn.send", text="Review")
        resolve.assert_awaited_once_with(sid)
        assert not spawner.children and not rig.drivers
        assert frames[-1]["data"] == {"status": "rejected", "reason": "no_target"}
        failure = next(frame["data"] for frame in frames if frame["type"] == "error")
        assert failure["code"] == "bad_request"
        assert failure["message"] == (
            error.message
            if isinstance(error, StartError)
            else "This Bot's safety checks couldn't start. Restart VIKI Agent and try again."
        )


def test_removed_bot_cannot_send_on_a_live_codex_thread_but_keeps_history(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    bot_id = ident()
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    path = f"/api/v2/bots/{bot_id}"
    with _client(rig) as client, authed(client) as ws:
        sid, request = _create_codex_bot(client, rig, bot_id)
        assert client.post(path + "/chat", headers=WRITE, json=request).status_code == 200
        opened = _open(ws, sid, existing_only=True)
        spawner = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/start"),
                _reply(4, {**_start_result(rig.vault), "approvalPolicy": "untrusted"}),
                _call(5, "mcpServerStatus/list"),
                _reply(5, {"data": [], "nextCursor": None}),
                _call(6, "turn/start"),
                _notify(
                    "turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}
                ),
                _reply(6, {"turn": {"id": TURN}}),
                _call(7, "turn/start"),
                _reply(7, {"turn": {"id": ident()}}),
            ],
            tmp_path,
        )
        assert _mutate(ws, opened, "turn.send", text="First")[-1]["data"]["status"] == "applied"
        assert client.request("DELETE", path, headers=WRITE, json=request).status_code == 200
        refused = _mutate(ws, opened, "turn.send", text="After removal")
        seen = spawner.children[0].process.replayer.seen
        assert [f["id"] for f in seen if f.get("method") == "turn/start"] == [6]
        assert refused[-1]["data"] == {"status": "rejected", "reason": "not_sent"}

    read = AsyncMock(return_value={"data": [], "nextCursor": None})
    monkeypatch.setattr(CodexConversations, "_read", read)
    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["provider"] == "codex"
        _history(ws, reopened)
        assert read.await_args_list[0].args[1]["threadId"] == NATIVE_ID
        assert _mutate(ws, reopened, "turn.send", text="Retry")[-1]["data"]["status"] == "rejected"
        assert len(spawner.children) == 1 and not rig.drivers


@pytest.mark.parametrize("bot", [False, True], ids=["window", "bot"])
def test_an_ordinary_codex_chat_gets_the_apps_tools_and_a_bot_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bot: bool
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    start = _start_result(rig.vault)
    inventory = [
        _call(5, "mcpServerStatus/list"),
        _reply(5, {"data": [], "nextCursor": None}),
    ]
    turn = 6 if bot else 5
    with _client(rig) as client, authed(client) as ws:
        if bot:
            bot_id = ident()
            sid, request = _create_codex_bot(client, rig, bot_id)
            made = client.post(f"/api/v2/bots/{bot_id}/chat", headers=WRITE, json=request)
            assert made.status_code == 200, made.text
            opened = _open(ws, sid, existing_only=True)
        else:
            opened = _open(ws, ident(), provider="codex")
        spawner = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/start"),
                _reply(4, {**start, "approvalPolicy": "untrusted"} if bot else start),
                *(inventory if bot else ()),
                _call(turn, "turn/start"),
                _notify(
                    "turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}
                ),
                _reply(turn, {"turn": {"id": TURN}}),
            ],
            tmp_path,
        )
        sent = _mutate(ws, opened, "turn.send", text="Hand the tests over")
        assert sent[-1]["data"]["status"] == "applied", sent
    hello, thread = (
        next(
            frame["params"]
            for frame in spawner.children[0].process.replayer.seen
            if frame.get("method") == method
        )
        for method in ("initialize", "thread/start")
    )
    if bot:
        assert "capabilities" not in hello and "dynamicTools" not in thread
        return
    assert hello["capabilities"] == {"experimentalApi": True}
    named = [tool["name"] for tool in thread["dynamicTools"]]
    assert named == ["hand_over", "handover_result", "stop_handover", "message_chat"]


def test_bot_codex_model_and_effort_reach_the_thread_and_turn_after_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig, bot_id = Rig(tmp_path), ident()
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    path = f"/api/v2/bots/{bot_id}/chat"
    with _client(rig) as client:
        sid, request = _create_codex_bot(client, rig, bot_id)
        pick = {"model": "gpt-y", "effort": "high"}
        rig.settings.patch(ident(), 1, {"bots.agent_models": json.dumps({bot_id: {"codex": pick}})})
        result = client.post(path, headers=WRITE, json=request)
        assert result.status_code == 200, result.text
        assert result.json()["preview"]["prefs"] == {"mode": "full_access", **pick}
        rig.settings.patch(ident(), 2, {"bots.agent_models": None})

    for resume in (False, True):
        steps = _setup(tmp_path)[:-1]
        menu = {
            "model": "gpt-y",
            "defaultReasoningEffort": "low",
            "supportedReasoningEfforts": [{"reasoningEffort": level} for level in ("low", "high")],
        }
        steps.append(_reply(3, {"data": [{"model": "gpt-x"}, menu], "nextCursor": None}))
        if resume:
            steps.extend(
                [
                    _call(4, "thread/read"),
                    _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(rig.vault)}}),
                ]
            )
        index = 5 if resume else 4
        start = {**_start_result(rig.vault), "model": "gpt-y", "approvalPolicy": "untrusted"}
        spawner = _spawn(
            monkeypatch,
            [
                *steps,
                _call(index, "thread/resume" if resume else "thread/start"),
                _reply(index, start),
                _call(index + 1, "mcpServerStatus/list"),
                _reply(index + 1, {"data": [], "nextCursor": None}),
                _call(index + 2, "turn/start"),
                _notify(
                    "turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}
                ),
                _reply(index + 2, {"turn": {"id": TURN}}),
            ],
            tmp_path,
        )
        with _client(rig) as client, authed(client) as ws:
            opened = _open(ws, sid, existing_only=True)
            assert opened["data"] == {"provider": "codex", "mode": "full_access", **pick}
            frames = _mutate(ws, opened, "turn.send", text="Review")
            assert frames[-1]["data"]["status"] == "applied", frames
        seen = spawner.children[0].process.replayer.seen
        assert seen[index]["params"]["model"] == "gpt-y"
        assert seen[index + 2]["params"]["model"] == "gpt-y"
        assert seen[index + 2]["params"]["effort"] == "high"


@pytest.mark.parametrize("resume_mode", ["full_access", "ask", "auto_review"])
def test_bot_chat_keeps_codex_after_changing_agent_and_restarting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, resume_mode: str
) -> None:
    rig = Rig(tmp_path)
    bot_id = ident()
    launches = []

    def factory(_exe: Path, cwd: Path, **params: Any) -> FakeCodex:
        launches.append(params["thread_id"])
        assert cwd == rig.vault
        assert params["mode"] == ("full_access" if params["thread_id"] is None else resume_mode)
        assert not params["additional_roots"]
        assert params["effort"] is None and params["model"] is None
        assert "Review the change and cite concrete evidence." in params["bot_prompt"]
        return FakeCodex(None, params["thread_id"], params["save_thread"], params["emit"])

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    path = f"/api/v2/bots/{bot_id}/chat"
    with _client(rig) as client, authed(client) as ws:
        sid, request = _create_codex_bot(client, rig, bot_id)
        result = client.post(path, headers=WRITE, json=request)
        assert result.status_code == 200, result.text
        assert result.json()["preview"]["runtime"] == "codex"
        opened = _open(ws, sid, existing_only=True)
        assert opened["data"] == {"provider": "codex", "mode": "full_access", "model": None}
        for key, value in (("model", "other"), ("effort", "high")):
            frames = _mutate(ws, opened, f"session.set_{key}", **{key: value})
            assert frames[-1]["data"]["reason"] == "profile_locked"
        frames = _mutate(ws, opened, "turn.send", text="Review")
        assert frames[-1]["data"]["status"] == "applied", frames
        assert launches == [None]
        changed = _mutate(ws, opened, "session.set_mode", mode=resume_mode)
        assert changed[-1]["data"]["status"] == "applied"
    assert not BotUsage(rig.state.store, rig.catalog).sessions(rig.workspace_id)
    stale_window = rig.manager()
    with pytest.raises(StateError) as refused:
        stale_window.create(sid)
    assert refused.value.code == "conflict"
    assert stale_window.get(sid) is None
    rig.settings.patch(ident(), 1, {"bots.agents": "{}"})
    with _client(rig) as client, authed(client) as ws:
        result = client.post(path, headers=WRITE, json=request)
        assert result.status_code == 200, result.text
        assert result.json()["preview"]["started"] is True
        opened = _open(ws, sid, existing_only=True)
        assert opened["data"]["mode"] == resume_mode
        frames = _mutate(ws, opened, "turn.send", text="Continue")
        assert frames[-1]["data"]["status"] == "applied", frames
        assert launches == [None, NATIVE_ID]
        assert not rig.drivers


@pytest.mark.parametrize("bot", [False, True], ids=["window", "bot"])
def test_codex_resumes_after_permission_changes_during_a_store_commit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bot: bool
) -> None:
    rig = Rig(tmp_path)
    launches = []
    fences: list[tuple[str, WriteFence]] = []
    resolve = session.SessionManager._resolve_bot_fence

    async def record_fence(manager: session.SessionManager, sid: str) -> WriteFence:
        fence = await resolve(manager, sid)
        assert fence is not None and fence.roots.cwd == rig.vault
        fences.append((sid, fence))
        return fence

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        launches.append((params["thread_id"], params["mode"]))
        if bot:
            assert params["guard"] is fences[-1][1]
        else:
            assert "guard" not in params
        return FakeCodex(None, params["thread_id"], params["save_thread"], params["emit"])

    def contended[**P](read: Callable[P, object]) -> Callable[P, object]:
        # A concurrent commit outlasts the loop's short timeout but fits the worker's wait.
        def lookup(*args: P.args, **kwargs: P.kwargs) -> object:
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return read(*args, **kwargs)
            raise StateError("busy")

        return lookup

    monkeypatch.setattr(session.SessionManager, "_resolve_bot_fence", record_fence)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    with _client(rig) as client, authed(client) as ws:
        if bot:
            bot_id = ident()
            sid, request = _create_codex_bot(client, rig, bot_id)
            path = f"/api/v2/bots/{bot_id}/chat"
            assert client.post(path, headers=WRITE, json=request).status_code == 200
            opened = _open(ws, sid, existing_only=True)
        else:
            opened = _open(ws, ident(), provider="codex")
        assert _mutate(ws, opened, "turn.send", text="First")[-1]["data"]["status"] == "applied"
        for mode in ("ask", "auto_review"):
            changed = _mutate(ws, opened, "session.set_mode", mode=mode)
            assert changed[-1]["data"]["status"] == "applied"
            if mode == "auto_review":
                store = rig.state.store
                monkeypatch.setattr(store, "provider_session", contended(store.provider_session))
                monkeypatch.setattr(
                    store, "provider_preferences", contended(store.provider_preferences)
                )
            sent = _mutate(ws, opened, "turn.send", text=f"Continue in {mode}")
            assert sent[-1]["data"]["status"] == "applied", sent
            replies = [f["data"]["text"] for f in sent if f["type"] == "text.done"]
            assert replies == [f"Codex received Continue in {mode}"]
        assert launches == [(None, "full_access"), (NATIVE_ID, "ask"), (NATIVE_ID, "auto_review")]
        if bot:
            assert [target for target, _ in fences] == [opened["session_id"]] * 3
            assert len({fence for _, fence in fences}) == 3
        else:
            assert not fences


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
        mode: str,
        effort: str | None,
        additional_roots: tuple[str, ...],
        check_roots: object,
        worker: bool,
        reader: bool,
        bot_prompt: str | None,
        app_tools: object,
        read_image: object,
    ) -> FakeCodex:
        assert callable(read_image)
        assert not worker and not reader and bot_prompt is None and app_tools is not None
        assert exe == tmp_path / "codex.exe"
        assert cwd == rig.vault and home == rig.data / "codex"
        assert mode == "full_access"
        assert effort is None
        assert not additional_roots and callable(check_roots)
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

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    monkeypatch.setattr(CodexConversations, "_read", read)
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        codex = _open(ws, sid, provider="codex", expected_model="gpt-example")
        assert codex["data"] == {"provider": "codex", "model": "gpt-example", "mode": "full_access"}
        assert not actors  # A pending draft has no model usage or native thread.
        frames = _mutate(ws, codex, "turn.send", text="Original question")
        assert frames[0]["type"] == "session.started"
        assert frames[0]["data"]["provider"] == "codex"
        assert frames[-1]["data"]["status"] == "applied"
        assert _history(ws, codex)["events"][1]["data"]["text"] == "Previous reply"
        assert not rig.drivers
        assert _open(ws, sid, provider="claude")["type"] == "session.open.refused"
        assert _open(ws, ident(), provider="claude")["data"] == {}
        assert rig.drivers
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
            history = _history(ws, reopened)
            assert history["events"][1]["data"]["text"] == "Previous reply"
            assert history["next_before_uuid"] != "opaque-page"
            frames = _mutate(ws, reopened, "turn.send", text="Continue")
            assert frames[0]["data"]["resumed"] is True
    assert len(actors) == 2 and actors[-1].thread_id == NATIVE_ID


async def test_codex_titles_use_bound_native_previews_and_keep_them_on_a_miss(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = CodexConversations(tmp_path)
    store = Rig(tmp_path).state.store
    scope = draft_scope(tmp_path)
    sid = ident()
    store.create_provider_session("codex", sid, scope, None, "2000-01-01", mode="full_access")
    store.bind_provider_thread("codex", sid, NATIVE_ID)
    bindings = store.provider_sessions("codex", scope, 1)
    thread = {
        "id": NATIVE_ID,
        "preview": "Review  the\n report\n\n[VIKI conversation context v1]\nQuoted content",
    }
    read = AsyncMock(
        side_effect=[
            {"data": [thread, {"id": ident(), "preview": "Outside this vault"}]},
            None,
            {"data": [{**thread, "name": "Quarterly review"}]},
            {"data": []},
        ]
    )
    monkeypatch.setattr(service, "_read", read)
    # A flat preview, and one that the CLI cut inside the quote.
    quoted = "Review the report" + quote([Exchange("claude", "Hidden question", "Hidden answer")])
    for preview in (quoted, " ".join(quoted.split()), quoted[:60]):
        assert codex._preview(preview) == "Review the report"
    for title in ("Review the report", "Review the report", "Quarterly review", "Quarterly review"):
        rows = await service.listing(bindings)
        assert [(row.session_id, row.title, row.first_prompt) for row in rows] == [
            (sid, title, "Review the report")
        ]
    for call in read.await_args_list:
        method, params = call.args
        assert method == "thread/list"
        assert set(params["sourceKinds"]) == {"appServer", "cli", "vscode"}
        assert not params.get("useStateDbOnly")


async def test_codex_titles_survive_more_than_one_native_page(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    threads = [{"id": ident(), "name": f"Chat {i}", "preview": f"Prompt {i}"} for i in range(120)]
    bindings = [
        ProviderSessionRow(
            provider="codex",
            session_id=ident(),
            scope="scope",
            rooted=False,
            created_at="2000-01-01",
            thread_id=thread["id"],
            app_tools=False,
        )
        for thread in threads
    ]
    monkeypatch.setattr(codex, "find_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(
        monkeypatch,
        [
            *_hello(tmp_path),
            _call(2, "thread/list"),
            _reply(2, {"data": threads[:100], "nextCursor": "older"}),
            _call(3, "thread/list"),
            _reply(3, {"data": threads[100:], "nextCursor": "unbound"}),
        ],
        tmp_path,
    )
    rows = await CodexConversations(tmp_path / "data").listing(bindings)
    assert [row.title for row in rows] == [thread["name"] for thread in threads]
    assert [row.first_prompt for row in rows] == [thread["preview"] for thread in threads]
    (child,) = spawner.children
    assert child.released
    pages = child.process.replayer.seen[2:]
    assert [page["params"].get("cursor") for page in pages] == [None, "older"]


@pytest.mark.parametrize("timeout", [False, True])
async def test_codex_keeps_titles_read_before_the_page_or_time_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, timeout: bool
) -> None:
    service = CodexConversations(tmp_path)
    bindings = [
        ProviderSessionRow(
            provider="codex",
            session_id=ident(),
            scope="scope",
            rooted=False,
            created_at="2000-01-01",
            thread_id=key,
            app_tools=False,
        )
        for key in (NATIVE_ID, ident())
    ]
    calls = 0

    async def read(method: str, params: dict[str, Any]) -> dict:
        nonlocal calls
        assert method == "thread/list"
        assert params.get("cursor") == (str(calls) if calls else None)
        calls += 1
        assert calls <= 41
        if timeout and calls > 1:
            await asyncio.Event().wait()
        data = [{"id": NATIVE_ID, "name": "First chat"}] if calls == 1 else []
        return {"data": data, "nextCursor": str(calls)}

    monkeypatch.setattr(service, "_read", read)
    if timeout:
        monkeypatch.setattr(codex, "_LIST_TOTAL_S", 0)
    async with asyncio.timeout(HANG_GUARD_S):
        rows = await service.listing(bindings)
    assert [row.title for row in rows] == ["First chat", "Codex chat"]
    assert calls == (2 if timeout else 41)


async def test_two_codex_chats_opening_together_both_get_history(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = CodexConversations(tmp_path)
    started = asyncio.Event()
    release = asyncio.Event()
    other = ident()

    async def read(method: str, params: dict[str, Any]) -> dict:
        assert method == "thread/turns/list"
        thread = params["threadId"]
        if thread == NATIVE_ID:
            started.set()
            await release.wait()
        else:
            assert release.is_set()
        item = {"type": "agentMessage", "id": "a", "text": thread}
        return {"data": [{"id": TURN, "status": "completed", "items": [item]}]}

    monkeypatch.setattr(service, "_read", read)
    async with asyncio.timeout(HANG_GUARD_S):
        first = asyncio.create_task(
            service.page("chat", NATIVE_ID, ident(), before_uuid=None, until=None)
        )
        await started.wait()
        asyncio.get_running_loop().call_soon(release.set)
        second = await service.page("other", other, ident(), before_uuid=None, until=None)
        pages = [await first, second]
    assert [page.status for page in pages] == ["complete", "complete"]
    assert [e.text for page in pages for e in page.events if isinstance(e, TextDone)] == [
        NATIVE_ID,
        other,
    ]


async def test_codex_reports_busy_when_the_history_wait_expires(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = CodexConversations(tmp_path)
    read = AsyncMock(return_value={"data": []})
    monkeypatch.setattr(service, "_read", read)
    monkeypatch.setattr(codex, "HISTORY_WAIT_S", 0)
    async with service._history:
        page = await service.page("chat", NATIVE_ID, ident(), before_uuid=None, until=None)
        assert page.status == "busy"
        read.assert_not_awaited()


async def test_overlapping_codex_titles_share_one_lookup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = CodexConversations(tmp_path)
    store = Rig(tmp_path).state.store
    scope = draft_scope(tmp_path)
    sid = ident()
    store.create_provider_session("codex", sid, scope, None, "2000-01-01", mode="full_access")
    store.bind_provider_thread("codex", sid, NATIVE_ID)
    bindings = store.provider_sessions("codex", scope, 1)
    release = asyncio.Event()

    async def pending(*_args: object) -> dict:
        await release.wait()
        return {"data": [{"id": NATIVE_ID, "preview": "Plan the workshop"}]}

    read = AsyncMock(side_effect=pending)
    monkeypatch.setattr(service, "_read", read)
    async with asyncio.timeout(HANG_GUARD_S):
        first = asyncio.create_task(service.listing(bindings))
        second = asyncio.create_task(service.listing(bindings))
        asyncio.get_running_loop().call_soon(release.set)
        for rows in await asyncio.gather(first, second):
            assert [row.title for row in rows] == ["Plan the workshop"]
    read.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("stall", ["open", "call"])
async def test_slow_native_titles_keep_the_chat_list_and_close_the_reader(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stall: str
) -> None:
    async def pending(*_args: object) -> None:
        await asyncio.Event().wait()

    rig = Rig(tmp_path)
    sid = ident()
    scope = draft_scope(rig.vault)
    rig.state.store.create_provider_session(
        "codex", sid, scope, None, "2000-01-01", mode="full_access"
    )
    rig.state.store.bind_provider_thread("codex", sid, NATIVE_ID)
    rpc = AsyncMock()
    getattr(rpc, stall).side_effect = pending
    monkeypatch.setattr(codex, "find_cli", lambda: tmp_path / "synthetic.exe")
    monkeypatch.setattr(codex, "CodexRPC", lambda *_args, **_kwargs: rpc)
    monkeypatch.setattr(codex, "_LIST_DEADLINE_S", 0)
    async with asyncio.timeout(HANG_GUARD_S):
        rows = await CodexConversations(rig.data).listing(
            rig.state.store.provider_sessions("codex", scope, 1)
        )

    assert [(row.session_id, row.title, row.provider) for row in rows] == [
        (sid, "Codex chat", "codex")
    ]
    rpc.open.assert_awaited_once()
    assert rpc.call.await_count == (1 if stall == "call" else 0)
    rpc.close.assert_awaited_once()


def test_a_foreign_scope_binding_refuses_without_falling_back_to_claude(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    store = rig.state.store
    store.create_provider_session(
        "codex", sid, draft_scope(tmp_path / "another"), None, "2000-01-01", mode="full_access"
    )
    store.bind_provider_thread("codex", sid, NATIVE_ID)
    with _client(rig) as client, authed(client) as ws:
        assert _open(ws, sid)["type"] == "session.open.refused"
        assert _open(ws, sid, provider="codex")["type"] == "session.open.refused"
    assert not rig.drivers


def test_a_bound_draft_reopens_without_a_native_thread(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    rig.state.store.create_provider_session(
        "codex", sid, draft_scope(rig.vault), "gpt-example", "2000-01-01", mode="full_access"
    )
    # A format-52 binding created by the original release has a hard-coded "high" placeholder.
    with rig.state.store._connection(write=True) as db:
        db.execute("UPDATE sessions SET mode='default', effort='high' WHERE session_id=?", (sid,))
    with _client(rig) as client, authed(client) as ws:
        response = client.patch(
            f"/api/v2/sessions/{sid}/prefs",
            headers={"Authorization": f"Bearer {TOKEN}", "Origin": "http://127.0.0.1:8765"},
            json={"effort": "max"},
        )
        assert response.status_code == 409
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"] == {"provider": "codex", "model": "gpt-example", "mode": "ask"}
        assert not rig.drivers


def test_codex_effort_follows_the_model_and_reopens_with_the_saved_choice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(codex_account, "find_cli", lambda: tmp_path / "codex.exe")
    models = [
        {
            "model": "gpt-x",
            "isDefault": True,
            "supportedReasoningEfforts": [
                {"reasoningEffort": "low"},
                {"reasoningEffort": "future-level"},
            ],
            "defaultReasoningEffort": "low",
        },
        {
            "model": "gpt-y",
            "supportedReasoningEfforts": [
                {"reasoningEffort": "medium"},
                {"reasoningEffort": "high"},
            ],
            "defaultReasoningEffort": "medium",
        },
    ]
    account = [
        *_hello(tmp_path),
        _call(2, "account/read"),
        _reply(2, {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}),
        _call(3, "model/list"),
        _reply(3, {"data": models}),
    ]

    def finish_turn(rpc: int, turn: str):
        return [
            _call(rpc, "turn/start"),
            _notify("turn/completed", threadId=NATIVE_ID, turn={"id": turn, "status": "completed"}),
            _reply(rpc, {"turn": {"id": turn}}),
        ]

    first = _spawn(
        monkeypatch,
        [
            *account,
            _call(4, "thread/start"),
            _reply(4, _start_result(rig.vault)),
            *finish_turn(5, "initial"),
            *finish_turn(6, "changed"),
            *finish_turn(7, "default"),
        ],
        tmp_path,
    )
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(
            ws, sid, provider="codex", expected_model=None, expected_effort="future-level"
        )
        assert opened["data"]["effort"] == "future-level"
        started = _mutate(ws, opened, "turn.send", text="First")
        assert started[0]["data"]["effort"] == "future-level"
        invalid = _mutate(ws, opened, "session.set_effort", effort="high")
        assert invalid[-1]["data"] == {"status": "rejected", "reason": "invalid_effort"}
        low = _mutate(ws, opened, "session.set_effort", effort="low")
        assert low[0]["data"]["effort"] == "low"
        assert low[-1]["data"]["status"] == "applied"
        assert _mutate(ws, opened, "turn.send", text="Second")[-1]["data"]["status"] == "applied"
        switched = _mutate(ws, opened, "session.set_model", model="gpt-y")
        assert switched[0]["data"]["effort"] == "medium"
        assert _mutate(ws, opened, "turn.send", text="Third")[-1]["data"]["status"] == "applied"
        assert (
            _mutate(ws, opened, "session.set_effort", effort="high")[-1]["data"]["status"]
            == "applied"
        )
    turns = [  # each check of the account has a process of its own
        frame["params"]
        for child in first.children
        for frame in child.process.replayer.seen
        if frame.get("method") == "turn/start"
    ]
    assert [(turn.get("model"), turn["effort"]) for turn in turns] == [
        (None, "future-level"),
        (None, "low"),
        ("gpt-y", "medium"),
    ]

    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"] == {
            "provider": "codex",
            "model": "gpt-y",
            "effort": "high",
            "mode": "full_access",
        }
        _spawn(monkeypatch, account, tmp_path)
        reset = _mutate(ws, reopened, "session.set_effort", effort="medium")
        assert reset[-1]["data"]["status"] == "applied"
        second = _spawn(
            monkeypatch,
            [
                *account,
                _call(4, "thread/read"),
                _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(rig.vault)}}),
                _call(5, "thread/resume"),
                _reply(5, {**_start_result(rig.vault), "model": "gpt-y"}),
                *finish_turn(6, "resumed"),
            ],
            tmp_path,
        )
        started = _mutate(ws, reopened, "turn.send", text="Continue")
        assert started[0]["data"]["resumed"] is True
        assert started[0]["data"]["effort"] == "medium"
    [resumed] = [
        frame["params"]
        for child in second.children
        for frame in child.process.replayer.seen
        if frame.get("method") == "turn/start"
    ]
    assert (resumed["threadId"], resumed["model"], resumed["effort"]) == (
        NATIVE_ID,
        "gpt-y",
        "medium",
    )


def _ready_tree(rig: Rig, workspace_id: str, path: Path) -> str:
    path.mkdir()
    tree_id, stamp = ident(), session.now_iso()
    rig.state.store.insert_worktree(
        {
            "worktree_id": tree_id,
            "workspace_id": workspace_id,
            "path": str(path),
            "branch": f"feat/{path.name}",
            "base_oid": "a" * 40,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        },
        limit=16,
    )
    rig.state.store.update_worktree_state(tree_id, "creating", "ready", stamp)
    return tree_id


@pytest.mark.parametrize("change", ["approve", "vault", "replace", "unshare", "policy"])
def test_protected_chat_reviews_only_the_pinned_shared_checkout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    project = tmp_path / "project"
    project.mkdir()
    folder, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    trusted = rig.workspaces.set_policy(
        ident(), folder.workspace_id, folder.policy_revision, "ordinary", []
    )
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([folder.workspace_id])})
    service = ProjectService(rig.state.store, rig.workspaces, configured=rig.settings.work_home)
    home, _ = service.place(service.ensure(folder.workspace_id))
    checkout = home / "checkout"
    _ready_tree(rig, folder.workspace_id, checkout)
    blocked = []
    if change == "approve":
        kept = home / "retained"
        tree = _ready_tree(rig, folder.workspace_id, kept)
        rig.state.store.update_worktree_state(tree, "ready", "kept", session.now_iso())
        other = tmp_path / "other"
        other.mkdir()
        foreign, _ = rig.workspaces.register_existing(ident(), str(other), kind="code")
        _ready_tree(rig, foreign.workspace_id, home / "foreign")
        for path in (kept, home / "foreign"):
            blocked.extend(
                [
                    _command_request(path, path.name),
                    expect({"id": path.name, "result": {"decision": "decline"}}),
                ]
            )
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert (
            _mutate(ws, opened, "session.set_mode", mode="ask")[-1]["data"]["status"] == "applied"
        )
        command = "gh pr status"
        sandbox = {**WORKSPACE, "writableRoots": [str(project), str(home)]}
        decision = "accept" if change == "approve" else "decline"
        finish = [
            expect({"id": "command", "result": {"decision": decision}}),
            _notify("turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}),
        ]
        started = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/start"),
                _reply(
                    4,
                    {
                        **_start_result(rig.vault, sandbox),
                        "approvalPolicy": "on-request",
                        "approvalsReviewer": "user",
                    },
                ),
                _call(5, "turn/start"),
                _notify("turn/started", threadId=NATIVE_ID, turn={"id": TURN}),
                _reply(5, {"turn": {"id": TURN}}),
                *blocked,
                _command_request(checkout, command=command),
                *finish,
            ],
            tmp_path,
        )
        sent = _mutate(ws, opened, "turn.send", text="Inspect this checkout")
        assert sent[-1]["data"]["status"] == "applied", sent
        while not any(event["type"] == "permission.requested" for event in sent):
            sent.append(recv(ws, HANG_GUARD_S))
        card = next(event for event in sent if event["type"] == "permission.requested")
        assert card["data"]["host_command"] == command and card["data"]["summary"] == str(checkout)
        seen = started.children[0].process.replayer.seen
        assert not any(frame.get("id") == "command" for frame in seen)
        if change == "vault":
            rig.vault.rename(tmp_path / "previous-vault")
            rig.vault.mkdir()
        else:
            if change == "replace":
                checkout.rename(home / "previous")
                checkout.mkdir()
            elif change == "unshare":
                rig.settings.patch(ident(), 1, {"chat.workspace_ids": "[]"})
            elif change == "policy":
                # Even returning to ordinary cannot restore the original approval.
                revoked = rig.workspaces.set_policy(
                    ident(), trusted.workspace_id, trusted.policy_revision, "existing_readonly", []
                )
                rig.workspaces.set_policy(
                    ident(), revoked.workspace_id, revoked.policy_revision, "ordinary", []
                )
        result = _mutate(
            ws,
            opened,
            "permission.respond",
            allow=True,
            tool_use_id=card["data"]["tool_use_id"],
            native_request=card["native_request"],
        )
        assert result[-1]["data"]["status"] == "applied"
        while not any(event["type"] == "turn.done" for event in result):
            result.append(recv(ws, HANG_GUARD_S))
        assert [frame.get("result") for frame in seen if frame.get("id") == "command"] == [
            {"decision": decision}
        ]
        if change != "approve":
            assert any(event["type"] == "request.cancelled" for event in result)
    with _client(rig) as client, authed(client) as ws:
        assert _open(ws, sid, existing_only=True)["data"]["mode"] == "ask"


def test_a_new_worktree_in_a_shared_project_does_not_stop_the_next_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    project = tmp_path / "project"
    project.mkdir()
    folder, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    rig.workspaces.set_policy(ident(), folder.workspace_id, folder.policy_revision, "ordinary", [])
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([folder.workspace_id])})
    service = ProjectService(rig.state.store, rig.workspaces, configured=rig.settings.work_home)
    home, _ = service.place(service.ensure(folder.workspace_id))
    _ready_tree(rig, folder.workspace_id, home / "first")
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")

    def turn(call_id: int) -> list[Any]:
        return [
            _call(call_id, "turn/start"),
            _notify("turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}),
            _reply(call_id, {"turn": {"id": TURN}}),
        ]

    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        start = [_call(4, "thread/start"), _reply(4, _start_result(rig.vault))]
        first = _spawn(monkeypatch, [*_setup(tmp_path), *start, *turn(5)], tmp_path)
        sent = _mutate(ws, opened, "turn.send", text="First")
        assert sent[-1]["data"]["status"] == "applied"
        _ready_tree(rig, folder.workspace_id, home / "second")
        resume = [
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(rig.vault)}}),
            _call(5, "thread/resume"),
            _reply(5, _start_result(rig.vault)),
        ]
        second = _spawn(monkeypatch, [*_setup(tmp_path), *resume, *turn(6)], tmp_path)
        sent = _mutate(ws, opened, "turn.send", text="Second")
        assert sent[-1]["data"]["status"] == "applied"
        assert not any(frame["type"] == "error" for frame in sent)
    for spawner in (first, second):
        seen = spawner.children[0].process.replayer.seen
        assert [f["method"] for f in seen if f.get("method") == "turn/start"] == ["turn/start"]


@pytest.mark.parametrize("worktrees", [False, True])
def test_multi_project_chat_keeps_permissions_and_rechecks_roots(
    tmp_path: Path, worktrees: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    projects = []
    for name in ("primary", "secondary"):
        project = tmp_path / name
        project.mkdir()
        row, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
        rig.workspaces.set_policy(ident(), row.workspace_id, row.policy_revision, "ordinary", [])
        projects.append(row)
    first, extra = projects
    sid = ident()
    primary = Path(first.root.display)
    secondary = Path(extra.root.display)
    additional = {
        "workspace_id": extra.workspace_id,
        "display_root": extra.root.display,
        "physical_id": extra.root.physical_id,
    }
    tree_id = None
    if worktrees:
        primary, secondary = tmp_path / "primary-tree", tmp_path / "secondary-tree"
        tree_id = _ready_tree(rig, first.workspace_id, primary)
        additional["worktree_id"] = _ready_tree(rig, extra.workspace_id, secondary)
    rig.state.store.put_session_root(
        {
            "session_id": sid,
            "workspace_id": first.workspace_id,
            "worktree_id": tree_id,
            "display_root": str(primary),
            "created_at": session.now_iso(),
            "additional_roots": [additional],
        }
    )
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["mode"] == "full_access"
        mode = _mutate(ws, opened, "session.set_mode", mode="auto_review")
        assert mode[-1]["data"]["status"] == "applied"
        assert mode[0]["type"] == "status" and mode[0]["data"]["mode"] == "auto_review"
        # A missing secondary registration or tree must block the whole launch.
        secondary.rename(tmp_path / "previous")
        launch = AsyncMock()
        monkeypatch.setattr(chats, "CodexDriver", launch)
        refused = _mutate(ws, opened, "turn.send", text="Inspect both projects")
        assert refused[-1]["data"]["status"] == "rejected"
        launch.assert_not_called()


@pytest.mark.parametrize("state", ["present", "removed", "missing", "untrusted"])
def test_a_vault_chat_starts_without_a_shared_project_that_is_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    rig = Rig(tmp_path)
    project = tmp_path / "project"
    project.mkdir()
    folder, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    trusted = rig.workspaces.set_policy(
        ident(), folder.workspace_id, folder.policy_revision, "ordinary", []
    )
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([folder.workspace_id])})
    if state == "removed":
        rig.workspaces.remove(folder.workspace_id)
    elif state == "missing":
        project.rename(tmp_path / "moved")
    elif state == "untrusted":
        rig.workspaces.set_policy(
            ident(), folder.workspace_id, trusted.policy_revision, "existing_readonly", []
        )
    roots: list[tuple[str, ...]] = []

    def factory(
        _exe: Path, _cwd: Path, *, model: Any, thread_id: Any, save_thread: Any, emit: Any, **p: Any
    ) -> FakeCodex:
        roots.append(tuple(p["additional_roots"]))
        driver = FakeCodex(model, thread_id, save_thread, emit)
        ready = driver.open

        async def checked_open() -> Any:
            await p["check_roots"]()  # as CodexDriver.open does first
            return await ready()

        monkeypatch.setattr(driver, "open", checked_open)
        return driver

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        sent = _mutate(ws, opened, "turn.send", text="Hello")
        assert sent[-1]["data"]["status"] == "applied"
        assert [f for f in sent if f["type"] == "error"] == []
    assert roots == [(str(project),) if state == "present" else ()]


def test_a_failed_open_without_an_own_account_requires_model_review(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    with _client(rig) as client, authed(client) as ws:
        monkeypatch.setattr(roster, "CODEX", replace(CODEX, own_account=False))
        monkeypatch.setattr(rig.state.store, "session_origin", Mock(side_effect=StateError("busy")))
        answer = _open(ws, ident(), provider="codex", existing_only=True, expected_model="gpt-x")
        assert answer["type"] == "session.open.refused"
        assert answer["data"] == {"reason": "model_review_required"}


def test_a_new_chat_is_refused_with_an_answer_when_the_store_is_busy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    with _client(rig) as client, authed(client) as ws:

        def busy(*_args: Any) -> None:
            raise StateError("busy")

        monkeypatch.setattr(rig.state.store, "get_session_metadata", busy)
        request = ident()
        ws.send_json({"type": "session.open", "session_id": ident(), "request_id": request})
        answer = recv(ws, HANG_GUARD_S)
    assert (answer["type"], answer["request_id"]) == ("session.open.refused", request)
    assert answer["data"]["reason"] == "storage_unavailable"


def test_listings_overlap_and_keep_the_first_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from viki_agent.drivers.claude.chats import ClaudeChats
    from viki_agent.events import SessionsResult

    order: list[str] = []

    async def first(_self: object) -> SessionsResult:
        order.append("first")
        resume = asyncio.Event()
        asyncio.get_running_loop().call_soon(resume.set)
        async with asyncio.timeout(HANG_GUARD_S):
            await resume.wait()
        order.append("done")
        return SessionsResult(sessions=[], state="partial", reason="scan_budget", omitted=3)

    async def second(_self: object) -> SessionsResult:
        order.append("second")
        return SessionsResult(sessions=[], state="error", reason="read_failed")

    monkeypatch.setattr(ClaudeChats, "rows", first)
    monkeypatch.setattr(chats.CodexChats, "rows", second)
    with _client(Rig(tmp_path)) as client:
        listing = client.get("/api/sessions", headers={"Authorization": f"Bearer {TOKEN}"})
    assert order == ["first", "second", "done"]
    assert listing.json() == {
        "sessions": [],
        "state": "partial",
        "reason": "scan_budget",
        "omitted": 3,
    }
