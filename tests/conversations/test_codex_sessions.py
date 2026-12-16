"""A window can use both agents and reopen Codex history without a provider account."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest
from starlette.testclient import TestClient, WebSocketTestSession

from tests.conversations.test_session import watch
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, TOKEN, Rig, authed, ident, recv
from tests.test_codex_driver import (
    HOST_POLICY,
    TURN,
    _call,
    _command_request,
    _hello,
    _notify,
    _reply,
    _setup,
    _spawn,
    _start_result,
)
from tests.vaults.test_vault_excerpts import ACTIVE, part, vault
from viki_agent import session
from viki_agent.app import codex_login
from viki_agent.app.codex_login import CodexLogin
from viki_agent.code.projects import ProjectService
from viki_agent.conversations import codex
from viki_agent.conversations.codex import CodexConversations
from viki_agent.conversations.drafts import draft_scope
from viki_agent.conversations.turn_parts import render_excerpt_block
from viki_agent.drivers.base import Answer
from viki_agent.drivers.codex.vault_edits import VaultEditTools
from viki_agent.events import Event, ModelOption, SessionStarted, TextDone, TurnDone, Usage
from viki_agent.server import create_app
from viki_agent.turn_input import TurnInput

from replay import expect

NATIVE_ID = "018d1234-7777-7999-8aaa-123456789012"
VAULT_WRITE = {
    "type": "workspaceWrite",
    "writableRoots": [],
    "excludeTmpdirEnvVar": True,
    "excludeSlashTmp": True,
    "networkAccess": False,
}


async def test_codex_dispatch_reads_reviewed_excerpt_from_its_selected_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    (rig.vault / "example.md").write_text("Keep this line\n", encoding="utf-8")
    manager = rig.manager()
    manager.bind_excerpts(vault(rig.vault), ACTIVE)
    sid = ident()
    binding = rig.state.store.create_codex_session(sid, draft_scope(rig.vault), None, "2000-01-01")

    async def root(_sid: str) -> Path:
        return rig.vault

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        return FakeCodex(
            params["model"], params["thread_id"], params["save_thread"], params["emit"]
        )

    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(session, "CodexDriver", factory)
    actor = manager.open_codex(binding, root=root, home=rig.data / "codex")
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


@pytest.mark.parametrize("mode", ["default", "acceptEdits", "auto", "plan"])
@pytest.mark.parametrize("project", [True, False], ids=["project", "protected_vault"])
def test_codex_uses_chat_default_and_keeps_the_choice_after_reopen(
    tmp_path: Path, mode: str, project: bool
) -> None:
    rig = Rig(tmp_path)
    rig.settings.patch(ident(), 0, {"chat.default_mode": mode})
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
        if not project:
            assert opened["data"]["vault_access"] == {"enabled": False, "active": False}
        other = "plan" if mode != "plan" else "acceptEdits"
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
        assert first["data"]["mode"] == "default"
        rig.settings.patch(ident(), 0, {"chat.default_mode": "plan"})
        assert _open(ws, ident(), provider="codex")["data"]["mode"] == "plan"
        rig.settings.patch(ident(), 1, {"chat.default_mode": None})
        assert _open(ws, ident(), provider="codex")["data"]["mode"] == "default"


def test_existing_codex_vault_without_grant_requires_explicit_access(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    sid = ident()
    rig.state.store.create_codex_session(
        sid, draft_scope(rig.vault), None, session.now_iso(), mode="acceptEdits"
    )
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, existing_only=True)
        assert not opened["data"]["vault_access"]["enabled"]
        assert opened["data"]["mode"] == "acceptEdits"
        binding = rig.state.store.codex_session(sid)
        assert binding is not None and binding["vault_write_identity"] is None
        changed = _mutate(ws, opened, "session.set_vault_edits", allow=True)
        assert changed[-1]["data"]["status"] == "applied"
        assert any(f["type"] == "status" and f["data"]["mode"] == "acceptEdits" for f in changed)


def test_protected_codex_opt_in_resumes_and_revokes_an_active_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    assert rig.workspaces.resolve_active().workspace.policy == "existing_readonly"
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["vault_access"] == {"enabled": False, "active": False}
        assert opened["data"]["mode"] == "default"
        assert opened["data"]["host_access"] == {"root": None}
        assert _mutate(ws, opened, "session.set_host_access", allow=True)[-1]["data"] == {
            "status": "rejected",
            "reason": "invalid_command",
        }
        changed = _mutate(ws, opened, "session.set_mode", mode="acceptEdits")
        assert changed[-1]["data"]["status"] == "applied"
        assert changed[0]["data"]["mode"] == "acceptEdits"
        binding = rig.state.store.codex_session(sid)
        assert binding is not None and binding["vault_write_identity"] is None
        grant = _mutate(ws, opened, "session.set_vault_edits", allow=True)
        assert grant[-1]["data"]["status"] == "applied"
        assert grant[0]["data"] == {"enabled": True, "active": False}
        started = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/start"),
                _reply(4, _start_result(rig.vault, VAULT_WRITE)),
                _call(5, "turn/start"),
                _notify(
                    "turn/completed",
                    threadId=NATIVE_ID,
                    turn={"id": "first", "status": "completed"},
                ),
                _reply(5, {"turn": {"id": "first"}}),
            ],
            tmp_path,
        )
        frames = _mutate(ws, opened, "turn.send", text="Draft the note")
        assert frames[-1]["data"]["status"] == "applied"
        assert frames[0]["data"]["mode"] == "acceptEdits"

    launch = started.children[0].process.replayer.seen[4]["params"]
    assert launch["sandbox"] == "workspace-write"
    assert launch["cwd"] == str(rig.vault)
    assert launch["approvalPolicy"] == "never"
    assert launch["config"]["sandbox_workspace_write"] == {
        "writable_roots": [],
        "exclude_tmpdir_env_var": True,
        "exclude_slash_tmp": True,
        "network_access": False,
    }
    assert "mcp_servers" not in launch["config"]
    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["vault_access"] == {"enabled": True, "active": False}
        assert reopened["data"]["mode"] == "acceptEdits"
        resumed = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/read"),
                _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(rig.vault)}}),
                _call(5, "thread/resume"),
                _reply(5, _start_result(rig.vault, VAULT_WRITE)),
                _call(6, "turn/start"),
                _reply(6, {"turn": {"id": "active"}}),
            ],
            tmp_path,
        )
        assert _mutate(ws, reopened, "turn.send", text="Edit")[-1]["data"]["status"] == "applied"
        changed = _mutate(ws, reopened, "session.set_vault_edits", allow=False)
        assert changed[-1]["data"]["status"] == "applied"
        assert changed[-2]["data"] == {"enabled": False, "active": False}
        assert any(f["type"] == "turn.done" and f["data"]["status"] == "cancelled" for f in changed)
        assert resumed.children[0].released
        resume_params = resumed.children[0].process.replayer.seen[5]["params"]
        assert resume_params["threadId"] == NATIVE_ID
        assert resume_params["sandbox"] == "workspace-write"
        assert (
            resumed.children[0].process.replayer.seen[6]["params"]["sandboxPolicy"] == VAULT_WRITE
        )

        readonly = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/read"),
                _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(rig.vault)}}),
                _call(5, "thread/resume"),
                _reply(5, _start_result(rig.vault)),
                _call(6, "turn/start"),
                _reply(6, {"turn": {"id": "readonly"}}),
            ],
            tmp_path,
        )
        frames = _mutate(ws, reopened, "turn.send", text="Read it")
        assert frames[0]["data"]["mode"] == "read-only"
        params = readonly.children[0].process.replayer.seen[6]["params"]
        assert params["sandboxPolicy"] == {"type": "readOnly", "networkAccess": False}
        assert params["threadId"] == NATIVE_ID
    row = rig.state.store.codex_session(sid)
    assert row is not None and row["vault_write_identity"] is None


def test_protected_codex_refuses_a_replaced_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    monkeypatch.setattr(session, "find_codex_cli", lambda: pytest.fail("launched a replaced vault"))
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        grant = _mutate(ws, opened, "session.set_vault_edits", allow=True)
        assert grant[-1]["data"]["status"] == "applied"
        rig.state.store.bind_codex_thread(sid, NATIVE_ID)
        rig.vault.rename(tmp_path / "original")
        rig.vault.mkdir()
        refused = _mutate(ws, opened, "turn.send", text="Do not edit the new folder")
        assert refused[-1]["data"]["status"] == "rejected"
        assert any(f["type"] == "error" and "folder" in f["data"]["message"] for f in refused)


def test_codex_vault_opt_in_is_unavailable_in_a_read_only_vault(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        assert "vault_access" not in opened["data"]
        assert _mutate(ws, opened, "session.set_vault_edits", allow=True)[-1]["data"] == {
            "status": "rejected",
            "reason": "invalid_command",
        }


@pytest.mark.parametrize("chat_only", [False, True])
def test_codex_host_access_is_unavailable_in_read_only_and_chat_only(
    tmp_path: Path, chat_only: bool
) -> None:
    rig = Rig(tmp_path)
    if chat_only:
        rig.workspaces.select(ident(), None)
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        assert "host_access" not in opened["data"]
        assert _mutate(ws, opened, "session.set_host_access", allow=True)[-1]["data"] == {
            "status": "rejected",
            "reason": "invalid_command",
        }


def test_plan_without_note_admission_cannot_enable_host_access(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "ordinary", [])
    rig.settings.patch(ident(), 0, {"chat.default_mode": "plan"})
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        assert opened["data"]["mode"] == "plan"
        change = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert change[-1]["data"] == {"status": "rejected", "reason": "invalid_command"}


def test_ordinary_vault_host_grant_refuses_policy_changes_before_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    workspace = rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "ordinary", [])
    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        assert opened["data"]["host_access"] == {"root": None}
        assert (
            _mutate(ws, opened, "session.set_mode", mode="acceptEdits")[-1]["data"]["status"]
            == "applied"
        )
        changed = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert changed[-2]["data"] == {"root": str(rig.vault)}
        assert changed[-1]["data"]["status"] == "applied"
        rig.workspaces.set_policy(
            ident(), rig.workspace_id, workspace.policy_revision, "protected", []
        )
        refused = _mutate(ws, opened, "turn.send", text="Check Docker")
        assert refused[-1]["data"]["status"] == "rejected"
        assert any(
            f["type"] == "error" and "no longer trusted" in f["data"]["message"] for f in refused
        )


@pytest.mark.parametrize("worktree", [False, True])
def test_codex_window_revokes_pending_command_and_resumes_restricted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, worktree: bool
) -> None:
    rig = Rig(tmp_path)
    rig.settings.patch(ident(), 0, {"chat.default_mode": "acceptEdits"})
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
    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["host_access"] == {"root": None}
        changed = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert changed[-2]["data"] == {"root": str(project)}
        assert changed[-1]["data"]["status"] == "applied"
        started = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/start"),
                _reply(
                    4,
                    {
                        **_start_result(project, VAULT_WRITE),
                        "approvalPolicy": HOST_POLICY,
                        "approvalsReviewer": "user",
                    },
                ),
                _call(5, "turn/start"),
                _notify("turn/started", threadId=NATIVE_ID, turn={"id": TURN}),
                _reply(5, {"turn": {"id": TURN}}),
                _command_request(project),
                _call(6, "turn/interrupt"),  # keep the native session waiting until it closes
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
        changed = _mutate(ws, opened, "session.set_host_access", allow=False)
        assert any(
            f["type"] == "session.codex_host_access" and f["data"] == {"root": None}
            for f in changed
        )
        assert changed[-1]["data"]["status"] == "applied"
        assert any(f["type"] == "request.cancelled" for f in changed)
        assert any(f["type"] == "turn.done" and f["data"]["status"] == "cancelled" for f in changed)
        assert started.children[0].released
        assert not any(
            frame.get("id") == "command" for frame in started.children[0].process.replayer.seen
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
                _reply(5, _start_result(project, VAULT_WRITE)),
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
        assert requests[6]["params"]["sandboxPolicy"] == VAULT_WRITE
        assert (
            _mutate(ws, opened, "session.set_host_access", allow=True)[-1]["data"]["status"]
            == "applied"
        )

    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["host_access"] == {"root": None}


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
        effort: str | None,
        vault_tools: VaultEditTools | None,
        vault_mode: str | None,
        check_vault: Callable[[], None] | None,
        check_host: object,
        host_grant_current: Callable[[], bool] | None,
        excluded_host_roots: tuple[Path, ...],
        additional_roots: tuple[str, ...],
        check_roots: object,
    ) -> FakeCodex:
        assert exe == tmp_path / "codex.exe"
        assert cwd == rig.vault and home == rig.data / "codex"
        assert not writable
        assert effort is None
        assert not additional_roots and callable(check_roots)
        assert vault_tools is None
        assert vault_mode is None and check_vault is None
        assert check_host is None and host_grant_current is None and not excluded_host_roots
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
        assert _history(ws, codex)["events"][1]["data"]["text"] == "Previous reply"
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
            history = _history(ws, reopened)
            assert history["events"][1]["data"]["text"] == "Previous reply"
            assert history["next_before_uuid"] != "opaque-page"
            frames = _mutate(ws, reopened, "turn.send", text="Continue")
            assert frames[0]["data"]["resumed"] is True
    assert len(actors) == 2 and actors[-1].thread_id == NATIVE_ID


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
    rig.state.store.create_codex_session(sid, scope, None, "2000-01-01")
    rig.state.store.bind_codex_thread(sid, NATIVE_ID)
    rpc = AsyncMock()
    getattr(rpc, stall).side_effect = pending
    monkeypatch.setattr(codex, "find_cli", lambda: tmp_path / "synthetic.exe")
    monkeypatch.setattr(codex, "CodexRPC", lambda *_args, **_kwargs: rpc)
    monkeypatch.setattr(codex, "_LIST_DEADLINE_S", 0)
    async with asyncio.timeout(HANG_GUARD_S):
        rows = await CodexConversations(rig.data).listing(rig.state.store.codex_sessions(scope, 1))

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
    # A format-52 binding created by the original release has a hard-coded "high" placeholder.
    rig.state.store.update(
        sid, lambda _row: {"mode": "default", "model": "gpt-example", "effort": "high"}
    )
    with _client(rig) as client, authed(client) as ws:
        response = client.patch(
            f"/api/v2/sessions/{sid}/prefs",
            headers={"Authorization": f"Bearer {TOKEN}", "Origin": "http://127.0.0.1:8765"},
            json={"effort": "max"},
        )
        assert response.status_code == 409
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"] == {"provider": "codex", "model": "gpt-example"}
        assert not rig.drivers


def test_codex_effort_follows_the_model_and_reopens_with_the_saved_choice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(codex_login, "find_cli", lambda: tmp_path / "codex.exe")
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
    turns = [
        frame["params"]
        for frame in first.children[0].process.replayer.seen
        if frame.get("method") == "turn/start"
    ]
    assert [(turn.get("model"), turn["effort"]) for turn in turns] == [
        (None, "future-level"),
        (None, "low"),
        ("gpt-y", "medium"),
    ]

    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"] == {"provider": "codex", "model": "gpt-y", "effort": "high"}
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
    resumed = second.children[0].process.replayer.seen[-1]["params"]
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


@pytest.mark.parametrize("change", ["approve", "vault", "plan", "replace", "unshare", "policy"])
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
    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["host_access"] == {"root": None}
        assert _mutate(ws, opened, "session.set_host_access", allow=True)[-1]["data"] == {
            "status": "rejected",
            "reason": "invalid_command",
        }
        edits = _mutate(ws, opened, "session.set_vault_edits", allow=True, mode="acceptEdits")
        assert edits[-1]["data"]["status"] == "applied"
        host = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert host[-1]["data"]["status"] == "applied"
        assert host[-2]["data"] == {"root": str(rig.vault)}
        command = "gh pr status"
        sandbox = {**VAULT_WRITE, "writableRoots": [str(project), str(home)]}
        finish = (
            [
                expect({"id": "command", "result": {"decision": "accept"}}),
                _notify(
                    "turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "completed"}
                ),
            ]
            if change == "approve"
            else [_call(6, "turn/interrupt")]
        )
        started = _spawn(
            monkeypatch,
            [
                *_setup(tmp_path),
                _call(4, "thread/start"),
                _reply(
                    4,
                    {
                        **_start_result(rig.vault, sandbox),
                        "approvalPolicy": HOST_POLICY,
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
            result = _mutate(ws, opened, "session.set_vault_edits", allow=False)
        elif change == "plan":
            result = _mutate(ws, opened, "session.set_mode", mode="plan")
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
        if change == "approve":
            assert [frame.get("result") for frame in seen if frame.get("id") == "command"] == [
                {"decision": "accept"}
            ]
        else:
            assert any(
                event["type"] == "session.codex_host_access" and event["data"] == {"root": None}
                for event in result
            )
            assert any(event["type"] == "request.cancelled" for event in result)
            assert any(
                event["type"] == "turn.done" and event["data"]["status"] == "cancelled"
                for event in result
            )
            assert not any(frame.get("result") == {"decision": "accept"} for frame in seen)
            assert started.children[0].released
    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["host_access"] == {"root": None}
        assert reopened["data"]["vault_access"]["enabled"] == (change != "vault")
        if change in ("plan", "vault"):
            assert (
                _mutate(ws, reopened, "session.set_host_access", allow=True)[-1]["data"]["status"]
                == "rejected"
            )


@pytest.mark.parametrize("worktrees", [False, True])
def test_multi_project_chat_offers_scoped_host_access_and_keeps_modes(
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
        assert opened["data"]["host_access"] == {"root": None}
        assert opened["data"]["mode"] == "default"
        host = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert host[-1]["data"]["status"] == "applied"
        assert host[-2]["data"] == {"root": str(primary)}
        mode = _mutate(ws, opened, "session.set_mode", mode="acceptEdits")
        assert mode[-1]["data"]["status"] == "applied"
        assert mode[0]["type"] == "session.codex_host_access"
        assert mode[0]["data"] == {"root": None}
        assert (
            _mutate(ws, opened, "session.set_host_access", allow=True)[-1]["data"]["status"]
            == "applied"
        )
        # A secondary registration or tree replaced at the same path invalidates
        # the whole opt-in before Codex or any native command can start.
        secondary.rename(tmp_path / "previous")
        secondary.mkdir()
        launch = AsyncMock()
        monkeypatch.setattr(session, "CodexDriver", launch)
        refused = _mutate(ws, opened, "turn.send", text="Inspect both projects")
        assert refused[-1]["data"]["status"] == "rejected"
        assert any(
            frame["type"] == "session.codex_host_access" and frame["data"]["root"] is None
            for frame in refused
        )
        launch.assert_not_called()


def test_host_opt_in_cannot_survive_close_or_a_replaced_vault(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        edits = _mutate(ws, opened, "session.set_vault_edits", allow=True, mode="default")
        assert edits[-1]["data"]["status"] == "applied"
        host = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert host[-1]["data"]["status"] == "applied"
        other = _open(ws, ident(), provider="codex")
        assert other["data"]["host_access"] == {"root": None}
        assert not other["data"]["vault_access"]["enabled"]
        closed = _mutate(ws, opened, "session.close")
        assert closed[-1]["data"]["status"] == "applied"
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["host_access"] == {"root": None}
        assert reopened["data"]["vault_access"]["enabled"]
        assert (
            _mutate(ws, reopened, "session.set_host_access", allow=True)[-1]["data"]["status"]
            == "applied"
        )
        rig.vault.rename(tmp_path / "previous-vault")
        rig.vault.mkdir()
        rejected = _mutate(ws, reopened, "session.set_host_access", allow=True)
        assert rejected[-1]["data"] == {"status": "rejected", "reason": "root_unavailable"}
        assert any(
            frame["type"] == "session.codex_host_access" and frame["data"] == {"root": None}
            for frame in rejected
        )
        # The duplicate enable retired the grant even though there was never a driver.
        assert _open(ws, sid, existing_only=True)["data"]["host_access"] == {"root": None}


def test_protected_mode_choice_and_grant_commit_together(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    rig.workspaces.set_policy(ident(), rig.workspace_id, 1, "protected", [])
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        for mode in ("plan", "unsupported"):
            denied = _mutate(ws, opened, "session.set_vault_edits", allow=True, mode=mode)
            assert denied[-1]["data"]["status"] == "rejected"
        saved = rig.state.store.codex_session(sid)
        assert saved and saved["vault_write_identity"] is None
        result = _mutate(ws, opened, "session.set_vault_edits", allow=True, mode="acceptEdits")
        assert result[-1]["data"]["status"] == "applied"
        assert result[0]["data"] == {"enabled": True, "active": False}
        assert result[1]["data"]["mode"] == "acceptEdits"
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, existing_only=True)
        assert opened["data"]["mode"] == "acceptEdits"
        assert opened["data"]["vault_access"]["enabled"]
