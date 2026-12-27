"""The chat list, vault rail and project lifecycle in one window's server."""

from __future__ import annotations

import asyncio
import sqlite3
import threading
from contextlib import closing
from dataclasses import asdict, replace
from pathlib import Path
from unittest.mock import Mock

import httpx
import pytest

from tests.conversations.test_codex_sessions import _client, _open
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, Rig, authed, ident
from tests.test_server import BASE, BEARER, NEW, ORIGIN, EmptyCatalog, _p1_app
from viki_agent import rails, server, session
from viki_agent.code.check_runs import CheckRunner
from viki_agent.code.previews import PreviewService
from viki_agent.code.terminals import TerminalService
from viki_agent.drivers.base import StartError
from viki_agent.drivers.codex import chats
from viki_agent.events import GitChip, Rails, SessionRow, SessionsResult, VaultCounts
from viki_agent.workspaces import WorkspaceError, WorkspaceService


@pytest.mark.parametrize("partial", [False, True])
async def test_sessions_keep_catalog_rows_when_bot_ownership_is_busy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, partial: bool
) -> None:
    row = SessionRow(
        session_id=NEW,
        title="Shopping",
        first_prompt="Make a list",
        entrypoint="cli",
        modified="2026-09-11T08:00:00Z",
        cli_version="2.1.266",
        other=False,
    )
    listing = SessionsResult(sessions=[row], state="ready")
    if partial:
        listing = replace(listing, state="partial", reason="time_budget", omitted=2)
    app = _p1_app(tmp_path)
    monkeypatch.setattr(EmptyCatalog, "list_sessions", lambda self: listing)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=BASE, headers=BEARER) as client:
        with closing(sqlite3.connect(app.state.bots.store.path, isolation_level=None)) as writer:
            writer.execute("BEGIN EXCLUSIVE")
            response = await client.get("/api/sessions")
    assert response.status_code == 200
    expected = listing if partial else replace(listing, state="error", reason="read_failed")
    assert response.json() == asdict(expected)


RAIL = Rails(
    agents=[],
    gates=[],
    routines=[],
    counts=VaultCounts(knowledge=7, sources=2, inbox=1),
    git=GitChip(branch="main", head="abc123", committed_at="", dirty=0),
)


@pytest.mark.parametrize("disconnect", [False, True])
async def test_three_polls_share_one_walk_and_leave_sessions_available(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, disconnect: bool
) -> None:
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()

    def read(_vault: Path, _project: Path) -> Rails:
        loop.call_soon_threadsafe(started.set)
        assert release.wait(HANG_GUARD_S)
        return RAIL

    walk = Mock(side_effect=read)
    monkeypatch.setattr(rails, "rails_read", walk)
    transport = httpx.ASGITransport(app=_p1_app(tmp_path))
    async with httpx.AsyncClient(transport=transport, base_url=BASE, headers=BEARER) as client:
        polls = [asyncio.create_task(client.get("/api/rails")) for _ in range(3)]
        try:
            await asyncio.wait_for(started.wait(), HANG_GUARD_S)
            before = loop.time()
            sessions = await asyncio.wait_for(client.get("/api/sessions"), HANG_GUARD_S)
            assert loop.time() - before < 5
            assert sessions.status_code == 200
            if disconnect:
                closed = polls.pop()
                closed.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await closed
        finally:
            release.set()
        responses = await asyncio.gather(*polls)
    assert walk.call_count == 1
    for response in responses:
        assert response.status_code == 200
        assert response.content == responses[0].content
        assert response.json()["counts"] == asdict(RAIL.counts)
        assert "changes" not in response.json() and "counts_state" not in response.json()


async def test_a_rail_timeout_uses_the_last_completed_walk_and_keeps_the_next_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()

    def read(_vault: Path, _project: Path) -> Rails:
        assert release.wait(HANG_GUARD_S)
        return RAIL

    walk = Mock(side_effect=read)
    monkeypatch.setattr(rails, "rails_read", walk)
    transport = httpx.ASGITransport(app=_p1_app(tmp_path))
    async with httpx.AsyncClient(transport=transport, base_url=BASE, headers=BEARER) as client:
        try:
            with monkeypatch.context() as clock:
                clock.setattr(server, "RAILS_WAIT_S", 0)
                first = await client.get("/api/rails")
                assert first.status_code == 503 and first.json() == {"error": "unavailable"}
        finally:
            release.set()
        fresh = await client.get("/api/rails")
        assert fresh.status_code == 200 and walk.call_count == 1
        release.clear()
        try:
            with monkeypatch.context() as clock:
                clock.setattr(server, "RAILS_WAIT_S", 0)
                stale = await client.get("/api/rails")
                assert stale.status_code == 200 and stale.content == fresh.content
        finally:
            release.set()
        assert (await client.get("/api/rails")).status_code == 200
        assert walk.call_count == 2


async def test_a_failed_walk_is_reported_and_the_next_poll_can_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rails, "rails_read", Mock(side_effect=[TimeoutError(), RAIL]))
    transport = httpx.ASGITransport(app=_p1_app(tmp_path), raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=BASE, headers=BEARER) as client:
        assert (await client.get("/api/rails")).status_code == 500
        assert (await client.get("/api/rails")).status_code == 200


@pytest.mark.parametrize(
    ("service", "name"),
    [(PreviewService, "preview"), (CheckRunner, "check"), (TerminalService, "terminal")],
)
async def test_a_project_can_be_removed_after_its_work_stops(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, service: type, name: str
) -> None:
    project = tmp_path / "project"
    project.mkdir()
    live: set[str] = set()

    def prepare(spaces: WorkspaceService) -> None:
        row, _ = spaces.register_existing(ident(), str(project), kind="code")
        live.add(row.workspace_id)

    monkeypatch.setattr(service, "in_workspace", lambda self, workspace_id: workspace_id in live)
    transport = httpx.ASGITransport(app=_p1_app(tmp_path, prepare=prepare))
    path = f"/api/v2/workspaces/{next(iter(live))}/remove"
    headers = {**BEARER, "origin": ORIGIN}
    async with httpx.AsyncClient(transport=transport, base_url=BASE, headers=headers) as client:
        refused = await client.post(path, json={"command_id": ident()})
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "project_busy"
        assert refused.json()["error"]["running"] == name
        live.clear()
        removed = await client.post(path, json={"command_id": ident()})
        assert removed.status_code == 200 and removed.json()["removed"]


@pytest.mark.parametrize("unresolved", [False, True])
def test_chat_launch_rechecks_the_protected_vaults_current_location(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, unresolved: bool
) -> None:
    rig = Rig(tmp_path)
    project = tmp_path / "project"
    project.mkdir()
    row, _ = rig.workspaces.register_existing(ident(), str(project), kind="code")
    rig.workspaces.set_policy(ident(), row.workspace_id, row.policy_revision, "ordinary", [])
    other = tmp_path / "other"
    other.mkdir()
    vault, _ = rig.workspaces.register_existing(ident(), str(other))
    rig.workspaces.set_policy(ident(), vault.workspace_id, vault.policy_revision, "protected", [])
    sid = ident()
    rig.state.store.put_session_root(
        {
            "session_id": sid,
            "workspace_id": row.workspace_id,
            "worktree_id": None,
            "display_root": row.root.display,
            "created_at": session.now_iso(),
        }
    )

    # Exercise the same scope callback as the driver, without starting a provider.
    manager = rig.manager()
    capture = Mock(wraps=chats.open_codex)
    monkeypatch.setattr(chats, "open_codex", capture)
    monkeypatch.setattr(rig, "manager", lambda: manager)
    with _client(rig) as client, authed(client) as ws:
        _open(ws, sid, provider="codex")
        scope = capture.call_args.kwargs["resolve_scope"]
        assert ws.portal.call(scope, sid).cwd == project
        other.rename(project / "moved")
        message = "The folder overlaps a protected vault."
        if unresolved:
            error = WorkspaceError("protected_unresolved", name="Other", path=str(other))
            monkeypatch.setattr(rig.workspaces, "refuse_protected_overlap", Mock(side_effect=error))
            message = error.message
        with pytest.raises(StartError) as refused:
            ws.portal.call(scope, sid)
        assert refused.value.code == "bad_request" and refused.value.message == message
