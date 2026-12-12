"""Schema step 46: each code folder's project slug, five worktree columns (name, origin, owner,
purpose, pin), and the three tables nothing read (queued_turns, turn_queues, task_flows) gone."""

from __future__ import annotations

import contextlib
import hashlib
import json
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _STAMP,
    OTHER,
    SID,
    _after_step_46,
    _after_step_48,
    _after_step_49,
    _after_step_50,
    _after_step_52,
    _downgrade_work_home,
    _workspace,
)
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v45 build recognises: its header check refuses any other before SQLite opens.
_V45_BUILD = tuple(range(1, 46))
_DROPPED = ("queued_turns", "turn_queues", "task_flows")
_V46_COLUMNS = [
    "worktree_id",
    "workspace_id",
    "name",
    "path",
    "branch",
    "base_oid",
    "state",
    "origin",
    "owner_session",
    "purpose",
    "pinned",
    "created_at",
    "updated_at",
]
_BOT = "00000000-0000-4000-8000-0000000000b0"


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012x}"


def _insert(connection: sqlite3.Connection, table: str, row: dict[str, Any]) -> None:
    connection.execute(
        f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
        tuple(row.values()),
    )


def _worktree(number: int, state: str = "ready", workspace_id: str = SID) -> dict[str, Any]:
    """A worktree row's eight v45 columns, the ones `insert_worktree` takes."""
    return {
        "worktree_id": _id(number),
        "workspace_id": workspace_id,
        "path": f"C:/Synthetic/worktrees/{_id(number)}",
        "branch": f"viki/{number}",
        "base_oid": "a" * 40,
        "state": state,
        "created_at": _STAMP,
        "updated_at": _STAMP,
    }


def _v46_row(number: int = 1, **changes: Any) -> dict[str, Any]:
    """A valid current worktrees row: a chat's named tree."""
    row = {
        **_worktree(number),
        "name": f"fix-{number}",
        "origin": "cli",
        "owner_session": OTHER,
        "purpose": "",
        "pinned": 0,
    }
    return {**row, **changes}


def _project(**changes: Any) -> dict[str, Any]:
    return {"workspace_id": SID, "slug": "viki-agent", "created_at": _STAMP, **changes}


def _every_row(connection: sqlite3.Connection) -> dict[str, list[Any]]:
    names = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    ).fetchall()
    return {
        name: connection.execute(f"SELECT * FROM {name} ORDER BY 1").fetchall() for (name,) in names
    }


def _populate_v45(connection: sqlite3.Connection) -> None:
    """A window tree, a removed one, a Bot copy with its binding, and a row in each table the
    step drops."""
    _insert(connection, "workspaces", _workspace(SID, kind="code"))
    _insert(connection, "worktrees", _worktree(1))
    _insert(connection, "worktrees", _worktree(2, "removed"))
    _insert(connection, "worktrees", _worktree(3))
    _insert(
        connection,
        "bot_code_copies",
        {
            "worktree_id": _id(3),
            "workspace_id": SID,
            "bot_id": _BOT,
            "session_id": OTHER,
            "thread_id": None,
            "state": "bound",
            "created_at": _STAMP,
        },
    )
    connection.execute(
        "INSERT INTO queued_turns VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        ("a" * 64, SID, SID, 0, SID, 1, b"x", 2, 0, _STAMP, _STAMP),
    )
    connection.execute("INSERT INTO turn_queues VALUES (?,?,?,?,?)", ("a" * 64, SID, 1, "", _STAMP))
    connection.execute(
        f"INSERT INTO task_flows VALUES ({','.join('?' * 16)})",
        (_id(10), _id(11), _id(12), SID, _id(1), "feature", "fix-it", b"x", 600, 0, "working")
        + ("", _id(13), _STAMP, _STAMP, None),
    )


def _v45_store(tmp_path: Path, *, populated: bool = False) -> Path:
    """A v45 store as that build left it: the step-15 worktrees table, the three tables step 46
    drops, and no projects table."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_work_home(connection)
        connection.execute("PRAGMA user_version=45")
        if populated:
            _populate_v45(connection)
        connection.commit()
        state.store._validate(connection, (45,))
    return state.database_path


def _read(database: Path) -> dict[str, list[Any]]:
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        return _every_row(source)


def test_fresh_store_is_46(tmp_path: Path) -> None:
    assert storage.SCHEMA_VERSION == 52 and storage.WORK_HOME_SCHEMA_STEP == 46
    assert storage.BOT_CARD_RUN_SCHEMA_STEP == 45
    assert storage.ROOT_SCHEMAS_V46 == {
        **storage.ROOT_SCHEMAS_V20,
        "worktrees": storage.WORKTREE_SCHEMA_V46,
    }
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        schema = dict(
            connection.execute("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
        )
        assert schema["projects"] == storage.PROJECT_SCHEMAS["projects"]
        assert schema["worktrees"] == storage.WORKTREE_SCHEMA_V46
        assert schema["bot_code_copies"] == storage.BOT_CODE_SCHEMAS["bot_code_copies"]
        assert not set(_DROPPED) & set(schema)
        assert [row[1] for row in connection.execute("PRAGMA table_info(worktrees)")] == (
            _V46_COLUMNS
        )
        # The step's two tables never change once shipped, autoindexes included: a later change
        # takes its own schema step.
        rows = connection.execute(
            "SELECT type,name,sql FROM sqlite_schema "
            "WHERE tbl_name IN ('projects','worktrees') ORDER BY type,name"
        ).fetchall()
    digest = hashlib.sha256(json.dumps(rows).encode("utf-8")).hexdigest()
    assert digest == "dda1e3808c5b1011eaa3659a549e13bec61efcf2e08afe750c6aaa54f136fe76"


def test_v45_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 46 rebuilds worktrees beside a v45 backup that validates: every row keeps its values
    and gains name = its id, origin `bot` for a Bot copy and `ui` otherwise, no owner, no purpose
    and no pin; bot_code_copies keeps its exact text, foreign key included; the three dropped
    tables go with their rows; every other table is unchanged."""
    database = _v45_store(tmp_path, populated=True)
    before = _read(database)
    assert all(before[table] for table in (*_DROPPED, "worktrees", "bot_code_copies"))

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert connection.execute(
            "SELECT sql FROM sqlite_schema WHERE name='bot_code_copies'"
        ).fetchone() == (storage.BOT_CODE_SCHEMAS["bot_code_copies"],)
        assert connection.execute(
            "SELECT sql FROM sqlite_schema WHERE name='worktrees'"
        ).fetchone() == (storage.WORKTREE_SCHEMA_V46,)
        assert connection.execute(
            "SELECT worktree_id,name,origin,owner_session,purpose,pinned FROM worktrees "
            "ORDER BY worktree_id"
        ).fetchall() == [
            (_id(1), _id(1), "ui", None, "", 0),
            (_id(2), _id(2), "ui", None, "", 0),
            (_id(3), _id(3), "bot", None, "", 0),
        ]
        assert _every_row(connection) == _after_step_52(
            _after_step_50(_after_step_49(_after_step_48(_after_step_46(before))))
        )
    (backup,) = tmp_path.glob("app.sqlite3.v45-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (45,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_a_v45_build_refuses_v46_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v45 build and the v45 backup: that build refuses the v46 store, by its
    header, before SQLite opens it, and leaves it unchanged; the backup put back in the store's
    place opens under it with every row, the three dropped tables included, and no projects."""
    database = _v45_store(tmp_path, populated=True)
    before = _read(database)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v45-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v45 build reached SQLite for v46")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V45_BUILD):
            pytest.fail("The v46 store was admitted under v45")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V45_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (45,)
        assert not connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE name='projects'"
        ).fetchall()
        assert _every_row(connection) == before


@pytest.mark.parametrize(
    "boundary",
    [
        "ALTER TABLE worktrees RENAME",
        "INSERT INTO worktrees (",
        "DROP TABLE task_flows",
        "CREATE TABLE projects (",
        "COMMIT",
    ],
)
def test_an_interrupted_migration_leaves_v45_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, boundary: str
) -> None:
    database = _v45_store(tmp_path, populated=True)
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
    (backup,) = tmp_path.glob("app.sqlite3.v45-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (45,)
    assert not list(tmp_path.glob(".viki-migration-*"))
    AppState(tmp_path / "state.json", Prefs())  # the next open migrates cleanly
    assert _read(database) == _after_step_52(
        _after_step_50(_after_step_49(_after_step_48(_after_step_46(rows))))
    )


def test_the_step_compares_the_worktree_count_it_copied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With the copy dropped, the only thing standing between a silently emptied worktree list
    and a store that reads `ok` is the step's own count: the counts every step takes do not
    cover worktrees."""
    database = _v45_store(tmp_path, populated=True)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if sql.startswith("INSERT INTO worktrees ("):
                return super().execute("SELECT 1")  # the copy the step believed it made
            return super().execute(sql, parameters)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError) as failure:
            AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "corrupt"
    assert database.read_bytes() == before


@pytest.mark.parametrize(
    "changes",
    [
        pytest.param({"name": ""}, id="name_empty"),
        pytest.param({"name": "x" * 65}, id="name_long"),
        pytest.param({"name": "Fix"}, id="name_upper"),
        pytest.param({"name": ".fix"}, id="name_dot_first"),
        pytest.param({"name": "fix it"}, id="name_space"),
        pytest.param({"name": "fix/it"}, id="name_slash"),
        pytest.param({"name": "caf\u00e9"}, id="name_non_ascii"),
        pytest.param({"origin": "window"}, id="origin_unknown"),
        pytest.param({"owner_session": None}, id="cli_needs_owner"),
        pytest.param({"origin": "ui"}, id="only_cli_has_owner"),
        pytest.param({"owner_session": "short"}, id="owner_short"),
        pytest.param({"purpose": "x" * 201}, id="purpose_long"),
        pytest.param({"pinned": 2}, id="pinned_two"),
        pytest.param({"pinned": -1}, id="pinned_negative"),
    ],
)
def test_worktree_checks_refuse_bad_rows(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "worktrees", _v46_row(**changes))
        _insert(connection, "worktrees", _v46_row())


def test_worktree_checks_admit_their_bounds(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        for number, changes in enumerate(
            (
                {"name": "a"},
                {"name": "x" * 64, "purpose": "p" * 200, "pinned": 1},
                {"name": "v1.2_fix-3"},
                {"name": "fix.", "origin": "ui", "owner_session": None},
                {"name": "bot-copy", "origin": "bot", "owner_session": None},
                {"name": "adopted", "origin": "adopted", "owner_session": None},
            ),
            start=1,
        ):
            _insert(connection, "worktrees", _v46_row(number, **changes))
        assert connection.execute("SELECT count(*) FROM worktrees").fetchone() == (6,)


def test_a_name_is_unique_per_folder(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(connection, "worktrees", _v46_row(1, name="fix"))
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "worktrees", _v46_row(2, name="fix"))
        _insert(connection, "worktrees", _v46_row(2, name="fix", workspace_id=OTHER))


@pytest.mark.parametrize(
    "changes",
    [
        pytest.param({"workspace_id": "short"}, id="workspace_short"),
        pytest.param({"slug": ""}, id="slug_empty"),
        pytest.param({"slug": "x" * 33}, id="slug_long"),
        pytest.param({"slug": "Viki"}, id="slug_upper"),
        pytest.param({"slug": "viki_agent"}, id="slug_underscore"),
        pytest.param({"slug": "viki.agent"}, id="slug_dot"),
        pytest.param({"created_at": _STAMP[:-1]}, id="created_at_short"),
    ],
)
def test_project_checks_refuse_bad_rows(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "projects", _project(**changes))
        _insert(connection, "projects", _project())


def test_a_slug_names_one_project_and_a_folder_has_one_slug(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(connection, "projects", _project(slug="x" * 32))
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "projects", _project(workspace_id=OTHER, slug="x" * 32))
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "projects", _project(slug="other"))
        _insert(connection, "projects", _project(workspace_id=OTHER, slug="a-2"))


def test_removing_a_registration_deletes_its_project_row(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    for workspace_id, slug in ((SID, "one"), (OTHER, "two")):
        store.update_workspace(workspace_id, lambda current, rows, w=workspace_id: _workspace(w))
        with store._connection(write=True) as connection:
            _insert(connection, "projects", _project(workspace_id=workspace_id, slug=slug))
    assert store.update_workspace(SID, lambda current, rows: None) is None
    with store._connection() as connection:
        assert connection.execute("SELECT workspace_id,slug FROM projects").fetchall() == [
            (OTHER, "two")
        ]


def _details(store: storage.SessionStore) -> list[tuple[Any, ...]]:
    with store._connection() as connection:
        return connection.execute(
            "SELECT worktree_id,name,origin,owner_session,purpose,pinned FROM worktrees "
            "ORDER BY worktree_id"
        ).fetchall()


def test_insert_worktree_records_its_detail(tmp_path: Path) -> None:
    """None is a window's tree, named by its id; a chat's tree carries what it was given."""
    store = AppState(tmp_path / "state.json", Prefs()).store
    store.insert_worktree(_worktree(1, "creating"), limit=8)
    store.insert_worktree(
        _worktree(2, "creating"),
        limit=8,
        detail={
            "name": "fix-login",
            "origin": "cli",
            "owner_session": OTHER,
            "purpose": "Fix the login redirect",
            "pinned": True,
        },
    )
    assert _details(store) == [
        (_id(1), _id(1), "ui", None, "", 0),
        (_id(2), "fix-login", "cli", OTHER, "Fix the login redirect", 1),
    ]
    assert store.get_worktree(_id(2)) == _worktree(2, "creating")


def test_insert_worktree_refuses_a_name_its_folder_ever_held(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    detail: storage.WorktreeDetailRow = {
        "name": "fix",
        "origin": "cli",
        "owner_session": OTHER,
        "purpose": "",
        "pinned": False,
    }
    store.insert_worktree(_worktree(1, "creating"), limit=8, detail=detail)
    with store._connection(write=True) as connection:
        connection.execute("UPDATE worktrees SET state='removed' WHERE worktree_id=?", (_id(1),))
    with pytest.raises(storage.StateError) as failure:
        store.insert_worktree(_worktree(2, "creating"), limit=8, detail=detail)
    assert failure.value.code == "name_taken"
    assert store.get_worktree(_id(2)) is None
    # Another folder may use the name.
    store.insert_worktree(_worktree(2, "creating", workspace_id=OTHER), limit=8, detail=detail)
    assert store.get_worktree(_id(2)) is not None


@pytest.mark.parametrize(
    "detail",
    [
        pytest.param({"name": "fix", "origin": "cli", "owner_session": OTHER}, id="keys"),
        pytest.param(
            {"name": "fix", "origin": "cli", "owner_session": None, "purpose": "", "pinned": False},
            id="cli_without_owner",
        ),
        pytest.param(
            {"name": "Fix", "origin": "ui", "owner_session": None, "purpose": "", "pinned": False},
            id="bad_name",
        ),
    ],
)
def test_insert_worktree_refuses_a_bad_detail(tmp_path: Path, detail: dict[str, Any]) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    with pytest.raises(storage.StateError) as failure:
        store.insert_worktree(_worktree(1, "creating"), limit=8, detail=detail)  # type: ignore[arg-type]
    assert failure.value.code == "invalid_input"
    assert store.get_worktree(_id(1)) is None


def test_caps_count_neither_removed_nor_adopted_rows(tmp_path: Path) -> None:
    """insert_worktree, revive_worktree and insert_bot_copy share one cap: rows not `removed`
    that the app made. An adopted tree takes no place."""
    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection(write=True) as connection:
        _insert(connection, "workspaces", _workspace(SID, kind="code"))
        _insert(connection, "workspaces", _workspace(OTHER))
        _insert(
            connection,
            "bots",
            {
                "bot_id": _BOT,
                "profile_id": _id(20),
                "workspace_id": OTHER,
                "chat_session_id": _id(21),
                "request_hash": "a" * 64,
                "state_revision": 1,
                "created_at": _STAMP,
                "updated_at": _STAMP,
            },
        )
        connection.execute("INSERT INTO bot_code_folders VALUES (?,?,?)", (_BOT, SID, _STAMP))
        _insert(connection, "worktrees", _v46_row(1, origin="adopted", owner_session=None))
        _insert(connection, "worktrees", _v46_row(2, state="removed"))
    store.insert_worktree(_worktree(3, "creating"), limit=1)
    with pytest.raises(storage.StateError) as full:
        store.insert_worktree(_worktree(4, "creating"), limit=1)
    assert full.value.code == "capacity"
    store.revive_worktree(_id(2), _STAMP, limit=2)
    with pytest.raises(storage.StateError) as revived_full:
        store.insert_worktree(_worktree(4, "creating"), limit=2)
    assert revived_full.value.code == "capacity"
    store.insert_bot_copy(
        _worktree(4, "creating"),
        {
            "worktree_id": _id(4),
            "workspace_id": SID,
            "bot_id": _BOT,
            "session_id": _id(22),
            "thread_id": None,
            "state": "bound",
            "created_at": _STAMP,
        },
        limit=3,
    )
    assert _details(store)[2:] == [
        (_id(3), _id(3), "ui", None, "", 0),
        (_id(4), _id(4), "bot", None, "", 0),
    ]
