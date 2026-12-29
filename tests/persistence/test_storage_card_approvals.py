"""Schema step 56 keeps approval for each card with run history in that workspace."""

from __future__ import annotations

import contextlib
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
    _workspace,
)
from tests.persistence.test_storage_schema45 import _id, _insert, _run
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.state import AppState, Prefs

_EARLY = "2026-08-01T00:00:00.000Z"
_DDL = """CREATE TABLE card_approvals (
    workspace_id TEXT NOT NULL,
    card_key TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, card_key)
) STRICT"""


def _v55_store(tmp_path: Path) -> Path:
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_handovers(connection)
        connection.execute("DROP TABLE IF EXISTS card_approvals")
        connection.execute("PRAGMA user_version=55")
        _insert(connection, "card_runs", _run())
        _insert(
            connection,
            "card_runs",
            _run(
                run_id=_id(3),
                session_id=_id(4),
                state="ended",
                started_at=_EARLY,
                ended_at=_EARLY,
            ),
        )
        _insert(connection, "card_runs", _run(run_id=_id(5), session_id=_id(6), workspace_id=OTHER))
        _insert(
            connection,
            "card_runs",
            _run(
                run_id=_id(7),
                session_id=_id(8),
                card_key="b" * 64,
                kind="routine",
                state="ended",
                ended_at=_STAMP,
            ),
        )
        connection.commit()
        state.store._validate(connection, (55,))
    return state.database_path


def test_fresh_store_has_empty_approvals_removed_with_their_workspace(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    store.update_workspace(SID, lambda current, rows: _workspace(SID))
    store.update_workspace(OTHER, lambda current, rows: _workspace(OTHER))
    with store._connection(write=True) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        assert connection.execute(
            "SELECT sql FROM sqlite_schema WHERE name='card_approvals'"
        ).fetchone() == (_DDL,)
        assert connection.execute("SELECT * FROM card_approvals").fetchall() == []
        connection.executemany(
            "INSERT INTO card_approvals VALUES (?,?,?)",
            [(SID, "a" * 64, _STAMP), (OTHER, "a" * 64, _EARLY)],
        )
    store.update_workspace(SID, lambda current, rows: None)
    with store._connection() as connection:
        assert connection.execute("SELECT * FROM card_approvals").fetchall() == [
            (OTHER, "a" * 64, _EARLY)
        ]


def test_v55_uses_first_start_per_workspace_and_card_and_keeps_one_backup(tmp_path: Path) -> None:
    database = _v55_store(tmp_path)
    before = _read(database)
    store = AppState(tmp_path / "state.json", Prefs()).store
    fresh = AppState(tmp_path / "fresh" / "state.json", Prefs()).store
    schema = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"
    with store._connection() as connection, fresh._connection() as empty:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        assert connection.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert connection.execute(schema).fetchall() == empty.execute(schema).fetchall()
        after = _every_row(connection)
        assert sorted(after.pop("card_approvals")) == [
            (SID, "a" * 64, _EARLY),
            (SID, "b" * 64, _STAMP),
            (OTHER, "a" * 64, _STAMP),
        ]
        assert after.pop("handovers") == after.pop("chat_parts") == []
        assert after.pop("card_send_backs") == []  # step 60's columns read as unproven
        proof = (None,) * len(storage.CARD_PROOF_COLUMNS)
        assert after == {
            **_after_provider_sessions(before),
            "card_runs": [row + proof for row in before["card_runs"]],
        }
    (backup,) = tmp_path.glob("app.sqlite3.v*-backup-*.sqlite3")
    assert backup.name.startswith("app.sqlite3.v55-backup-")
    with contextlib.closing(sqlite3.connect(backup)) as saved:
        store._validate(saved, (55,))
        assert _every_row(saved) == before
    upgraded = database.read_bytes()
    with (
        pytest.raises(storage.StateError) as error,
        store._connection(versions=tuple(range(1, 56))),
    ):
        pytest.fail("A v55 build opened the upgraded store")
    assert error.value.code == "incompatible"
    assert database.read_bytes() == upgraded


@pytest.mark.parametrize("table", ["card_runs", "card_approvals"])
def test_step_56_rolls_back_a_count_mismatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, table: str
) -> None:
    database = _v55_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            cursor = super().execute(sql, parameters)
            if sql.startswith("INSERT INTO card_approvals"):
                super().execute(f"DELETE FROM {table}")
            return cursor

    monkeypatch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
    with pytest.raises(storage.StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "corrupt"
    assert database.read_bytes() == before
