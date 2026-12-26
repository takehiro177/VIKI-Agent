"""Schema step 49: the worker chats VIKI starts for a chat (`worker_chats`), ids and times only,
with the chat that started each one indexed. Rows are end-only markers: workspace removal keeps
them."""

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
    _after_step_49,
    _after_steps_50_to_59,
    _downgrade_worker,
    _workspace,
)
from tests.persistence.test_storage_schema46 import _id, _worktree
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v48 build recognises: its header check refuses any other before SQLite opens.
_V48_BUILD = tuple(range(1, 49))
VAULT = _id(4000)
OTHER_VAULT = _id(4001)
_DDL = """CREATE TABLE worker_chats (
    session_id TEXT PRIMARY KEY NOT NULL CHECK(length(session_id) = 36),
    parent_session TEXT NOT NULL CHECK(length(parent_session) = 36),
    worktree_id TEXT NOT NULL UNIQUE CHECK(length(worktree_id) = 36),
    vault_id TEXT NOT NULL CHECK(length(vault_id) = 36),
    created_at TEXT NOT NULL CHECK(length(created_at) = 24),
    ended_at TEXT CHECK(ended_at IS NULL OR length(ended_at) = 24),
    ended_by TEXT CHECK(ended_by IS NULL OR ended_by IN ('chat','owner','failed')),
    CHECK((ended_at IS NULL) = (ended_by IS NULL))
) STRICT"""
_INDEX = "CREATE INDEX worker_chats_parent ON worker_chats(parent_session)"
_FIELDS = (
    "session_id",
    "parent_session",
    "worktree_id",
    "vault_id",
    "created_at",
    "ended_at",
    "ended_by",
)
_INSERT = f"INSERT INTO worker_chats ({','.join(_FIELDS)}) VALUES ({','.join('?' * len(_FIELDS))})"


def _worker(number: int, vault_id: str = VAULT, **changes: Any) -> dict[str, Any]:
    row = {
        "session_id": _id(5000 + number),
        "parent_session": SID,
        "worktree_id": _id(number),
        "vault_id": vault_id,
        "created_at": _STAMP,
        "ended_at": None,
        "ended_by": None,
    }
    return {**row, **changes}


def _every_row(connection: sqlite3.Connection) -> dict[str, list[Any]]:
    names = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    ).fetchall()
    return {
        name: connection.execute(f"SELECT * FROM {name} ORDER BY 1").fetchall() for (name,) in names
    }


def _workers(store: storage.SessionStore) -> list[tuple[Any, ...]]:
    with store._connection() as connection:
        return connection.execute("SELECT * FROM worker_chats ORDER BY session_id").fetchall()


def _v48_store(tmp_path: Path, *, populated: bool = False) -> Path:
    """A v48 store as that build left it: no worker_chats."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_worker(connection)
        connection.execute("PRAGMA user_version=48")
        if populated:
            for workspace_id, kind in ((VAULT, "vault"), (SID, "code")):
                row = _workspace(workspace_id, kind=kind)
                connection.execute(
                    f"INSERT INTO workspaces ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
                    tuple(row.values()),
                )
            for number, state_name in ((1, "ready"), (2, "removed")):
                row = {
                    **_worktree(number, state_name),
                    "name": f"fix-{number}",
                    "origin": "cli",
                    "owner_session": OTHER,
                    "purpose": "",
                    "pinned": 0,
                }
                connection.execute(
                    f"INSERT INTO worktrees ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
                    tuple(row.values()),
                )
            connection.execute(
                "INSERT INTO worktree_cards VALUES (?,?,?,?,?)",
                (_id(1), VAULT, "kanban/Fix login loop.md", "b" * 64, _STAMP),
            )
        connection.commit()
        state.store._validate(connection, (48,))
    return state.database_path


def _read(database: Path) -> dict[str, list[Any]]:
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        return _every_row(source)


def test_fresh_store_is_49(tmp_path: Path) -> None:
    assert storage.SCHEMA_VERSION == 59 and storage.WORKER_SCHEMA_STEP == 49
    assert storage.CARD_LINK_SCHEMA_STEP == 48
    assert storage.WORKER_SCHEMAS == {"worker_chats": _DDL}
    assert storage.WORKER_INDEXES == {"worker_chats_parent": _INDEX}
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (59,)
        rows = connection.execute(
            "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='worker_chats' "
            "ORDER BY type,name"
        ).fetchall()
        assert connection.execute("SELECT count(*) FROM worker_chats").fetchone() == (0,)
    current = _DDL.replace(  # step 57 lets a worker have no worktree, step 58 gives it a role
        "NOT NULL UNIQUE CHECK(", "UNIQUE CHECK(worktree_id IS NULL OR "
    ).replace("'failed')),", f"'failed')), {storage.ROLE_COLUMN},")
    # The primary key's and worktree_id's autoindexes, the parent index and the table.
    assert rows == [
        ("index", "sqlite_autoindex_worker_chats_1", None),
        ("index", "sqlite_autoindex_worker_chats_2", None),
        ("index", "worker_chats_parent", _INDEX),
        ("table", "worker_chats", current),
    ]


def test_v48_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 49 adds the empty table and its index beside a v48 backup that validates; every
    other row stays."""
    database = _v48_store(tmp_path, populated=True)
    before = _read(database)
    assert len(before["worktrees"]) == 2 and len(before["worktree_cards"]) == 1
    assert "worker_chats" not in before

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (59,)
        assert _every_row(connection) == _after_steps_50_to_59(_after_step_49(before))
        assert connection.execute(
            "SELECT sql FROM sqlite_schema WHERE name='worker_chats_parent'"
        ).fetchone() == (_INDEX,)
    (backup,) = tmp_path.glob("app.sqlite3.v48-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (48,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_a_v48_build_refuses_v49_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v48 build and the v48 backup: that build refuses the v49 store by its
    header, before SQLite opens it, and leaves it unchanged; the backup opens under it."""
    database = _v48_store(tmp_path, populated=True)
    before = _read(database)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v48-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v48 build reached SQLite for v49")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V48_BUILD):
            pytest.fail("The v49 store was admitted under v48")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V48_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (48,)
        assert _every_row(connection) == before


@pytest.mark.parametrize(
    "boundary",
    [
        pytest.param("CREATE TABLE worker_chats", id="create"),
        pytest.param("CREATE INDEX worker_chats_parent", id="index"),
        pytest.param("COMMIT", id="commit"),
    ],
)
def test_an_interrupted_migration_leaves_v48_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, boundary: str
) -> None:
    database = _v48_store(tmp_path, populated=True)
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
    (backup,) = tmp_path.glob("app.sqlite3.v48-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (48,)
    assert not list(tmp_path.glob(".viki-migration-*"))
    AppState(tmp_path / "state.json", Prefs())  # the next open migrates cleanly
    assert _read(database) == _after_steps_50_to_59(_after_step_49(rows))


def test_a_v49_store_without_the_parent_index_is_incompatible(tmp_path: Path) -> None:
    """Validation from 49 names the index, so a store that lost it is refused, not repaired."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        connection.execute("DROP INDEX worker_chats_parent")
        connection.commit()
    with pytest.raises(storage.StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "incompatible"


@pytest.mark.parametrize(
    "changes",
    [
        pytest.param({"session_id": "short"}, id="session-id"),
        pytest.param({"parent_session": "short"}, id="parent-session"),
        pytest.param({"parent_session": None}, id="parent-null"),
        pytest.param({"worktree_id": "short"}, id="worktree-id"),
        pytest.param({"vault_id": "short"}, id="vault-id"),
        pytest.param({"vault_id": None}, id="vault-null"),
        pytest.param({"created_at": "2026"}, id="created-at"),
        pytest.param({"created_at": None}, id="created-null"),
        pytest.param({"ended_at": "2026", "ended_by": "chat"}, id="ended-at"),
        pytest.param({"ended_at": _STAMP, "ended_by": "bot"}, id="ended-by-unknown"),
        pytest.param({"ended_at": _STAMP, "ended_by": None}, id="ended-without-by"),
        pytest.param({"ended_at": None, "ended_by": "owner"}, id="by-without-ended"),
    ],
)
def test_the_table_checks_refuse_bad_values(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(_INSERT, tuple(_worker(1, **changes).values()))
        assert connection.execute("SELECT count(*) FROM worker_chats").fetchone() == (0,)


def test_the_table_admits_open_rows_and_each_end(tmp_path: Path) -> None:
    """An open row, and an ended one for each of `chat`, `owner` and `failed`; one row per
    worktree and per session."""
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        connection.execute(_INSERT, tuple(_worker(1).values()))
        for number, ended_by in ((2, "chat"), (3, "owner"), (4, "failed")):
            row = _worker(number, ended_at=_STAMP, ended_by=ended_by)
            connection.execute(_INSERT, tuple(row.values()))
        with pytest.raises(sqlite3.IntegrityError):  # a second worker in tree 1
            connection.execute(_INSERT, tuple(_worker(9, worktree_id=_id(1)).values()))
        with pytest.raises(sqlite3.IntegrityError):  # the same session twice
            connection.execute(_INSERT, tuple(_worker(1, worktree_id=_id(9)).values()))
        assert connection.execute(
            "SELECT worktree_id,ended_by FROM worker_chats ORDER BY worktree_id"
        ).fetchall() == [(_id(1), None), (_id(2), "chat"), (_id(3), "owner"), (_id(4), "failed")]


def test_removing_a_workspace_keeps_worker_rows(tmp_path: Path) -> None:
    """Rows are end-only markers: removing their vault, or the code folder of their trees, keeps
    every one."""
    store = AppState(tmp_path / "state.json", Prefs()).store
    for workspace_id, kind in ((VAULT, "vault"), (OTHER_VAULT, "vault"), (SID, "code")):
        store.update_workspace(
            workspace_id, lambda current, rows, w=workspace_id, k=kind: _workspace(w, kind=k)
        )
    with store._connection(write=True) as connection:
        connection.execute(_INSERT, tuple(_worker(1).values()))
        connection.execute(_INSERT, tuple(_worker(2, OTHER_VAULT).values()))
        ended = _worker(3, ended_at=_STAMP, ended_by="failed")
        connection.execute(_INSERT, tuple(ended.values()))
    before = _workers(store)
    assert len(before) == 3
    store.update_workspace(VAULT, lambda current, rows: None)
    store.update_workspace(SID, lambda current, rows: None)
    assert _workers(store) == before
