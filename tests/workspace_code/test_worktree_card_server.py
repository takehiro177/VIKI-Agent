"""A worktree linked to a Kanban card, through `server.create_app`: a chat's `worktree new --card`
in the active vault makes a tree whose row carries the card both on the agent surface and on the
window's worktree list, one `worktree_cards` row exists, and the card file is not touched. A refused
card makes no folder and no row.

Real pieces: a real repository registered and trusted, the vault registered as the active
workspace with a card note in its `kanban/` folder, and the app's own store.
"""

from __future__ import annotations

import time
import uuid
from pathlib import Path
from typing import Any

from starlette.testclient import TestClient

from tests.test_server import BEARER
from tests.workspace_code.test_roots_server import (
    Folders,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
    running,
)
from tests.workspace_code.test_worktree_ready_server import App, _build
from viki_agent.code.projects import slug_candidates
from viki_agent.state import AppState, Prefs

HANG_GUARD_S = 15.0
REF = "kanban/Fix login loop.md"
CARD = b"---\nstatus: todo\ntags: [owner/research]\n---\n\n# Fix login loop\n"


def _card_file(folders: Folders) -> Path:
    path = folders.vault / REF
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(CARD)
    return path


def _vault_active(folders: Folders) -> str:
    """Select the registered vault as the next launch's active workspace; its id."""
    spaces = folders.spaces(AppState(folders.tmp_path / "data" / "state.json", Prefs()))
    [vault] = spaces.list()
    spaces.select(str(uuid.uuid4()), vault.workspace_id)
    return vault.workspace_id


def _get(client: TestClient, url: str, headers: dict[str, str]) -> Any:
    """A read, asked again while the app answers 503 (starting, or busy with its own writes)."""
    deadline = time.monotonic() + HANG_GUARD_S
    while True:
        response = client.get(url, headers=headers)
        if response.status_code != 503:
            assert response.status_code == 200, response.text
            return response.json()
        assert time.monotonic() < deadline, f"{url} stayed busy"
        time.sleep(0.05)  # the app answers 503 while it starts


def _chat_new(client: TestClient, app: App, folders: Folders, card: str | None) -> Any:
    grants = app.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
    grant = grants.issue(str(uuid.uuid4()))  # pyright: ignore[reportOptionalMemberAccess]
    assert grant is not None
    workspace = app.built.spaces.get(folders.code_id, kind="code")
    body = {
        "project": slug_candidates(workspace.name)[0],
        "name": "card-work",
        "from": None,
        "branch": None,
        "purpose": None,
        "card": card,
    }
    headers = {"authorization": f"Bearer {grant.token}"}
    response = client.post(f"/api/agent/{grant.id}/worktrees", headers=headers, json=body)
    return response, grant.id, headers


def _snapshot(folders: Folders) -> set[Path]:
    """Every path beside the vault (the code folder's `.git` aside), for a no-folder check."""
    return {
        path
        for path in folders.vault.parent.rglob("*")
        if ".git" not in path.relative_to(folders.vault.parent).parts
    }


@needs_git
def test_a_chat_s_card_reaches_the_agent_row_and_the_window_list(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    card = _card_file(folders)
    before = (card.read_bytes(), card.stat().st_mtime_ns)
    vault_id = _vault_active(folders)
    app = _build(folders)
    with running(app.built) as client:
        response, grant_id, headers = _chat_new(client, app, folders, REF)
        assert response.status_code == 201, response.text
        worktree_id = response.json()["worktree"]["worktree_id"]
        agent_rows = _get(client, f"/api/agent/{grant_id}/worktrees", headers)["worktrees"]
        window_rows = _get(client, "/api/v2/worktrees", BEARER)["worktrees"]
        store = app.manager.app_state.store
        links = store.worktree_cards([worktree_id])
        with store._connection() as connection:  # pyright: ignore[reportPrivateUsage]
            [count] = connection.execute("SELECT count(*) FROM worktree_cards").fetchone()
    assert count == 1
    expected = {"vault_id": vault_id, "ref": REF}
    assert [row["card"] for row in agent_rows] == [expected]
    assert [(row["worktree_id"], row["card"]) for row in window_rows] == [(worktree_id, expected)]
    assert [link["card_ref"] for link in links.values()] == [REF]
    assert (card.read_bytes(), card.stat().st_mtime_ns) == before


@needs_git
def test_a_window_row_of_a_tree_without_a_card_says_none(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    app = _build(folders)
    with running(app.built) as client:
        response, _grant_id, _headers = _chat_new(client, app, folders, None)
        assert response.status_code == 201, response.text
        rows = _get(client, "/api/v2/worktrees", BEARER)["worktrees"]
    assert [row["card"] for row in rows] == [None]


@needs_git
def test_a_refused_card_makes_no_folder_and_no_row(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _card_file(folders)
    _vault_active(folders)
    app = _build(folders)
    with running(app.built) as client:
        _get(client, "/api/v2/worktrees", BEARER)
        before = _snapshot(folders)
        response, _grant_id, _headers = _chat_new(client, app, folders, "kanban/Missing.md")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "card_not_found"
        assert _get(client, "/api/v2/worktrees", BEARER)["worktrees"] == []
    assert _snapshot(folders) == before
