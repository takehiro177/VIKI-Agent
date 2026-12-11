"""`server.create_app`'s launch sweep: an idle dirty worktree made before this launch is
archived once the new `run_sweeps` task's first round runs; off, nothing moves."""

from __future__ import annotations

import os
import queue
import shutil
import sys
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from tests.test_server import BEARER, TOKEN, EchoDriver
from tests.workspace_code.test_roots_server import (
    Built,
    Folders,
    _create_worktree,
    _folders,
    running,
)
from tests.workspace_code.test_worktree_sweep import _age
from viki_agent import server
from viki_agent.app.diagnostics import Readiness
from viki_agent.app.settings import SettingsService
from viki_agent.catalog import Catalog
from viki_agent.code.merge_proof import NoPrIndex, PrIndex
from viki_agent.code.outside_worktrees import OutsideService
from viki_agent.code.pulls import PrRun, PullIndex
from viki_agent.code.worktrees import SWEEP_INTERVAL_S, WorktreeService
from viki_agent.config import Config
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.events import Event
from viki_agent.session import SessionManager
from viki_agent.state import AppState, Prefs

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not available")
HANG_GUARD_S = 30.0  # guards a real sweep (git archive and remove); never a bound on real work
# How long a regressed sweep gets to archive and remove before a test says nothing happened: a
# window on something that must not happen, so it is not the hang guard and does not grow with it.
STAYS_READY_WINDOW_S = 10.0


@pytest.fixture(autouse=True)
def _empty_git_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No developer `GIT_*` variable and an empty home, so the user's Git config is not read."""
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    home = tmp_path / "git-home"
    home.mkdir()
    for name in ("HOME", "USERPROFILE", "XDG_CONFIG_HOME"):
        monkeypatch.setenv(name, str(home))


def _build(folders: Folders, *, worktree_sweep_s: float, cleanup_enabled: bool = True) -> Built:
    """Like `test_roots_server._build`, with a real `SettingsService` wired to the launch
    sweep and a short sweep interval, so the test need not wait for `SWEEP_INTERVAL_S`."""
    state = AppState(folders.tmp_path / "data" / "state.json", Prefs(mode="auto", effort="low"))
    (folders.tmp_path / "home").mkdir(exist_ok=True)  # the registrations' home holds the work home
    spaces = folders.spaces(state)
    cwd = spaces.resolve_active().cwd if spaces.selected_id() else folders.vault
    launches: list[Launch] = []

    def make(launch: Launch, _prefs: Prefs, emit: Callable[[Event], None]) -> EchoDriver:
        launches.append(launch)
        return EchoDriver(launch, emit)

    config = Config(
        vault=cwd,
        claude_home=folders.home,
        cli=Path("fake"),
        edge=None,
        data_dir=folders.tmp_path / "data",
    )
    manager = SessionManager(
        config=DriverConfig(cli=("fake",), vault=cwd, env={}),
        state=state,
        claude_home=folders.home,
        make_driver=make,
    )
    settings = SettingsService(
        state.store, provider_defaults=lambda: Prefs(), on_chat_defaults=lambda _prefs: None
    )
    if not cleanup_enabled:
        settings.patch(
            str(uuid.uuid4()),
            settings.read().document.revision,
            {"workbench.worktree_cleanup": False},
        )
    opened: queue.Queue[str] = queue.Queue()
    app = server.create_app(
        config=config,
        token=TOKEN,
        manager=manager,
        catalog=Catalog(folders.home, cwd),
        static_dir=None,
        workspaces=spaces,
        readiness=Readiness(
            config=config, launch_id=str(uuid.uuid4()), git_available=lambda: folders.git
        ),
        opener=opened.put,
        settings=settings,
        worktree_sweep_s=worktree_sweep_s,
    )
    return Built(app, state, spaces, launches, opened)


def _dirty_and_idle(path: Path) -> None:
    """A real change, then backdated past the 72h tier `_create_worktree`'s hand-named
    branch gets, so the next launch's sweep reads this worktree as eligible at once."""
    (path / "dirty.txt").write_text("x\n", encoding="utf-8")
    _age(path, datetime.now(UTC) - timedelta(hours=73))


def _worktree_state(client: TestClient, worktree_id: str) -> str:
    rows = client.get("/api/v2/worktrees", headers=BEARER).json()["worktrees"]
    return next(row["state"] for row in rows if row["worktree_id"] == worktree_id)


@needs_git
def test_an_idle_dirty_worktree_made_before_launch_is_archived_by_the_launch_sweep(
    tmp_path: Path,
) -> None:
    folders = _folders(tmp_path, git=True)
    first = _build(folders, worktree_sweep_s=SWEEP_INTERVAL_S)
    with running(first) as client:
        worktree = _create_worktree(client, first, folders)
    _dirty_and_idle(Path(worktree["path"]))

    again = _build(folders, worktree_sweep_s=0.05)
    with running(again) as client:
        # The public list leaves out `removed` rows: a removed worktree drops off it, and the
        # archives endpoint below, which lists only `removed` rows' archives, proves the rest.
        listed = True
        deadline = time.monotonic() + HANG_GUARD_S
        while listed and time.monotonic() < deadline:
            time.sleep(0.05)
            rows = client.get("/api/v2/worktrees", headers=BEARER).json()["worktrees"]
            listed = any(row["worktree_id"] == worktree["worktree_id"] for row in rows)
        assert not listed
        archives = client.get(
            f"/api/v2/code/{folders.code_id}/worktree-archives", headers=BEARER
        ).json()
    assert archives["enabled"] is True
    assert [a["worktree_id"] for a in archives["archives"]] == [worktree["worktree_id"]]
    assert not Path(worktree["path"]).exists()


@needs_git
def test_the_same_idle_dirty_worktree_stays_with_the_setting_off(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    first = _build(folders, worktree_sweep_s=SWEEP_INTERVAL_S)
    with running(first) as client:
        worktree = _create_worktree(client, first, folders)
    _dirty_and_idle(Path(worktree["path"]))

    again = _build(folders, worktree_sweep_s=0.02, cleanup_enabled=False)
    with running(again) as client:
        time.sleep(0.3)  # several idle no-op rounds at this interval
        state = _worktree_state(client, worktree["worktree_id"])
    assert state == "ready"
    assert Path(worktree["path"]).exists()


@needs_git
def test_the_same_idle_dirty_worktree_stays_with_a_read_only_settings_document(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-9: a read-only settings document (or a failing store) answers `flag(...)` with None,
    never True, so the launch sweep must stay off rather than default on."""
    folders = _folders(tmp_path, git=True)
    first = _build(folders, worktree_sweep_s=SWEEP_INTERVAL_S)
    with running(first) as client:
        worktree = _create_worktree(client, first, folders)
    _dirty_and_idle(Path(worktree["path"]))

    monkeypatch.setattr(SettingsService, "flag", lambda self, key: None)
    again = _build(folders, worktree_sweep_s=0.02)
    with running(again) as client:
        # Polls for the whole window: with the fix, nothing ever happens, so this always runs it
        # out; a real archive-and-remove (the mutant, or a regression) ends it early.
        deadline = time.monotonic() + STAYS_READY_WINDOW_S
        state = "ready"
        while state in ("ready", "removing") and time.monotonic() < deadline:
            time.sleep(0.05)
            state = _worktree_state(client, worktree["worktree_id"])
    assert state == "ready"
    assert Path(worktree["path"]).exists()


@needs_git
def test_the_app_wires_one_pull_index_into_the_sweep_and_the_outside_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-15: the real `create_app` gives both services the one `PullIndex.run` (not
    `NoPrIndex`); the launch sweep's round and an outside list each take one fresh `PrRun`, and
    launch recovery, which the launch awaits, takes none (it never waits on `gh`)."""
    runs: list[PrRun] = []
    callers: list[str] = []
    owners: list[PullIndex] = []
    real_run = PullIndex.run

    def counting_run(self: PullIndex) -> PrRun:
        run = real_run(self)
        runs.append(run)
        callers.append(sys._getframe(2).f_code.co_name)  # past `_proof_run`, for launch
        owners.append(self)
        return run

    monkeypatch.setattr(PullIndex, "run", counting_run)
    wired: dict[str, Callable[[], PrIndex]] = {}

    class SpyWorktreeService(WorktreeService):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            wired["worktree"] = kwargs.get("pr_index", NoPrIndex)
            super().__init__(*args, **kwargs)

    class SpyOutsideService(OutsideService):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            wired["outside"] = kwargs.get("pr_index", NoPrIndex)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(server, "WorktreeService", SpyWorktreeService)
    monkeypatch.setattr(server, "OutsideService", SpyOutsideService)

    folders = _folders(tmp_path, git=True)
    built = _build(folders, worktree_sweep_s=SWEEP_INTERVAL_S)
    with running(built) as client:
        deadline = time.monotonic() + HANG_GUARD_S
        while len(runs) < 1 and time.monotonic() < deadline:
            time.sleep(0.05)  # the sweep's first round
        at_launch = list(callers)
        listed = client.get(f"/api/v2/code/{folders.code_id}/outside-worktrees", headers=BEARER)
    assert listed.status_code == 200, listed.text
    assert wired["worktree"] == wired["outside"]
    assert wired["worktree"] is not NoPrIndex
    assert isinstance(getattr(wired["worktree"], "__self__", None), PullIndex)
    assert at_launch == ["sweep"]
    assert len(callers) == 2  # then the list's own
    assert len({id(run) for run in runs}) == 2
    assert len({id(owner) for owner in owners}) == 1
