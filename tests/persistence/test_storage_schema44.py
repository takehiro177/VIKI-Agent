"""Schema step 44: an `additional_roots` entry may name a worktree of its folder (a task across
folders). The step changes no table; it fences the new entries from a build through 43, which
reads them as corrupt."""

from __future__ import annotations

import contextlib
import json
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _after_step_46,
    _after_step_48,
    _after_step_49,
    _after_step_50,
    _after_step_52,
    _downgrade_work_home,
)
from tests.persistence.test_storage_roots import _WORKSPACE, _code, _id, _root, _store
from tests.persistence.test_storage_roots_multi import _extra
from tests.persistence.test_storage_schema_proposals import _every_row
from viki_agent import storage
from viki_agent.code.code_checkout import busy_in
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError

# The versions a v43 build recognises: its header check refuses any other before SQLite opens.
_V43_BUILD = tuple(range(1, 44))
_PRIMARY_WORKTREE = _id(7)


def _task_row(session: int = 1, **changes: Any) -> dict[str, Any]:
    """A task across folders: a worktree root and one worktree entry for each other folder."""
    task = {
        "worktree_id": _PRIMARY_WORKTREE,
        "display_root": "<area>/primary",
        "additional_roots": [_extra(102, worktree_id=_id(8)), _extra(103, worktree_id=_id(9))],
    }
    return _root(session, **{**task, **changes})


def _v43_store(tmp_path: Path) -> Path:
    """A v43 store as that build left it, with a plain multi-folder root: step 44 touches no
    table, so only step 45's card_runs needs dropping before PRAGMA user_version is set back to
    43."""
    store = _store(tmp_path)
    store.put_session_root(_root(1, additional_roots=[_extra()]))
    with contextlib.closing(sqlite3.connect(store.path)) as connection:
        _downgrade_work_home(connection)
        for table in storage.CARD_RUN_SCHEMAS:
            connection.execute(f"DROP TABLE IF EXISTS {table}")
        connection.execute("PRAGMA user_version=43")
        connection.commit()
    return store.path


def test_upgrade_from_43_keeps_rows_behind_a_verified_backup(tmp_path: Path) -> None:
    database = _v43_store(tmp_path)
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        before = _every_row(source)
    assert storage.SCHEMA_VERSION == 52 and storage.BOT_CARD_RUN_SCHEMA_STEP == 45
    assert storage.WORKTREE_ROOTS_SCHEMA_STEP == 44
    store = _store(tmp_path)
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert connection.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(connection) == _after_step_52(
            _after_step_50(_after_step_49(_after_step_48(_after_step_46(before))))
        )
    assert store.get_session_root(_id(1)) == _root(1, additional_roots=[_extra()])
    (backup,) = tmp_path.glob("app.sqlite3.v43-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (43,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_build_at_43_refuses_the_upgraded_store(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v43 build and the v43 backup: that build refuses the upgraded store, a
    task row in it included, by its header before SQLite opens it, and leaves it unchanged; the
    backup put back in the store's place opens under it with every row it had."""
    database = _v43_store(tmp_path)
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        before = _every_row(source)
    store = AppState(tmp_path / "state.json", Prefs()).store
    assert store.put_session_root(_task_row(2))
    (backup,) = tmp_path.glob("app.sqlite3.v43-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v43 contract reached SQLite")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(StateError) as failure, store._connection(versions=_V43_BUILD):
            pytest.fail("The upgraded store was admitted under v43")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V43_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (43,)
        assert _every_row(connection) == before


async def test_worktree_entries_round_trip_and_count_as_using_their_worktree(
    tmp_path: Path,
) -> None:
    store = _store(tmp_path)
    row = _task_row()
    assert store.put_session_root(row)
    assert not store.put_session_root(row)
    assert store.get_session_root(_id(1)) == row
    assert store.list_session_roots(10) == ([row], False)
    for worktree_id in (_PRIMARY_WORKTREE, _id(8), _id(9)):
        assert store.sessions_using_worktree(worktree_id) == [_id(1)]
        assert await busy_in(store, lambda sid: sid == _id(1), _id(102), worktree_id)
    assert store.sessions_using_worktree(_id(10)) == []
    # Its folders' own checkouts are not in use: each entry works in its worktree.
    for workspace_id in (_WORKSPACE, _id(102), _id(103)):
        assert store.session_roots_in_folder(workspace_id) == []
    with contextlib.closing(sqlite3.connect(store.path)) as connection:
        (raw,) = connection.execute("SELECT additional_roots FROM session_roots").fetchone()
    assert json.loads(raw) == row["additional_roots"]


@pytest.mark.parametrize(
    "changes",
    [
        {"worktree_id": None},  # entries name worktrees only beside a worktree root
        {"additional_roots": [_extra(102, worktree_id=_id(8)), _extra(103)]},  # mixed
        {"additional_roots": [_extra(102), _extra(103, worktree_id=_id(9))]},  # mixed
        {"additional_roots": [_extra(102, worktree_id=_id(8)), _extra(103, worktree_id=_id(8))]},
        {"additional_roots": [_extra(102, worktree_id=_PRIMARY_WORKTREE)]},
        {"additional_roots": [_extra(102, worktree_id="{" + _id(8) + "}")]},
        {"additional_roots": [_extra(102, worktree_id=_id(8).replace("-", ""))]},
        {"additional_roots": [_extra(102, worktree_id=None)]},
        {"additional_roots": [_extra(102, worktree_id=8)]},
    ],
)
def test_invalid_worktree_entries_publish_no_root(tmp_path: Path, changes: dict[str, Any]) -> None:
    store = _store(tmp_path)
    assert _code(lambda: store.put_session_root(_task_row(**changes))) == "invalid_input"
    assert store.list_session_roots(10) == ([], False)


def test_a_stored_entry_with_a_bad_worktree_fails_closed(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.put_session_root(_task_row())
    bad = [_extra(102, worktree_id="not-a-uuid")]
    with contextlib.closing(sqlite3.connect(store.path)) as connection:
        connection.execute("UPDATE session_roots SET additional_roots=?", (json.dumps(bad),))
        connection.commit()
    assert _code(lambda: store.get_session_root(_id(1))) == "corrupt"
    assert _code(lambda: store.sessions_using_worktree(_id(8))) == "corrupt"
