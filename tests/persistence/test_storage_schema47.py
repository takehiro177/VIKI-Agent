"""Schema step 47: a saved check may be flagged to run in every new worktree of its folder
(`code_checks.setup`), and a partial unique index keeps at most one flagged check per folder."""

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
    _after_step_47,
    _after_step_48,
    _after_step_49,
    _after_step_50,
    _after_step_52,
    _downgrade_setup,
)
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v46 build recognises: its header check refuses any other before SQLite opens.
_V46_BUILD = tuple(range(1, 47))
_V47_CHECK_COLUMNS = ["check_id", "workspace_id", "body", "timeout_s", "created_at", "setup"]


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012x}"


def _check(number: int, workspace_id: str = SID, **changes: Any) -> dict[str, Any]:
    """A code_checks row's five v46 columns, the ones `insert_check` takes."""
    row = {
        "check_id": _id(number),
        "workspace_id": workspace_id,
        "body": b"sealed",
        "timeout_s": 600,
        "created_at": _STAMP,
    }
    return {**row, **changes}


def _insert(connection: sqlite3.Connection, table: str, row: dict[str, Any]) -> None:
    connection.execute(
        f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
        tuple(row.values()),
    )


def _every_row(connection: sqlite3.Connection) -> dict[str, list[Any]]:
    names = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    ).fetchall()
    return {
        name: connection.execute(f"SELECT * FROM {name} ORDER BY 1").fetchall() for (name,) in names
    }


def _populate_v46(connection: sqlite3.Connection) -> None:
    """Two checks in one folder, one in another, and a finished run of the first."""
    _insert(connection, "code_checks", _check(1))
    _insert(connection, "code_checks", _check(2))
    _insert(connection, "code_checks", _check(3, OTHER))
    connection.execute(
        f"INSERT INTO check_runs VALUES ({','.join('?' * 13)})",
        (_id(10), _id(1), SID, None, "a" * 40, 0, "passed", 0, 1, 1, b"x", _STAMP, _STAMP),
    )


def _v46_store(tmp_path: Path, *, populated: bool = False) -> Path:
    """A v46 store as that build left it: the step-16 code_checks text and no setup index."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_setup(connection)
        connection.execute("PRAGMA user_version=46")
        if populated:
            _populate_v46(connection)
        connection.commit()
        state.store._validate(connection, (46,))
    return state.database_path


def _read(database: Path) -> dict[str, list[Any]]:
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        return _every_row(source)


def test_fresh_store_is_47(tmp_path: Path) -> None:
    assert storage.SETUP_SCHEMA_STEP == 47 and storage.SCHEMA_VERSION == 52
    assert storage.WORK_HOME_SCHEMA_STEP == 46
    # The column as SQLite's ALTER TABLE ADD COLUMN writes it into the step-16 text.
    assert (
        storage.CHECK_SCHEMAS["code_checks"].replace(
            "\n) STRICT", "\n, setup INTEGER NOT NULL DEFAULT 0 CHECK(setup IN (0,1))) STRICT"
        )
        == storage.CHECK_SCHEMA_V47
    )
    assert storage.CHECK_INDEXES_V47 == {
        "code_checks_setup": "CREATE UNIQUE INDEX code_checks_setup "
        "ON code_checks(workspace_id) WHERE setup=1"
    }
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        rows = connection.execute(
            "SELECT type,name,sql FROM sqlite_schema "
            "WHERE tbl_name IN ('code_checks','check_runs') AND name NOT GLOB 'sqlite_*' "
            "ORDER BY type,name"
        ).fetchall()
        assert [row[1] for row in connection.execute("PRAGMA table_info(code_checks)")] == (
            _V47_CHECK_COLUMNS
        )
    assert rows == [
        ("index", "code_checks_setup", storage.CHECK_INDEXES_V47["code_checks_setup"]),
        ("table", "check_runs", storage.CHECK_SCHEMAS["check_runs"]),
        ("table", "code_checks", storage.CHECK_SCHEMA_V47),
    ]


def test_v46_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 47 adds the column beside a v46 backup that validates: every check keeps its values
    with `setup` 0, the stored text is exactly CHECK_SCHEMA_V47, the index is in place, and every
    other table is unchanged."""
    database = _v46_store(tmp_path, populated=True)
    before = _read(database)
    assert len(before["code_checks"]) == 3 and before["check_runs"]

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert dict(
            connection.execute(
                "SELECT name,sql FROM sqlite_schema WHERE tbl_name='code_checks' "
                "AND name NOT GLOB 'sqlite_*'"
            ).fetchall()
        ) == {
            "code_checks": storage.CHECK_SCHEMA_V47,
            "code_checks_setup": storage.CHECK_INDEXES_V47["code_checks_setup"],
        }
        assert _every_row(connection) == _after_step_52(
            _after_step_50(_after_step_49(_after_step_48(_after_step_47(before))))
        )
    assert store.setup_check_id(SID) is None
    (backup,) = tmp_path.glob("app.sqlite3.v46-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (46,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_a_v46_build_refuses_v47_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v46 build and the v46 backup: that build refuses the v47 store, by its
    header, before SQLite opens it, and leaves it unchanged; the backup put back in the store's
    place opens under it with every row and no setup column."""
    database = _v46_store(tmp_path, populated=True)
    before = _read(database)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v46-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v46 build reached SQLite for v47")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V46_BUILD):
            pytest.fail("The v47 store was admitted under v46")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V46_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (46,)
        assert "setup" not in [
            row[1] for row in connection.execute("PRAGMA table_info(code_checks)")
        ]
        assert _every_row(connection) == before


@pytest.mark.parametrize(
    "boundary",
    [
        pytest.param("ALTER TABLE code_checks ADD COLUMN", id="alter"),
        pytest.param("CREATE UNIQUE INDEX code_checks_setup", id="index"),
        pytest.param("COMMIT", id="commit"),
    ],
)
def test_an_interrupted_migration_leaves_v46_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, boundary: str
) -> None:
    database = _v46_store(tmp_path, populated=True)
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
    (backup,) = tmp_path.glob("app.sqlite3.v46-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (46,)
    assert not list(tmp_path.glob(".viki-migration-*"))
    AppState(tmp_path / "state.json", Prefs())  # the next open migrates cleanly
    assert _read(database) == _after_step_52(
        _after_step_50(_after_step_49(_after_step_48(_after_step_47(rows))))
    )


@pytest.mark.parametrize(
    "setup",
    [
        pytest.param(2, id="two"),
        pytest.param(-1, id="negative"),
        pytest.param(None, id="null"),
        pytest.param("yes", id="text"),
    ],
)
def test_the_setup_column_admits_only_zero_and_one(tmp_path: Path, setup: object) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "code_checks", {**_check(1), "setup": setup})
        _insert(connection, "code_checks", {**_check(1), "setup": 1})
        _insert(connection, "code_checks", {**_check(2), "setup": 0})
        _insert(connection, "code_checks", _check(3))  # the default is 0
        assert connection.execute(
            "SELECT check_id,setup FROM code_checks ORDER BY check_id"
        ).fetchall() == [(_id(1), 1), (_id(2), 0), (_id(3), 0)]


def test_the_index_admits_one_flagged_check_per_folder(tmp_path: Path) -> None:
    """A direct second flagged INSERT in the same folder fails on the index; unflagged checks
    and another folder's flagged check are admitted."""
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(connection, "code_checks", {**_check(1), "setup": 1})
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "code_checks", {**_check(2), "setup": 1})
        _insert(connection, "code_checks", _check(3))
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("UPDATE code_checks SET setup=1 WHERE check_id=?", (_id(3),))
        _insert(connection, "code_checks", {**_check(4, OTHER), "setup": 1})
        assert connection.execute(
            "SELECT check_id FROM code_checks WHERE setup=1 ORDER BY check_id"
        ).fetchall() == [(_id(1),), (_id(4),)]
