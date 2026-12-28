"""Schema step 58: the parts of a chat whose agent changed (`chat_parts`), and whether a Codex
chat's thread has the app's own tools. A build through 57 refuses the store by its header."""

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
    _downgrade_chat_parts,
)
from tests.persistence.test_storage_schema46 import _id
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.state import AppState, Prefs

THIRD = _id(6001)
_FIRST = {
    "chat_id": SID,
    "position": 1,
    "session_id": SID,
    "provider": "claude",
    "model": None,
    "command_id": None,
    "started_at": None,
}
_NEXT = {
    **_FIRST,
    "position": 2,
    "session_id": OTHER,
    "provider": "codex",
    "model": "gpt-synthetic",
    "command_id": _id(6002),
    "started_at": _STAMP,
}
_INSERT = f"INSERT INTO chat_parts ({','.join(_FIRST)}) VALUES ({','.join('?' * len(_FIRST))})"


def _insert(connection: sqlite3.Connection, *parts: dict[str, Any]) -> None:
    for part in parts:
        connection.execute(_INSERT, tuple(part.values()))


def _v57_store(tmp_path: Path) -> Path:
    """A v57 store as that build left it: a Codex chat whose thread runs, and work it handed on."""
    state = AppState(tmp_path / "state.json", Prefs())
    state.store.create_provider_session("codex", OTHER, "a" * 64, None, _STAMP, mode="full_access")
    state.store.bind_provider_thread("codex", OTHER, "thread-1", app_tools=True)
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_chat_parts(connection)
        connection.execute("PRAGMA user_version=57")
        connection.execute(
            "INSERT INTO handovers (parent_session,call_id,number,child_session,agent,asked_at) "
            "VALUES (?,?,?,?,?,?)",
            (OTHER, "call_1", 1, SID, "claude", _STAMP),
        )
        connection.commit()
        state.store._validate(connection, (57,))
    return state.database_path


def test_v57_store_upgrades_with_backup_and_keeps_every_row(tmp_path: Path) -> None:
    database = _v57_store(tmp_path)
    before = _read(database)
    assert len(before["codex_sessions"]) == 1 and "chat_parts" not in before

    store = AppState(tmp_path / "state.json", Prefs()).store
    (tmp_path / "fresh").mkdir()
    fresh = AppState(tmp_path / "fresh" / "state.json", Prefs()).store
    schema = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"
    with store._connection() as connection, fresh._connection() as empty:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        assert connection.execute(schema).fetchall() == empty.execute(schema).fetchall()
        # A thread keeps the tools it started with, and nothing says that this one had any.
        assert _every_row(connection) == {
            **_after_provider_sessions(before),
            "handovers": [(*row, None, None) for row in before["handovers"]],  # step 59
            "chat_parts": [],
            "card_send_backs": [],
        }

    (backup,) = tmp_path.glob("app.sqlite3.v57-backup-*.sqlite3")
    upgraded = database.read_bytes()
    with (
        pytest.raises(storage.StateError) as failure,
        store._connection(versions=tuple(range(1, 58))),
    ):
        pytest.fail("A v57 build opened the upgraded store")
    assert failure.value.code == "incompatible" and database.read_bytes() == upgraded
    shutil.copyfile(backup, database)
    with store._connection(versions=tuple(range(1, 58))) as connection:
        assert _every_row(connection) == before


def test_a_step_that_fails_leaves_v57_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _v57_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if sql.startswith("CREATE INDEX chat_parts_session"):
                raise sqlite3.OperationalError("synthetic interrupted migration")
            return super().execute(sql, parameters)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError):
            AppState(tmp_path / "state.json", Prefs())
    assert database.read_bytes() == before


@pytest.mark.parametrize(
    "changes",
    [
        {"chat_id": "short"},
        {"position": 0},
        {"session_id": "short"},
        {"provider": ""},
        {"model": ""},
        {"command_id": "short"},
        {"command_id": None},
        {"started_at": "2026"},
        {"started_at": None},
        {"position": 1},
        {"position": 1, "session_id": SID},
        {"position": 1, "command_id": None, "started_at": None},
    ],
    ids=str,
)
def test_the_table_checks_refuse_bad_values(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
            _insert(connection, {**_NEXT, **changes})
        _insert(connection, _FIRST, _NEXT)


def test_a_session_belongs_to_one_chat_and_may_come_back_in_it(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(connection, _FIRST, _NEXT, {**_NEXT, "position": 3, "session_id": SID})
        other_chat = {**_FIRST, "chat_id": THIRD, "session_id": THIRD}
        _insert(connection, other_chat)
        for session_id in (SID, OTHER):
            taken = {**_NEXT, "chat_id": THIRD, "session_id": session_id}
            with pytest.raises(sqlite3.IntegrityError, match="belongs to one chat"):
                _insert(connection, taken)
        own = {**_FIRST, "chat_id": OTHER, "session_id": OTHER}
        with pytest.raises(sqlite3.IntegrityError, match="belongs to one chat"):
            _insert(connection, own)
