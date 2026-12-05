"""The window's restore route asks for free space before it restores: `require_space` is called
with the worktree's folder, and a refusal answers `low_disk` 507 before any restore."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.workspace_code.test_roots_api import ORIGIN, WT, Spy, _refused, post
from viki_agent.code import roots_api
from viki_agent.code.projects import ProjectError
from viki_agent.code.roots_api import root_routes
from viki_agent.code.worktrees import Worktree

RESTORE_URL = f"/api/v2/worktrees/{WT}/restore"
FIELDS = {"policy_revision": 1, "root_physical_id": "1:2"}


class RestoreSpy(Spy):
    """A `Spy` that also answers `view` (one tree at `folder`, or none) and `restore`."""

    def __init__(self, folder: Path, *, known: bool = True) -> None:
        super().__init__()
        self.folder = folder
        self.known = known

    def view(self, worktree_id: str) -> Any:
        self.calls.append(("view", (worktree_id,)))
        return SimpleNamespace(path=str(self.folder)) if self.known else None

    async def restore(self, *args: Any) -> Worktree:
        await self._enter("restore", args)
        return self._worktree("ws", "b", "ready")


def _app(spy: RestoreSpy, space: Any) -> Starlette:
    stand_in: Any = spy  # stands in for both services, as `test_roots_api._spied` does
    return Starlette(
        routes=root_routes(
            stand_in,
            stand_in,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
            workers=set(),
            require_space=space,
        )
    )


def test_a_restore_below_the_floor_is_507_low_disk_before_any_restore(tmp_path: Path) -> None:
    asked: list[Path] = []

    def short(path: Path) -> None:
        asked.append(path)
        raise ProjectError("low_disk")

    spy = RestoreSpy(tmp_path / "tree")
    with TestClient(_app(spy, short)) as client:
        response = post(client, RESTORE_URL, FIELDS)
    error = _refused(response, 507, "low_disk")
    assert error["message"] == roots_api._MESSAGES["low_disk"]
    assert asked == [tmp_path / "tree"]
    assert [name for name, _ in spy.calls if name == "restore"] == []


def test_a_restore_with_room_asks_the_floor_then_restores(tmp_path: Path) -> None:
    asked: list[Path] = []
    spy = RestoreSpy(tmp_path / "tree")
    with TestClient(_app(spy, asked.append)) as client:
        response = post(client, RESTORE_URL, FIELDS)
    assert response.status_code == 200, response.text
    assert asked == [tmp_path / "tree"]
    assert [name for name, _ in spy.calls if name == "restore"] == ["restore"]


def test_a_restore_of_an_unknown_tree_is_left_to_the_service(tmp_path: Path) -> None:
    asked: list[Path] = []
    spy = RestoreSpy(tmp_path / "tree", known=False)
    with TestClient(_app(spy, asked.append)) as client:
        post(client, RESTORE_URL, FIELDS)
    assert asked == []
    assert [name for name, _ in spy.calls if name == "restore"] == ["restore"]


def test_without_a_floor_the_restore_is_as_before(tmp_path: Path) -> None:
    spy = RestoreSpy(tmp_path / "tree")
    with TestClient(_app(spy, None)) as client:
        assert post(client, RESTORE_URL, FIELDS).status_code == 200
