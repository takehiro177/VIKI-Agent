"""Schema step 50: the lesson score ledger (`bot_lesson_scores`), one verdict per lesson and
episode, ids and a stamp only. Workspace removal deletes a workspace's rows."""

from __future__ import annotations

import contextlib
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _STAMP,
    SID,
    _after_step_50,
    _after_step_52,
    _downgrade_lesson_scores,
    _workspace,
)
from tests.persistence.test_storage_schema46 import _id
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v49 build recognises: its header check refuses any other before SQLite opens.
_V49_BUILD = tuple(range(1, 50))
VAULT = _id(4000)
OTHER_VAULT = _id(4001)
_DDL = """CREATE TABLE bot_lesson_scores (
    workspace_id TEXT NOT NULL CHECK(length(workspace_id) = 36),
    memory_id TEXT NOT NULL CHECK(length(memory_id) = 36),
    episode_id TEXT NOT NULL CHECK(length(episode_id) = 36),
    bot_id TEXT NOT NULL CHECK(length(bot_id) = 36),
    session_id TEXT NOT NULL CHECK(length(session_id) = 36),
    verdict TEXT NOT NULL CHECK(verdict IN ('helpful','harmful')),
    scored_at TEXT NOT NULL CHECK(length(scored_at) = 24),
    PRIMARY KEY (workspace_id, memory_id, episode_id)
) STRICT"""
_INSERT = "INSERT INTO bot_lesson_scores VALUES (?,?,?,?,?,?,?)"


def _score(number: int, workspace_id: str = VAULT, **changes: Any) -> tuple[Any, ...]:
    row = {
        "workspace_id": workspace_id,
        "memory_id": _id(6000 + number),
        "episode_id": _id(7000 + number),
        "bot_id": _id(8000),
        "session_id": SID,
        "verdict": "helpful",
        "scored_at": _STAMP,
    }
    return tuple({**row, **changes}.values())


def _read(database: Path) -> dict[str, list[Any]]:
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        return _every_row(source)


def _every_row(connection: sqlite3.Connection) -> dict[str, list[Any]]:
    names = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    ).fetchall()
    return {
        name: connection.execute(f"SELECT * FROM {name} ORDER BY 1").fetchall() for (name,) in names
    }


def _v49_store(tmp_path: Path) -> Path:
    """A populated v49 store as that build left it: no bot_lesson_scores."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_lesson_scores(connection)
        connection.execute("PRAGMA user_version=49")
        row = _workspace(VAULT)
        connection.execute(
            f"INSERT INTO workspaces ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
            tuple(row.values()),
        )
        connection.execute(
            "INSERT INTO bot_lesson_stats VALUES (?,?,?,?,?,?,?)",
            (VAULT, _id(6001), _id(8000), 3, 2, 1, _STAMP),
        )
        connection.execute(
            "INSERT INTO worker_chats VALUES (?,?,?,?,?,?,?)",
            (_id(5001), SID, _id(1), VAULT, _STAMP, None, None),
        )
        connection.commit()
        state.store._validate(connection, (49,))
    return state.database_path


def test_fresh_store_is_50(tmp_path: Path) -> None:
    assert storage.SCHEMA_VERSION == 52 and storage.BOT_LESSON_SCORE_SCHEMA_STEP == 50
    assert storage.WORKER_SCHEMA_STEP == 49
    assert storage.BOT_LESSON_SCORE_SCHEMAS == {"bot_lesson_scores": _DDL}
    assert storage.LEARNING_TABLES[-1] == "bot_lesson_scores"
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        rows = connection.execute(
            "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='bot_lesson_scores' "
            "ORDER BY type,name"
        ).fetchall()
        assert connection.execute("SELECT count(*) FROM bot_lesson_scores").fetchone() == (0,)
    # The primary key's autoindex and the table; no other index.
    assert rows == [
        ("index", "sqlite_autoindex_bot_lesson_scores_1", None),
        ("table", "bot_lesson_scores", _DDL),
    ]


def test_v49_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 50 adds the empty ledger beside a v49 backup that validates; every row stays."""
    database = _v49_store(tmp_path)
    before = _read(database)
    assert len(before["bot_lesson_stats"]) == 1 and len(before["worker_chats"]) == 1
    assert "bot_lesson_scores" not in before

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert _every_row(connection) == _after_step_52(_after_step_50(before))
    (backup,) = tmp_path.glob("app.sqlite3.v49-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (49,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_a_v49_build_refuses_v50_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v49 build and the v49 backup: that build refuses the v50 store by its
    header, before SQLite opens it, and leaves it unchanged; the backup opens under it."""
    database = _v49_store(tmp_path)
    before = _read(database)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v49-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v49 build reached SQLite for v50")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V49_BUILD):
            pytest.fail("The v50 store was admitted under v49")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V49_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (49,)
        assert _every_row(connection) == before


@pytest.mark.parametrize("boundary", ["CREATE TABLE bot_lesson_scores", "COMMIT"])
def test_an_interrupted_migration_leaves_v49_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, boundary: str
) -> None:
    database = _v49_store(tmp_path)
    rows = _read(database)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if sql.startswith(boundary):
                raise sqlite3.OperationalError("synthetic interrupted migration")
            return super().execute(sql, parameters)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError):
            AppState(tmp_path / "state.json", Prefs())
    assert database.read_bytes() == before
    assert not list(tmp_path.glob(".viki-migration-*"))
    AppState(tmp_path / "state.json", Prefs())  # the next open migrates cleanly
    assert _read(database) == _after_step_52(_after_step_50(rows))


@pytest.mark.parametrize(
    "changes",
    [
        *(pytest.param({name: "short"}, id=name) for name in ("workspace_id", "memory_id")),
        *(pytest.param({name: "short"}, id=name) for name in ("episode_id", "bot_id")),
        pytest.param({"session_id": None}, id="session-null"),
        pytest.param({"verdict": "neutral"}, id="verdict"),
        pytest.param({"scored_at": "2026"}, id="scored-at"),
    ],
)
def test_the_table_checks_refuse_bad_values(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(_INSERT, _score(1, **changes))
        connection.execute(_INSERT, _score(1, verdict="harmful"))
        with pytest.raises(sqlite3.IntegrityError):  # one verdict per lesson and episode
            connection.execute(_INSERT, _score(1))


def test_removing_a_workspace_deletes_its_ledger_rows(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    for workspace_id in (VAULT, OTHER_VAULT):
        store.update_workspace(workspace_id, lambda current, rows, w=workspace_id: _workspace(w))
    with store._connection(write=True) as connection:
        for row in (_score(1), _score(2), _score(3, OTHER_VAULT)):
            connection.execute(_INSERT, row)
    store.update_workspace(VAULT, lambda current, rows: None)
    with store._connection() as connection:
        assert connection.execute("SELECT * FROM bot_lesson_scores").fetchall() == [
            _score(3, OTHER_VAULT)
        ]
