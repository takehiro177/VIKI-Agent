"""Store calls for project slugs and the step-46 worktree detail: `ensure_project`,
`list_projects`, `worktree_details`, `worktree_name_used` and `set_worktree_detail`."""

from __future__ import annotations

import contextlib
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import _STAMP, OTHER, SID, _workspace
from tests.persistence.test_storage_schema46 import _id, _worktree
from viki_agent import storage
from viki_agent.state import AppState, Prefs

HANG_GUARD_S = 30.0  # a guard on events that fire in milliseconds, not a work budget
THIRD = _id(3000)


def _store(tmp_path: Path, *code: str) -> storage.SessionStore:
    """A store with a code registration for each id in `code`."""
    store = AppState(tmp_path / "state.json", Prefs()).store
    for workspace_id in code:
        store.update_workspace(
            workspace_id, lambda current, rows, w=workspace_id: _workspace(w, kind="code")
        )
    return store


def _projects(store: storage.SessionStore) -> list[tuple[str, str, str]]:
    with store._connection() as connection:
        return connection.execute(
            "SELECT workspace_id,slug,created_at FROM projects ORDER BY workspace_id"
        ).fetchall()


def _code(call: Any) -> str:
    with pytest.raises(storage.StateError) as failure:
        call()
    return failure.value.code


def test_ensure_project_takes_the_first_free_candidate_and_keeps_it(tmp_path: Path) -> None:
    store = _store(tmp_path, SID, OTHER, THIRD)
    assert store.ensure_project(SID, ["viki", "viki-2"], _STAMP) == "viki"
    # A folder's slug is stable: later candidates never rename it.
    assert store.ensure_project(SID, ["renamed"], _STAMP) == "viki"
    assert store.ensure_project(SID, [], _STAMP) == "viki"
    assert store.ensure_project(OTHER, ["viki", "viki-2"], _STAMP) == "viki-2"
    assert store.ensure_project(THIRD, ["app"], "2026-12-01T00:00:00.000Z") == "app"
    assert store.list_projects() == [
        {"workspace_id": THIRD, "slug": "app", "created_at": "2026-12-01T00:00:00.000Z"},
        {"workspace_id": SID, "slug": "viki", "created_at": _STAMP},
        {"workspace_id": OTHER, "slug": "viki-2", "created_at": _STAMP},
    ]


def test_ensure_project_needs_a_code_registration(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.update_workspace(SID, lambda current, rows: _workspace(SID))
    assert _code(lambda: store.ensure_project(SID, ["viki"], _STAMP)) == "not_found"
    assert _code(lambda: store.ensure_project(OTHER, ["viki"], _STAMP)) == "not_found"
    assert store.list_projects() == []


def test_ensure_project_is_conflict_when_every_candidate_is_held(tmp_path: Path) -> None:
    store = _store(tmp_path, SID, OTHER)
    store.ensure_project(SID, ["viki"], _STAMP)
    assert _code(lambda: store.ensure_project(OTHER, ["viki", "viki"], _STAMP)) == "conflict"
    assert _code(lambda: store.ensure_project(OTHER, [], _STAMP)) == "conflict"
    assert _projects(store) == [(SID, "viki", _STAMP)]


@pytest.mark.parametrize(
    "candidate",
    [
        pytest.param("", id="empty"),
        pytest.param("x" * 33, id="long"),
        pytest.param("Viki", id="upper"),
        pytest.param("viki_agent", id="underscore"),
        pytest.param("viki.agent", id="dot"),
        pytest.param("viki agent", id="space"),
        pytest.param("vïki", id="non_ascii"),
        pytest.param(7, id="not_text"),
    ],
)
def test_ensure_project_refuses_a_malformed_candidate(tmp_path: Path, candidate: Any) -> None:
    """Any malformed candidate refuses the call, even behind a good one or for a folder that
    already has its slug, and writes nothing."""
    store = _store(tmp_path, SID, OTHER)
    store.ensure_project(OTHER, ["kept"], _STAMP)
    for workspace_id in (SID, OTHER):
        assert (
            _code(lambda w=workspace_id: store.ensure_project(w, ["viki", candidate], _STAMP))
            == "invalid_input"
        )
    assert _projects(store) == [(OTHER, "kept", _STAMP)]
    assert store.ensure_project(SID, ["x" * 32, "a-2"], _STAMP) == "x" * 32


def test_ensure_project_refuses_a_bad_stamp(tmp_path: Path) -> None:
    store = _store(tmp_path, SID)
    assert _code(lambda: store.ensure_project(SID, ["viki"], _STAMP[:-1])) == "invalid_input"
    assert _projects(store) == []


def test_removing_a_registration_frees_its_slug(tmp_path: Path) -> None:
    store = _store(tmp_path, SID, OTHER)
    store.ensure_project(SID, ["viki"], _STAMP)
    store.update_workspace(SID, lambda current, rows: None)
    assert store.list_projects() == []
    assert store.ensure_project(OTHER, ["viki"], _STAMP) == "viki"


def _race(store: storage.SessionStore, action: Any) -> list[Any]:
    # Separate store instances and connections; both callers reach the write together.
    barrier = threading.Barrier(2)
    stores = [storage.SessionStore(store.path, lambda: {}) for _ in range(2)]

    def run(index: int) -> Any:
        barrier.wait(timeout=HANG_GUARD_S)
        try:
            return action(stores[index], index)
        except storage.StateError as exc:
            return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        return list(pool.map(run, range(2)))


def test_two_folders_racing_for_one_slug_each_get_their_own(tmp_path: Path) -> None:
    """The free-slug test and the insert share one write transaction."""
    store = _store(tmp_path, SID, OTHER)
    folders = (SID, OTHER)
    results = _race(
        store,
        lambda candidate, index: candidate.ensure_project(folders[index], ["p", "p-2"], _STAMP),
    )
    assert sorted(results) == ["p", "p-2"]
    assert sorted(row["slug"] for row in store.list_projects()) == ["p", "p-2"]


def test_one_folder_racing_itself_gets_one_slug(tmp_path: Path) -> None:
    store = _store(tmp_path, SID)
    results = _race(
        store, lambda candidate, index: candidate.ensure_project(SID, [f"p-{index + 1}"], _STAMP)
    )
    assert results[0] == results[1]
    assert _projects(store) == [(SID, results[0], _STAMP)]


def _named(name: str, *, purpose: str = "", pinned: bool = False) -> storage.WorktreeDetailRow:
    """A chat's tree, the only kind with a name, owner, purpose and pin of its own."""
    return {
        "name": name,
        "origin": "cli",
        "owner_session": OTHER,
        "purpose": purpose,
        "pinned": pinned,
    }


def test_worktree_details_reads_each_known_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only ids with a row answer, in any state; repeats and unknown ids are ignored; pinned is a
    bool; one statement per ROOT_LOOKUP_CHUNK distinct ids."""
    monkeypatch.setattr(storage, "ROOT_LOOKUP_CHUNK", 2)
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=8)
    store.insert_worktree(
        _worktree(2, "creating"), limit=8, detail=_named("fix-login", purpose="Fix it", pinned=True)
    )
    store.insert_worktree(_worktree(3, "creating"), limit=8, detail=_named("docs"))
    store.update_worktree_state(_id(3), "creating", "removed", _STAMP)
    statements: list[int] = []
    opened = store._connection

    @contextlib.contextmanager
    def counted(**kwargs: Any) -> Iterator[Any]:
        statements.append(1)
        with opened(**kwargs) as connection:
            yield connection

    monkeypatch.setattr(store, "_connection", counted)
    found = store.worktree_details([_id(3), _id(1), _id(9), _id(1), _id(2), _id(8)])
    assert found == {
        _id(1): {
            "name": _id(1),
            "origin": "ui",
            "owner_session": None,
            "purpose": "",
            "pinned": False,
        },
        _id(2): {
            "name": "fix-login",
            "origin": "cli",
            "owner_session": OTHER,
            "purpose": "Fix it",
            "pinned": True,
        },
        _id(3): {
            "name": "docs",
            "origin": "cli",
            "owner_session": OTHER,
            "purpose": "",
            "pinned": False,
        },
    }
    assert all(type(detail["pinned"]) is bool for detail in found.values())
    assert len(statements) == 3  # five distinct ids, two a statement
    statements.clear()
    assert store.worktree_details([]) == {}
    assert statements == []


def test_worktree_name_used_sees_every_state_in_its_folder_only(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=8)
    store.insert_worktree(_worktree(2, "creating"), limit=8, detail=_named("fix"))
    store.update_worktree_state(_id(2), "creating", "removed", _STAMP)
    assert store.worktree_name_used(SID, "fix", "")
    assert store.worktree_name_used(SID, _id(1), "")  # a window tree is named by its id
    assert not store.worktree_name_used(SID, "other", "")
    assert not store.worktree_name_used(OTHER, "fix", "")
    # A project added again has a new id, and its folder's old rows still hold their paths.
    assert store.worktree_name_used(OTHER, "fix", _worktree(2, "creating")["path"])


def _detail(store: storage.SessionStore, number: int) -> storage.WorktreeDetailRow:
    return store.worktree_details([_id(number)])[_id(number)]


def test_set_worktree_detail_changes_only_what_it_is_given(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=8, detail=_named("fix", purpose="a"))
    store.insert_worktree(_worktree(2, "creating"), limit=8, detail=_named("other"))
    store.set_worktree_detail(_id(1), purpose="Fix the login redirect")
    assert _detail(store, 1) == _named("fix", purpose="Fix the login redirect")
    store.set_worktree_detail(_id(1), pinned=True)
    assert _detail(store, 1) == _named("fix", purpose="Fix the login redirect", pinned=True)
    store.set_worktree_detail(_id(1), purpose="", pinned=False)
    assert _detail(store, 1) == _named("fix")
    store.set_worktree_detail(_id(1))
    assert _detail(store, 1) == _named("fix")
    store.set_worktree_detail(_id(1), purpose="x" * 200)
    assert _detail(store, 1) == _named("fix", purpose="x" * 200)
    # The other row and the 8-key row, `updated_at` included, are untouched.
    assert _detail(store, 2) == _named("other")
    assert store.get_worktree(_id(1)) == _worktree(1, "creating")


def test_set_worktree_detail_refuses_a_removed_missing_or_bad_change(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=8, detail=_named("fix", purpose="a"))
    store.insert_worktree(_worktree(2, "creating"), limit=8, detail=_named("gone"))
    store.update_worktree_state(_id(2), "creating", "removed", _STAMP)
    assert _code(lambda: store.set_worktree_detail(_id(2), pinned=True)) == "conflict"
    assert _code(lambda: store.set_worktree_detail(_id(2))) == "conflict"
    assert _code(lambda: store.set_worktree_detail(_id(9), purpose="b")) == "not_found"
    assert _code(lambda: store.set_worktree_detail(_id(1), purpose="x" * 201)) == "invalid_input"
    bad_pin: Any = 2
    assert _code(lambda: store.set_worktree_detail(_id(1), pinned=bad_pin)) == "invalid_input"
    assert _detail(store, 1) == _named("fix", purpose="a")
    assert _detail(store, 2) == _named("gone")


def test_set_worktree_detail_refuses_a_row_being_removed_and_changes_nothing(
    tmp_path: Path,
) -> None:
    """A pin that lands during an act would be lost, so it is refused as `busy`; the row takes
    changes again once it is back to `ready`."""
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=8, detail=_named("fix", purpose="a"))
    store.update_worktree_state(_id(1), "creating", "removing", _STAMP)
    assert _code(lambda: store.set_worktree_detail(_id(1), pinned=True)) == "busy"
    assert _code(lambda: store.set_worktree_detail(_id(1), purpose="b")) == "busy"
    assert _detail(store, 1) == _named("fix", purpose="a")
    store.update_worktree_state(_id(1), "removing", "ready", _STAMP)
    store.set_worktree_detail(_id(1), pinned=True)
    assert _detail(store, 1) == _named("fix", purpose="a", pinned=True)


def _chat_row(store: storage.SessionStore, number: int) -> None:
    store.insert_worktree(
        _worktree(number, "creating"), limit=8, chat_limit=2, detail=_named(f"chat-{number}")
    )


def test_a_chat_budget_refuses_its_next_tree_while_a_window_or_bot_tree_still_fits(
    tmp_path: Path,
) -> None:
    store = _store(tmp_path)
    _chat_row(store, 1)
    _chat_row(store, 2)
    assert _code(lambda: _chat_row(store, 3)) == "capacity"
    store.insert_worktree(_worktree(4, "creating"), limit=8, chat_limit=2)  # a window's tree
    bound = _worktree(5, "creating")
    store.insert_worktree(
        bound,
        limit=8,
        chat_limit=2,
        detail={**_named("bot-5"), "origin": "bot", "owner_session": None},
    )
    assert _code(lambda: _chat_row(store, 3)) == "capacity"  # still the chat's own budget
    # A tree finished (`removed`) frees a chat slot; the overall cap still binds all kinds.
    store.update_worktree_state(_id(1), "creating", "removed", _STAMP)
    _chat_row(store, 3)
    # Four live rows of any kind fill a limit of 4, chat budget or not.
    assert _code(lambda: store.insert_worktree(_worktree(7, "creating"), limit=4)) == "capacity"
    store.insert_worktree(_worktree(7, "creating"), limit=5)


def test_revive_worktree_holds_a_removed_chat_tree_to_the_chat_budget(tmp_path: Path) -> None:
    """A restore is a new live row: past the chat budget a removed `cli` row stays removed, a
    removed window row still comes back."""
    store = _store(tmp_path)
    _chat_row(store, 1)
    _chat_row(store, 3)
    store.update_worktree_state(_id(3), "creating", "removed", _STAMP)
    _chat_row(store, 2)
    store.insert_worktree(_worktree(4, "creating"), limit=8)  # a window's tree
    store.update_worktree_state(_id(4), "creating", "removed", _STAMP)

    assert _code(lambda: store.revive_worktree(_id(3), _STAMP, limit=8, chat_limit=2)) == (
        "capacity"
    )
    assert store.get_worktree(_id(3)) == _worktree(3, "removed")
    store.revive_worktree(_id(4), _STAMP, limit=8, chat_limit=2)
    assert store.get_worktree(_id(4)) == _worktree(4, "creating")
    store.update_worktree_state(_id(1), "creating", "removed", _STAMP)
    store.revive_worktree(_id(3), _STAMP, limit=8, chat_limit=2)  # a chat slot freed
    assert store.get_worktree(_id(3)) == _worktree(3, "creating")
