"""`server.create_app`'s storage wiring (AC-13): the storage routes over the window token, the
agent op over a grant, the sizes task started after recovery and stopped before the chats close,
the session temp root bound into every spawn, and an earlier run's leftovers purged."""

from __future__ import annotations

import asyncio
import threading
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.conversations.test_session import watch
from tests.test_server import BASE, BEARER, ORIGIN, TOKEN
from tests.workspace_code.test_roots_server import Folders, _folders
from viki_agent import protection, server
from viki_agent.app.diagnostics import Readiness
from viki_agent.app.settings import SettingsService
from viki_agent.catalog import Catalog
from viki_agent.code.projects import MIN_FREE_BYTES
from viki_agent.code.storage_sizes import GIB, StorageSizes
from viki_agent.config import Config
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.session import SessionManager
from viki_agent.session_temp import ENV
from viki_agent.state import AppState, Prefs

from replay import SID, FakeSpawner, init_frame, out, result_frame, user_in

HANG_GUARD_S = 30  # bounds every wait on another thread, so a failing run cannot hang the suite
STORAGE = "/api/v2/storage"
PREVIEW = "/api/v2/storage/reclaim/preview"
RECLAIM = "/api/v2/storage/reclaim"
WINDOW = {**BEARER, "origin": ORIGIN, "content-type": "application/json"}
UNHELD = "A" * 43  # a well-formed token no preview handed out
TURN = [user_in(), out(init_frame()), out(result_frame())]
REPLY_KEYS = {"measured_at", "measuring", "work_home", "session_temp", "worktrees"}
HOME_KEYS = {"bytes", "complete", "free_bytes", "floor_bytes", "budget_bytes", "over_budget"}


class Spawns:
    """A FakeSpawner that keeps each process's environment."""

    def __init__(self) -> None:
        self.fake = FakeSpawner(TURN)
        self.envs: list[dict[str, str]] = []

    async def __call__(self, argv: Any, cwd: Path, env: Any) -> Any:
        self.envs.append(dict(env))
        return await self.fake(argv, cwd, env)


@dataclass
class Built:
    app: Starlette
    manager: SessionManager
    settings: SettingsService
    spawns: Spawns
    data: Path


def _build(folders: Folders) -> Built:
    """One launch over the folders, with settings and the agent surface, whose chats run the
    real Claude driver against a fake spawner."""
    data = folders.tmp_path / "data"
    state = AppState(data / "state.json", Prefs(mode="auto", effort="low"))
    (folders.tmp_path / "home").mkdir(exist_ok=True)  # the registrations' home holds the work home
    spaces = folders.spaces(state)
    config = Config(
        vault=folders.vault, claude_home=folders.home, cli=Path("fake"), edge=None, data_dir=data
    )
    spawns = Spawns()
    manager = SessionManager(
        config=DriverConfig(
            cli=("claude.exe",),
            vault=folders.vault,
            env={"PATH": "synthetic"},
            spawner=spawns,
            grace_s=0.05,
            poll_s=0.05,
            control_timeout_s=0.05,
        ),
        state=state,
        claude_home=folders.home,
    )
    settings = SettingsService(
        state.store, provider_defaults=lambda: Prefs(), on_chat_defaults=lambda _prefs: None
    )
    app = server.create_app(
        config=config,
        token=TOKEN,
        manager=manager,
        catalog=Catalog(folders.home, folders.vault),
        static_dir=None,
        workspaces=spaces,
        agent_cli=folders.tmp_path / "viki-agent",
        readiness=Readiness(
            config=config, launch_id=str(uuid.uuid4()), git_available=lambda: False
        ),
        opener=lambda _url: None,
        settings=settings,
    )
    return Built(app, manager, settings, spawns, data)


@contextmanager
def running(built: Built) -> Iterator[TestClient]:
    with TestClient(built.app, base_url=BASE) as client:
        yield client


def _grant_headers(built: Built) -> tuple[str, dict[str, str]]:
    grant = built.manager._agent_grants.issue(str(uuid.uuid4()))  # type: ignore[union-attr]
    assert grant is not None
    return grant.id, {"authorization": f"Bearer {grant.token}"}


def test_the_window_reads_the_storage_reply_with_the_budget_read_live(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        first = client.get(STORAGE, headers=BEARER)
        built.settings.patch(
            str(uuid.uuid4()),
            built.settings.read().document.revision,
            {"code.storage_budget_gb": 20},
        )
        second = client.get(STORAGE, headers=BEARER)
    assert first.status_code == 200, first.text
    reply = first.json()
    assert set(reply) == REPLY_KEYS
    assert set(reply["work_home"]) == HOME_KEYS
    assert reply["work_home"]["floor_bytes"] == MIN_FREE_BYTES
    assert reply["work_home"]["budget_bytes"] is None
    assert reply["worktrees"] == []
    assert second.status_code == 200, second.text
    assert second.json()["work_home"]["budget_bytes"] == 20 * GIB


def test_a_grant_is_refused_on_both_gates_and_reads_the_same_reply_as_an_op(
    tmp_path: Path,
) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        grant_id, grant = _grant_headers(built)
        gate_headers = {**grant, "origin": ORIGIN, "content-type": "application/json"}
        preview = client.post(PREVIEW, headers=gate_headers, content=b"{}")
        reclaim = client.post(RECLAIM, headers=gate_headers, json={"token": UNHELD})
        window_get = client.get(STORAGE, headers=grant)
        op = client.get(f"/api/agent/{grant_id}/storage", headers=grant)
        window = client.get(STORAGE, headers=BEARER)
    assert preview.status_code == 401, preview.text
    assert reclaim.status_code == 401, reclaim.text
    assert window_get.status_code == 401, window_get.text
    assert op.status_code == 200, op.text
    assert set(op.json()) == REPLY_KEYS
    assert op.json()["worktrees"] == window.json()["worktrees"] == []


def test_preview_then_reclaim_on_an_empty_work_home_has_nothing_to_do(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        preview = client.post(PREVIEW, headers=WINDOW, content=b"{}")
        reclaim = client.post(RECLAIM, headers=WINDOW, json={"token": UNHELD})
    assert preview.status_code == 200, preview.text
    assert preview.json() == {
        "token": None,
        "expires_at": None,
        "bytes": 0,
        "worktrees": [],
        "skipped": [],
    }
    # No plan is held, so any token is stale: nothing is deleted.
    assert reclaim.status_code == 409, reclaim.text
    assert reclaim.json()["error"]["code"] == "reclaim_expired"


def test_a_launch_gets_its_own_folder_under_the_session_temp_root(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:

        async def one_turn() -> dict[str, str]:
            actor = built.manager.create(SID)
            seen = watch(actor)
            assert await actor.send("hello")
            await seen.until("turn.done")
            return built.spawns.envs[-1]

        env = client.portal.call(one_turn)  # type: ignore[union-attr]
        folder = Path(env[ENV])
        assert folder.parent == (built.data / "session-tmp").absolute()
        assert folder.is_dir()
    assert not folder.exists()  # the chat closed at shutdown, and its folder went with it


def test_an_earlier_runs_leftover_folder_is_purged_at_launch(tmp_path: Path) -> None:
    folders = _folders(tmp_path)
    root = tmp_path / "data" / "session-tmp"
    protection.create_private_directory(tmp_path / "data")
    protection.create_private_directory(root)
    leftover = root / "0123abcd"
    protection.create_private_directory(leftover)
    (leftover / "scratch.txt").write_text("synthetic\n", encoding="utf-8")
    built = _build(folders)
    with running(built):
        pass  # shutdown waits for the purge
    assert not leftover.exists()
    assert root.is_dir()


def test_the_sizes_task_starts_and_stops_before_the_chats_close(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[str] = []

    class SpySizes(StorageSizes):
        async def run(self) -> None:
            events.append("run")
            try:
                await super().run()
            finally:
                events.append("stopped")

    monkeypatch.setattr(server, "StorageSizes", SpySizes)
    built = _build(_folders(tmp_path))
    close_all: Callable[[], Any] = built.manager.close_all

    async def closing() -> None:
        events.append("close_all")
        await close_all()

    monkeypatch.setattr(built.manager, "close_all", closing)
    with running(built) as client:
        assert client.get(STORAGE, headers=BEARER).status_code == 200
        assert events == ["run"]
    assert events == ["run", "stopped", "close_all"]


def test_shutdown_waits_for_a_reclaim_that_is_still_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entered = threading.Event()
    release = threading.Event()
    closing = threading.Event()
    shut = threading.Event()
    replied = threading.Event()

    class Blocking:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        async def reclaim(self, _token: str) -> dict[str, Any]:
            entered.set()
            await asyncio.to_thread(release.wait, HANG_GUARD_S)
            return {"bytes": 0}

    monkeypatch.setattr(server, "Reclaimer", Blocking)
    built = _build(_folders(tmp_path))
    close_all: Callable[[], Any] = built.manager.close_all

    async def closing_all() -> None:
        closing.set()
        await close_all()

    monkeypatch.setattr(built.manager, "close_all", closing_all)

    async def watched(scope: Any, receive: Any, send: Any) -> None:
        async def spy(message: Any) -> None:
            if message["type"] == "lifespan.shutdown.complete":
                shut.set()
                # The test client stops serving once shutdown completes, which would cut off a
                # reply the request thread is still reading: hold the completion until it has it.
                await asyncio.to_thread(replied.wait, HANG_GUARD_S)
            await send(message)

        await built.app(scope, receive, spy if scope["type"] == "lifespan" else send)

    client = TestClient(watched, base_url=BASE)
    client.__enter__()
    replies: list[int] = []

    def ask() -> None:
        try:
            reply = client.post(RECLAIM, headers=WINDOW, json={"token": UNHELD})
            replies.append(reply.status_code)
        finally:
            replied.set()

    request = threading.Thread(target=ask)
    closer = threading.Thread(target=lambda: client.__exit__(None, None, None))
    try:
        request.start()
        assert entered.wait(HANG_GUARD_S), "the reclaim never started"
        closer.start()
        assert closing.wait(HANG_GUARD_S), "shutdown never began"
        # The reclaim thread is still blocked, so shutdown must still be waiting for it.
        assert not shut.wait(1.0), "shutdown finished while a reclaim was still running"
    finally:
        release.set()
        request.join(HANG_GUARD_S)
        closer.join(HANG_GUARD_S)
    assert shut.is_set()
    assert not request.is_alive() and not closer.is_alive()
    assert replies == [200]
