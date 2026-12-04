"""The window's named worktree in the work home, through `server.create_app`: New worktree makes
`<home>/<slug>/<name>` as a `ui` row whose list entry carries `name`, `purpose`, `pinned` and
`card`, `done` removes it, and a create with too little free disk refuses with `low_disk` before
any folder or row. Real pieces: a registered and trusted repository and the app's own store."""

from __future__ import annotations

import shutil
import time
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from tests.test_server import BEARER
from tests.workspace_code.test_roots_server import (
    JSON_HEADERS,
    Folders,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
    running,
)
from tests.workspace_code.test_worktree_ready_server import _build
from viki_agent.code.projects import slug_candidates

HANG_GUARD_S = 15.0
WORKTREES = "/api/v2/worktrees"


def _send(client: TestClient, method: str, url: str, **kwargs: Any) -> Any:
    """A request, asked again while the app answers 503 (starting, or busy with its own writes)."""
    deadline = time.monotonic() + HANG_GUARD_S
    while True:
        response = client.request(method, url, **kwargs)
        if response.status_code != 503:
            return response
        assert time.monotonic() < deadline, f"{url} stayed busy"
        time.sleep(0.05)  # the app answers 503 while it starts


def _policy(app_built: Any, folders: Folders) -> dict[str, Any]:
    workspace = app_built.spaces.get(folders.code_id, kind="code")
    return {
        "policy_revision": workspace.policy_revision,
        "root_physical_id": workspace.root.physical_id,
    }


@needs_git
def test_a_window_create_makes_the_named_tree_and_done_removes_it(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    app = _build(folders)
    url = f"/api/v2/code/{folders.code_id}/worktrees"
    body = {
        **_policy(app.built, folders),
        "name": "fix-login",
        "purpose": "Fix the login",
    }
    with running(app.built) as client:
        created = _send(client, "POST", url, headers=JSON_HEADERS, json=body)
        assert created.status_code == 201, created.text
        made = created.json()["worktree"]
        listed = _send(client, "GET", WORKTREES, headers=BEARER).json()["worktrees"]
        tree = Path(made["path"])
        assert tree.is_dir()
        done = _send(
            client,
            "POST",
            f"{WORKTREES}/{made['worktree_id']}/done",
            headers=JSON_HEADERS,
            json={},
        )
        assert done.status_code == 200, done.text
        after = _send(client, "GET", WORKTREES, headers=BEARER).json()["worktrees"]

    slug = slug_candidates(app.built.spaces.get(folders.code_id, kind="code").name)[0]
    assert tree.name == "fix-login" and tree.parent.name == slug
    assert tree.parent.parent == tmp_path / "home" / "viki-work"
    assert (made["name"], made["purpose"], made["pinned"], made["card"]) == (
        "fix-login",
        "Fix the login",
        False,
        None,
    )
    assert [row["worktree_id"] for row in listed] == [made["worktree_id"]]
    assert made["origin"] == "ui"
    assert not tree.exists()
    assert [row["worktree_id"] for row in after if row["state"] != "removed"] == []


@needs_git
def test_a_low_disk_window_create_refuses_before_any_folder_or_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folders = _folders(tmp_path, git=True)
    app = _build(folders)
    url = f"/api/v2/code/{folders.code_id}/worktrees"
    body = {**_policy(app.built, folders), "name": "fix-login"}
    real = shutil.disk_usage

    def tight(path: Any) -> Any:
        free = real(path)
        return type(free)(free.total, free.total, 0)

    with running(app.built) as client:
        _send(client, "GET", WORKTREES, headers=BEARER)
        before = {p for p in folders.vault.parent.rglob("*") if ".git" not in p.parts}
        monkeypatch.setattr(shutil, "disk_usage", tight)
        refused = _send(client, "POST", url, headers=JSON_HEADERS, json=body)
        monkeypatch.setattr(shutil, "disk_usage", real)
        rows = _send(client, "GET", WORKTREES, headers=BEARER).json()["worktrees"]

    assert refused.status_code == 507, refused.text
    assert refused.json()["error"]["code"] == "low_disk"
    assert rows == []
    after = {p for p in folders.vault.parent.rglob("*") if ".git" not in p.parts}
    assert not [p for p in after - before if p.name == "fix-login"]
