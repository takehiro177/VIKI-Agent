"""Schema step 59: a handed-over chat has a role, `work` or `review`, and an ask of a review keeps
when the copy it read was made and how many files changed since: no file name, no text. A build
through 58 refuses the store by its header."""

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
    _downgrade_reader,
)
from tests.persistence.test_storage_schema46 import _id
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.state import AppState, Prefs

VAULT = _id(4000)
_WORKER = "INSERT INTO worker_chats VALUES (?,?,?,?,?,?,?)"
_ASK = "INSERT INTO handovers VALUES (?,?,?,?,?,?,?,?,?,?)"


def _v58_store(tmp_path: Path) -> Path:
    """A v58 store as that build left it: two handed-over chats and the asks they got."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_reader(connection)
        connection.execute("PRAGMA user_version=58")
        connection.execute(_WORKER, (OTHER, SID, None, VAULT, _STAMP, None, None))
        connection.execute(_WORKER, (_id(5002), SID, _id(2), VAULT, _STAMP, _STAMP, "owner"))
        ask = (SID, "toolu_1", 1, OTHER, "codex", _STAMP, None, None, None, None)
        connection.execute(_ASK, ask)
        done = (SID, "toolu_2", 1, OTHER, "codex", _STAMP, _STAMP, "limit", 1, _STAMP)
        connection.execute(_ASK, done)
        connection.commit()
        state.store._validate(connection, (58,))
    return state.database_path


def test_v58_store_upgrades_with_backup_and_every_worker_worked(tmp_path: Path) -> None:
    database = _v58_store(tmp_path)
    before = _read(database)
    assert len(before["worker_chats"]) == len(before["handovers"]) == 2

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
            "handovers": [(*row, None, None) for row in before["handovers"]],
            "card_send_backs": [],
        }

    (backup,) = tmp_path.glob("app.sqlite3.v58-backup-*.sqlite3")
    upgraded = database.read_bytes()
    with (
        pytest.raises(storage.StateError) as failure,
        store._connection(versions=tuple(range(1, 59))),
    ):
        pytest.fail("A v58 build opened the upgraded store")
    assert failure.value.code == "incompatible" and database.read_bytes() == upgraded
    shutil.copyfile(backup, database)
    with store._connection(versions=tuple(range(1, 59))) as connection:
        assert _every_row(connection) == before


def test_a_step_that_fails_leaves_v58_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _v58_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if sql.startswith("ALTER TABLE handovers"):
                raise sqlite3.OperationalError("synthetic interrupted migration")
            return super().execute(sql, parameters)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError):
            AppState(tmp_path / "state.json", Prefs())
    assert database.read_bytes() == before


@pytest.mark.parametrize(
    ("table", "column", "good", "bad"),
    [
        ("worker_chats", "role", ("work", "review"), (None, "", "read")),
        ("handovers", "copied_at", (None, _STAMP), ("", "2026")),
        ("handovers", "moved", (None, 0, 20_000), (-1,)),
    ],
)
def test_the_table_checks_refuse_bad_values(
    tmp_path: Path, table: str, column: str, good: tuple[Any, ...], bad: tuple[Any, ...]
) -> None:
    _v58_store(tmp_path)
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        for value in good:
            connection.execute(f"UPDATE {table} SET {column}=?", (value,))
        for value in bad:
            with pytest.raises(sqlite3.IntegrityError):
                connection.execute(f"UPDATE {table} SET {column}=?", (value,))
