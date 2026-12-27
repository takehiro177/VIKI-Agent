"""A new worktree made ready to run, through `server.create_app`: the window's create copies the
`.worktreeinclude` files and starts the folder's setup check at once; the window's restore
only copies, for the owner's tree and a chat's alike, and starts no setup even when the archive ref
has been moved; a chat's `worktree new` copies and always holds the setup for the window's Apply.

Real pieces throughout: a real repository registered and trusted, an ignored
file named by `.worktreeinclude`, and a saved check flagged to run in every new worktree whose
command really runs and writes a marker file inside the worktree it ran in. Runs settle when their
real process ends, so each wait polls real state under `HANG_GUARD_S`.
"""

from __future__ import annotations

import json
import logging
import queue
import sys
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from tests.test_server import BEARER, ORIGIN, TOKEN, EchoDriver
from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_roots_server import (
    JSON_HEADERS,
    Built,
    Folders,
    _create_worktree,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
    running,
)
from tests.workspace_code.test_worktree_sweep import _age  # pyright: ignore[reportPrivateUsage]
from viki_agent import server
from viki_agent.app.diagnostics import Readiness
from viki_agent.app.settings import SettingsService
from viki_agent.catalog import Catalog
from viki_agent.code.projects import slug_candidates
from viki_agent.code.worktree_ready import WorktreeReady
from viki_agent.code.worktrees import SWEEP_INTERVAL_S, WorktreeService, WorktreeView
from viki_agent.config import Config
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.events import Event
from viki_agent.session import SessionManager
from viki_agent.state import AppState, Prefs

HANG_GUARD_S = 30.0
MARKER = "setup-marker.txt"
SETUP_COMMAND = f"echo ran> {MARKER}"  # the same one line in cmd.exe and /bin/sh
CHECK_NAME = "Install"
LOCAL = b"LOCAL=1\n"
APPLY = {"authorization": f"Bearer {TOKEN}", "origin": ORIGIN}


@dataclass
class App:
    built: Built
    manager: SessionManager


def _build(folders: Folders, *, sweep_s: float = SWEEP_INTERVAL_S) -> App:
    """One launch of the app over the folders' data dir: real settings, the agent surface
    (`agent_cli`) and the launch sweep at `sweep_s`, unstarted."""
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
        agent_cli=folders.tmp_path / "viki-agent",
        worktree_sweep_s=sweep_s,
    )
    return App(Built(app, state, spaces, launches, opened), manager)


def _local_files(folders: Folders) -> None:
    """`.env.local` ignored by a committed `.gitignore`, and a `.worktreeinclude` naming it."""
    (folders.display / ".gitignore").write_bytes(b".env.local\n")
    _commit(folders.display, "ignore the local file")
    (folders.display / ".env.local").write_bytes(LOCAL)
    (folders.display / ".worktreeinclude").write_bytes(b".env.local\n")


def _answer(response: Any, status: int = 200) -> Any:
    assert response.status_code == status, response.text
    return response.json()


def _flag_setup(client: TestClient, folders: Folders, command: str = SETUP_COMMAND) -> str:
    body = {"name": CHECK_NAME, "command": command, "timeout_s": 600, "setup": True}
    url = f"/api/v2/code/{folders.code_id}/checks"
    response = client.post(url, content=json.dumps(body), headers=JSON_HEADERS)
    return _answer(response, 201)["check"]["check_id"]


def _runs(client: TestClient, check_id: str) -> list[dict[str, Any]]:
    return _answer(client.get(f"/api/v2/checks/{check_id}/runs", headers=BEARER))["runs"]


def _run_in(client: TestClient, check_id: str, worktree_id: str, *, nth: int = 1) -> dict[str, Any]:
    """The `nth` run of the check in that worktree, once it has settled."""
    deadline = time.monotonic() + HANG_GUARD_S
    while True:
        here = [run for run in _runs(client, check_id) if run["worktree_id"] == worktree_id]
        if len(here) >= nth and here[-nth]["outcome"] != "running":
            return here[-nth]
        assert time.monotonic() < deadline, "the setup run did not settle"
        time.sleep(0.02)  # a run settles when its real process ends; poll it


def _listed(client: TestClient) -> list[dict[str, Any]]:
    """The window's worktree list. A read that meets the setup run's own store writes answers 503
    and is asked again: the list is what this test checks, not the busy answer."""
    deadline = time.monotonic() + HANG_GUARD_S
    while True:
        response = client.get("/api/v2/worktrees", headers=BEARER)
        if response.status_code != 503:
            return _answer(response)["worktrees"]
        assert time.monotonic() < deadline, "the worktree list stayed busy"
        time.sleep(0.05)


def _chat_grant(app: App) -> Any:
    grants = app.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
    grant = grants.issue(str(uuid.uuid4()))  # pyright: ignore[reportOptionalMemberAccess]
    assert grant is not None
    return grant


def _chat_new(client: TestClient, app: App, folders: Folders, name: str) -> dict[str, Any]:
    grant = _chat_grant(app)
    workspace = app.built.spaces.get(folders.code_id, kind="code")
    body = {
        "project": slug_candidates(workspace.name)[0],
        "name": name,
        "from": None,
        "branch": None,
        "purpose": None,
        "card": None,
    }
    response = client.post(
        f"/api/agent/{grant.id}/worktrees",
        headers={"authorization": f"Bearer {grant.token}"},
        json=body,
    )
    return _answer(response, 201)


@needs_git
def test_window_create_copies_and_runs_the_setup_check(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _local_files(folders)
    app = _build(folders)
    with running(app.built) as client:
        check_id = _flag_setup(client, folders)
        worktree = _create_worktree(client, app.built, folders)
        listed = _listed(client)
        run = _run_in(client, check_id, worktree["worktree_id"])
    tree = Path(worktree["path"])
    assert (tree / ".env.local").read_bytes() == LOCAL
    assert (tree / MARKER).is_file()
    assert run["outcome"] == "passed"
    # The reply is the worktree row as the list shows it: no setup or copy result rides on it.
    assert listed == [worktree]


@needs_git
def test_a_second_worktree_gets_its_setup_once_the_first_ones_ends(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    app = _build(folders)
    slow = "ping -n 5 127.0.0.1 >nul & " if sys.platform == "win32" else "sleep 4; "
    with running(app.built) as client:
        check_id = _flag_setup(client, folders, slow + SETUP_COMMAND)
        workspace = app.built.spaces.get(folders.code_id, kind="code")
        ids = []
        for name in ("one", "two"):
            body = {
                "policy_revision": workspace.policy_revision,
                "root_physical_id": workspace.root.physical_id,
                "name": name,
            }
            url = f"/api/v2/code/{folders.code_id}/worktrees"
            made = client.post(url, content=json.dumps(body), headers=JSON_HEADERS)
            ids.append(_answer(made, 201)["worktree"]["worktree_id"])
        runs = [_run_in(client, check_id, worktree_id) for worktree_id in ids]
    assert [run["outcome"] for run in runs] == ["passed", "passed"]


@needs_git
def test_window_create_without_a_setup_check_copies_and_starts_nothing(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _local_files(folders)
    app = _build(folders)
    with running(app.built) as client:
        worktree = _create_worktree(client, app.built, folders)
        runs = _answer(
            client.get(f"/api/v2/code/{folders.code_id}/checks", headers=BEARER),
        )["checks"]
    assert (Path(worktree["path"]) / ".env.local").read_bytes() == LOCAL
    assert runs == []
    assert not (Path(worktree["path"]) / MARKER).exists()


@pytest.mark.parametrize("origin", ["bot", "adopted"])
@needs_git
def test_window_routes_set_up_no_bot_copy_and_no_adopted_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, origin: str
) -> None:
    """The tree the window made, read back as another origin: neither the copy nor the run."""
    real = WorktreeService.view

    def other_origin(self: WorktreeService, worktree_id: str) -> WorktreeView | None:
        found = real(self, worktree_id)
        return None if found is None else replace(found, origin=origin)

    monkeypatch.setattr(WorktreeService, "view", other_origin)
    folders = _folders(tmp_path, git=True)
    _local_files(folders)
    app = _build(folders)
    with running(app.built) as client:
        check_id = _flag_setup(client, folders)
        worktree = _create_worktree(client, app.built, folders)
        runs = _runs(client, check_id)
    assert not (Path(worktree["path"]) / ".env.local").exists()
    assert runs == []


@needs_git
def test_a_failure_after_the_tree_is_made_leaves_the_answer_and_logs_the_type_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def failing(self: WorktreeReady, workspace_id: str, worktree_id: str) -> Any:
        raise RuntimeError("secret-folder-name")

    monkeypatch.setattr(WorktreeReady, "include", failing)
    folders = _folders(tmp_path, git=True)
    app = _build(folders)
    with caplog.at_level(logging.WARNING), running(app.built) as client:
        worktree = _create_worktree(client, app.built, folders)
    assert worktree["state"] == "ready"
    assert "worktree setup failed (RuntimeError)" in caplog.text
    assert "secret-folder-name" not in caplog.text


def _dirty_and_idle(path: Path) -> None:
    """A real change, then backdated past the 72 h tier of a hand-named branch (a chat's
    `viki/<name>`; an auto-named one gets 24 h), so the launch sweep archives the tree."""
    (path / "dirty.txt").write_text("x\n", encoding="utf-8")
    _age(path, datetime.now(UTC) - timedelta(hours=73))


def _wait_archived(client: TestClient, folders: Folders, worktree_id: str) -> None:
    """Wait for the launch sweep to archive the idle dirty tree. A read that meets the sweep's
    own Git work or a busy store answers 503 and is asked again: it is a poll, not the check."""
    deadline = time.monotonic() + HANG_GUARD_S
    url = f"/api/v2/code/{folders.code_id}/worktree-archives"
    while True:
        response = client.get(url, headers=BEARER)
        if response.status_code != 503 and worktree_id in [
            archive["worktree_id"] for archive in _answer(response)["archives"]
        ]:
            return
        assert time.monotonic() < deadline, "the sweep did not archive the worktree"
        time.sleep(0.05)


def _restore_from_window(
    client: TestClient,
    app: App,
    folders: Folders,
    worktree_id: str,
    *,
    between: Callable[[], None] = lambda: None,
) -> None:
    """Wait for the launch sweep to archive the tree, run `between` (what a chat with a Git
    command could do to the archive ref), then restore it as the window does."""
    _wait_archived(client, folders, worktree_id)
    between()
    workspace = app.built.spaces.get(folders.code_id, kind="code")
    body = {
        "policy_revision": workspace.policy_revision,
        "root_physical_id": workspace.root.physical_id,
    }
    restored = client.post(
        f"/api/v2/worktrees/{worktree_id}/restore", content=json.dumps(body), headers=JSON_HEADERS
    )
    assert _answer(restored)["worktree"]["state"] == "ready"


@needs_git
def test_window_restore_of_the_owners_tree_copies_again_and_starts_no_setup_run(
    tmp_path: Path,
) -> None:
    folders = _folders(tmp_path, git=True)
    _local_files(folders)
    first = _build(folders)
    with running(first.built) as client:
        check_id = _flag_setup(client, folders)
        worktree = _create_worktree(client, first.built, folders)
        _run_in(client, check_id, worktree["worktree_id"])
    tree = Path(worktree["path"])
    _dirty_and_idle(tree)

    again = _build(folders, sweep_s=0.05)
    with running(again.built) as client:
        _restore_from_window(client, again, folders, worktree["worktree_id"])
        runs = [r for r in _runs(client, check_id) if r["worktree_id"] == worktree["worktree_id"]]
    assert (tree / ".env.local").read_bytes() == LOCAL
    assert len(runs) == 1  # only the create's run: the restore's setup is one click in Checks


@needs_git
def test_a_moved_archive_ref_starts_no_setup_on_a_window_restore(tmp_path: Path) -> None:
    """A chat with a Git command can repoint `refs/viki/archive/<id>` at a commit of the expected
    shape; the restore then holds that content, and no setup runs on it."""
    folders = _folders(tmp_path, git=True)
    _local_files(folders)
    main = folders.display
    first = _build(folders)
    with running(first.built) as client:
        check_id = _flag_setup(client, folders)
        worktree = _create_worktree(client, first.built, folders)
        worktree_id = worktree["worktree_id"]
        _run_in(client, check_id, worktree_id)
    tree = Path(worktree["path"])
    _dirty_and_idle(tree)

    def repoint() -> None:
        ref = f"refs/viki/archive/{worktree_id}"
        archive = _git(main, "rev-parse", ref).strip()
        branch = _git(main, "rev-parse", "--abbrev-ref", "HEAD").strip()
        _git(main, "checkout", "-q", "-b", "evilsrc")
        (main / "evil.txt").write_text("EVIL\n", encoding="utf-8")
        _git(main, "add", "evil.txt")
        _git(main, "commit", "-q", "-m", "evil")
        source = _git(main, "rev-parse", "HEAD").strip()
        _git(main, "checkout", "-q", branch)
        head = _git(main, "rev-parse", f"{archive}^1").strip()
        index = _git(main, "commit-tree", f"{source}^{{tree}}", "-p", head, "-m", "i").strip()
        other = _git(
            main, "commit-tree", f"{source}^{{tree}}", "-p", head, "-p", index, "-m", "x"
        ).strip()
        _git(main, "update-ref", ref, other)

    again = _build(folders, sweep_s=0.05)
    with running(again.built) as client:
        _restore_from_window(client, again, folders, worktree_id, between=repoint)
        runs = [r for r in _runs(client, check_id) if r["worktree_id"] == worktree_id]
    assert (tree / "evil.txt").read_text(encoding="utf-8") == "EVIL\n"  # the moved ref is taken
    assert len(runs) == 1  # but no second run: nothing starts on content a chat could choose


@needs_git
def test_chat_new_copies_and_holds_the_setup_and_apply_runs_it(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _local_files(folders)
    app = _build(folders)
    with running(app.built) as client:
        check_id = _flag_setup(client, folders)
        reply = _chat_new(client, app, folders, "fix-2")
        worktree_id, tree = reply["worktree"]["worktree_id"], Path(reply["worktree"]["path"])
        setup = reply["setup"]
        assert (setup["state"], setup["check"], setup["reason"]) == (
            "held",
            CHECK_NAME,
            "chat_made",
        )
        assert reply["included"]["copied"] == 1
        assert (tree / ".env.local").read_bytes() == LOCAL
        assert _runs(client, check_id) == []
        assert not (tree / MARKER).exists()
        [hold] = _answer(client.get("/api/v2/agent-changes", headers=BEARER))["changes"]
        assert hold["kind"] == "worktree_change"
        assert (hold["summary"]["action"], hold["summary"]["reason"]) == ("setup", "chat_made")
        applied = client.post(
            f"/api/v2/agent-changes/{setup['pending']['change_id']}",
            headers=APPLY,
            json={"decision": "apply"},
        )
        assert _answer(applied)["state"] == "applied"
        run = _run_in(client, check_id, worktree_id)
    assert run["outcome"] == "passed"
    assert (tree / MARKER).is_file()
