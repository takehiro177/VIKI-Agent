"""Schema step 57: the work a chat hands to another agent (`handovers`), ids, times and codes only,
and worker chats that may have no worktree. A build through 56 refuses the store by its header."""

from __future__ import annotations

import contextlib
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _STAMP,
    OTHER,
    SID,
    _after_provider_sessions,
    _downgrade_handovers,
)
from tests.persistence.test_storage_schema46 import _id
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.state import AppState, Prefs

VAULT = _id(4000)
_WORKER = (
    "INSERT INTO worker_chats (session_id,parent_session,worktree_id,vault_id,created_at,"
    "ended_at,ended_by) VALUES (?,?,?,?,?,?,?)"
)
_ASK = {
    "parent_session": SID,
    "call_id": "toolu_1",
    "number": 1,
    "child_session": OTHER,
    "agent": "codex",
    "asked_at": _STAMP,
    "done_at": None,
    "outcome": None,
    "resets_at": None,
    "given_at": None,
}
_INSERT = f"INSERT INTO handovers ({','.join(_ASK)}) VALUES ({','.join('?' * len(_ASK))})"


def _v56_store(tmp_path: Path) -> Path:
    """A v56 store as that build left it, with an open and an ended worker."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_handovers(connection)
        connection.execute("PRAGMA user_version=56")
        connection.execute(_WORKER, (_id(5001), SID, _id(1), VAULT, _STAMP, None, None))
        connection.execute(_WORKER, (_id(5002), SID, _id(2), VAULT, _STAMP, _STAMP, "owner"))
        connection.commit()
        state.store._validate(connection, (56,))
    return state.database_path


def test_v56_store_upgrades_with_backup_and_keeps_every_worker(tmp_path: Path) -> None:
    database = _v56_store(tmp_path)
    before = _read(database)
    assert len(before["worker_chats"]) == 2 and "handovers" not in before

    store = AppState(tmp_path / "state.json", Prefs()).store
    (tmp_path / "fresh").mkdir()
    fresh = AppState(tmp_path / "fresh" / "state.json", Prefs()).store
    schema = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"
    with store._connection() as connection, fresh._connection() as empty:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        assert connection.execute(schema).fetchall() == empty.execute(schema).fetchall()
        assert _every_row(connection) == {
            **_after_provider_sessions(before),
            "worker_chats": [(*row, "work") for row in before["worker_chats"]],
            "handovers": [],
            "chat_parts": [],
            "card_send_backs": [],
        }

    (backup,) = tmp_path.glob("app.sqlite3.v56-backup-*.sqlite3")
    upgraded = database.read_bytes()
    with (
        pytest.raises(storage.StateError) as failure,
        store._connection(versions=tuple(range(1, 57))),
    ):
        pytest.fail("A v56 build opened the upgraded store")
    assert failure.value.code == "incompatible" and database.read_bytes() == upgraded
    shutil.copyfile(backup, database)
    with store._connection(versions=tuple(range(1, 57))) as connection:
        assert _every_row(connection) == before


@pytest.mark.parametrize("lost", ["the copy", "a statement"])
def test_a_step_that_fails_leaves_v56_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lost: str
) -> None:
    database = _v56_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if lost == "a statement" and sql.startswith("DROP TABLE worker_chats_v56"):
                raise sqlite3.OperationalError("synthetic interrupted migration")
            cursor = super().execute(sql, parameters)
            if lost == "the copy" and sql.startswith("INSERT INTO worker_chats"):
                super().execute("DELETE FROM worker_chats WHERE ended_at IS NULL")
            return cursor

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError):
            AppState(tmp_path / "state.json", Prefs())
    assert database.read_bytes() == before


def test_workers_without_a_worktree_live_beside_one_worker_per_worktree(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        for number, tree in ((1, None), (2, None), (3, _id(1))):
            connection.execute(_WORKER, (_id(5000 + number), SID, tree, VAULT, _STAMP, None, None))
        for tree in (_id(1), "short"):
            with pytest.raises(sqlite3.IntegrityError):
                connection.execute(_WORKER, (_id(5009), SID, tree, VAULT, _STAMP, None, None))


@pytest.mark.parametrize(
    "changes",
    [
        {"parent_session": "short"},
        {"call_id": ""},
        {"call_id": "x" * 257},
        {"number": 0},
        {"child_session": "short"},
        {"agent": ""},
        {"asked_at": "2026"},
        {"done_at": _STAMP},
        {"outcome": "finished"},
        {"done_at": _STAMP, "outcome": "working"},
        {"resets_at": 1},
        {"done_at": _STAMP, "outcome": "finished", "resets_at": 1},
        {"given_at": "2026"},
    ],
    ids=str,
)
def test_the_table_checks_refuse_bad_values(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        done = {"done_at": _STAMP, "outcome": "limit", "resets_at": 1}
        connection.execute(_INSERT, tuple({**_ASK, **done, "call_id": "toolu_0"}.values()))
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(_INSERT, tuple({**_ASK, **changes}.values()))
