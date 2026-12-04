"""Shared terminal test helpers: the refusal-code reader, an untrusted code folder's workspace and
the recorder that replaces `winproc.open_terminal`'s detached start. Copied unchanged from the
files that held them, so importers do not depend on a file a later package deletes."""

from __future__ import annotations

import tempfile
import uuid
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import protected_at
from tests.workspace_code.test_roots_server import Built, Folders
from viki_agent import winproc

STAMP = "2026-10-04T00:00:00.000Z"
WORKTREE = "00000000-0000-4000-8000-0000000000e2"


def _code(response: Any, status: int) -> str:
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()["error"]["code"]


def _untrusted(built: Built, short: Path) -> str:
    folder = short / "untrusted"
    folder.mkdir()
    workspace, _ = built.spaces.register_existing(str(uuid.uuid4()), str(folder), kind="code")
    assert workspace.policy == "existing_readonly"
    return workspace.workspace_id


def _record(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    def detached(argv: Any, *, cwd: Any, env: dict[str, str], creationflags: int) -> None:
        calls.append({"argv": list(argv), "cwd": cwd, "env": env, "creationflags": creationflags})

    def no_job(*_: object, **__: object) -> None:
        raise AssertionError("open_terminal constructed a Job")

    monkeypatch.setattr(winproc, "_detached", detached)
    monkeypatch.setattr(winproc, "Job", no_job)
    return calls


def _protected_bound(built: Built, short: Path) -> str:
    vault, copy = short / "VIKI", short / "copy"
    for root in (vault, copy):
        root.mkdir()
        (root / ("CLAUDE" + ".md")).write_text("# governed\n", encoding="utf-8")
    protected_at(built.spaces, vault)
    workspace, _ = built.spaces.register_existing(str(uuid.uuid4()), str(copy), kind="code")
    assert workspace.policy == "protected"
    return workspace.workspace_id


def _vault(built: Built, short: Path) -> str:
    notes = short / "other-notes"
    notes.mkdir()
    return built.spaces.register_existing(str(uuid.uuid4()), str(notes))[0].workspace_id


def _worktree(built: Built, folders: Folders, state: str = "ready") -> Path:
    """A worktree row of the code folder in `state`, with a folder at its path."""
    path = Path(tempfile.mkdtemp(dir=folders.vault.parent, prefix="w"))
    store = built.state.store
    store.insert_worktree(
        {
            "worktree_id": WORKTREE,
            "workspace_id": folders.code_id,
            "path": str(path),
            "branch": "viki/20261004-e28a",
            "base_oid": "a" * 40,
            "state": "creating",
            "created_at": STAMP,
            "updated_at": STAMP,
        },
        limit=32,
    )
    if state != "creating":
        store.update_worktree_state(WORKTREE, "creating", state, STAMP)
    return path
