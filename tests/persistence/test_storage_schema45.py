"""Schema step 45: one row per run a Bot, a relay member, a Kanban task thread, a routine, a
check or a fix makes against one card."""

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

# The versions a v44 build recognises: its header check refuses any other before SQLite opens.
_V44_BUILD = tuple(range(1, 45))


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012x}"


def _insert(connection: sqlite3.Connection, table: str, row: dict[str, Any]) -> None:
    connection.execute(
        f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
        tuple(row.values()),
    )


def _run(**overrides: Any) -> dict[str, Any]:
    """A valid card_runs row: a live task run with no thread or review key."""
    row = {
        "run_id": _id(1),
        "workspace_id": SID,
        "bot_id": OTHER,
        "session_id": _id(2),
        "thread_id": None,
        "card_key": "a" * 64,
        "ref": "kanban/sample-card.md",
        "kind": "task",
        "review_key": None,
        "state": "live",
        "started_at": _STAMP,
        "ended_at": None,
    }
    return {**row, **overrides}


def _every_row(connection: sqlite3.Connection) -> dict[str, list[Any]]:
    names = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    ).fetchall()
    return {
        name: connection.execute(f"SELECT * FROM {name} ORDER BY 1").fetchall() for (name,) in names
    }


def _v44_store(tmp_path: Path, *, populated: bool = False) -> Path:
    """A v44 store as that build left it: step 44 added no table, so step 45's card_runs is the
    only thing missing. Drop it and roll the header back to reproduce that build's output."""
    state = AppState(tmp_path / "state.json", Prefs())
    if populated:
        state.remember(SID, mode="plan", effort="high", model=None)
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_work_home(connection)
        connection.execute("DROP TABLE card_runs")
        connection.execute("PRAGMA user_version=44")
        connection.commit()
    return state.database_path


def test_fresh_store_has_the_card_run_table(tmp_path: Path) -> None:
    assert storage.SCHEMA_VERSION == 52 and storage.BOT_CARD_RUN_SCHEMA_STEP == 45
    assert storage.WORKTREE_ROOTS_SCHEMA_STEP == 44
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert (
            dict(
                connection.execute(
                    "SELECT name,sql FROM sqlite_schema WHERE type='table' AND name='card_runs'"
                )
            )
            == storage.CARD_RUN_SCHEMAS
        )
        assert (
            dict(
                connection.execute(
                    "SELECT name,sql FROM sqlite_schema "
                    "WHERE type='index' AND tbl_name='card_runs' AND name NOT GLOB 'sqlite_*'"
                )
            )
            == storage.CARD_RUN_INDEXES
        )
        assert connection.execute("SELECT count(*) FROM card_runs").fetchone() == (0,)


def test_v44_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 45 adds the card_runs table and its three indexes, empty, beside a v44 backup that
    validates; every row of every pre-existing table stays as it was."""
    database = _v44_store(tmp_path, populated=True)
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        before = _every_row(source)
    assert before["sessions"]  # the fixture's one row, carried across the upgrade

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert (
            dict(
                connection.execute(
                    "SELECT name,sql FROM sqlite_schema WHERE type='table' AND name='card_runs'"
                )
            )
            == storage.CARD_RUN_SCHEMAS
        )
        assert _every_row(connection) == {
            **_after_step_52(
                _after_step_50(_after_step_49(_after_step_48(_after_step_46(before))))
            ),
            "card_runs": [],
        }
    (backup,) = tmp_path.glob("app.sqlite3.v44-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (44,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_a_v44_build_refuses_v45_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v44 build and the v44 backup: that build refuses the v45 store, by its
    header, before SQLite opens it, and leaves it unchanged; the backup put back in the store's
    place opens under it with every row and no card_runs table."""
    database = _v44_store(tmp_path)
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        before = _every_row(source)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v44-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v44 build reached SQLite for v45")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V44_BUILD):
            pytest.fail("The v45 store was admitted under v44")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V44_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (44,)
        assert not connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE name='card_runs'"
        ).fetchall()
        assert _every_row(connection) == before


def test_an_interrupted_migration_leaves_v44_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _v44_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if sql.startswith("CREATE TABLE card_runs ("):
                raise sqlite3.OperationalError("synthetic interrupted migration")
            return super().execute(sql, parameters)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError):
            AppState(tmp_path / "state.json", Prefs())
    assert database.read_bytes() == before
    (backup,) = tmp_path.glob("app.sqlite3.v44-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (44,)
    assert not list(tmp_path.glob(".viki-migration-*"))
    AppState(tmp_path / "state.json", Prefs())  # the next open migrates cleanly


def test_live_index_caps_one_run_per_card(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(
            connection,
            "card_runs",
            _run(run_id=_id(1), session_id=_id(10), kind="thread", thread_id=_id(90)),
        )
        # A second live run on the same card, even a different kind, is refused.
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "card_runs", _run(run_id=_id(2), session_id=_id(11)))
        # Ending the first frees the card for a new live run.
        connection.execute(
            "UPDATE card_runs SET state='ended', ended_at=? WHERE run_id=?", (_STAMP, _id(1))
        )
        _insert(connection, "card_runs", _run(run_id=_id(2), session_id=_id(11)))
        # A different card, or the same card in a different workspace, is unaffected.
        _insert(connection, "card_runs", _run(run_id=_id(3), session_id=_id(12), card_key="b" * 64))
        _insert(
            connection, "card_runs", _run(run_id=_id(4), session_id=_id(13), workspace_id=OTHER)
        )


def test_review_index_caps_one_check_and_one_fix_per_key(tmp_path: Path) -> None:
    def _reviewed(**overrides: Any) -> dict[str, Any]:
        row = {"card_key": "d" * 64, "review_key": "c" * 64, "state": "ended", "ended_at": _STAMP}
        return _run(**{**row, **overrides})

    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(
            connection, "card_runs", _reviewed(run_id=_id(10), session_id=_id(20), kind="check")
        )
        with pytest.raises(sqlite3.IntegrityError):
            _insert(
                connection, "card_runs", _reviewed(run_id=_id(11), session_id=_id(21), kind="check")
            )
        # A fix shares the key with the check that found the failure: a different kind, so it fits.
        _insert(connection, "card_runs", _reviewed(run_id=_id(12), session_id=_id(22), kind="fix"))
        with pytest.raises(sqlite3.IntegrityError):
            _insert(
                connection, "card_runs", _reviewed(run_id=_id(13), session_id=_id(23), kind="fix")
            )
        # A different review key on the same card is unaffected.
        _insert(
            connection,
            "card_runs",
            _reviewed(run_id=_id(14), session_id=_id(24), kind="check", review_key="e" * 64),
        )


def test_session_id_is_unique_across_cards(tmp_path: Path) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        _insert(connection, "card_runs", _run(run_id=_id(1), session_id=_id(10)))
        with pytest.raises(sqlite3.IntegrityError):
            _insert(
                connection,
                "card_runs",
                _run(run_id=_id(2), session_id=_id(10), card_key="b" * 64),
            )


@pytest.mark.parametrize(
    "changes",
    [
        {"run_id": "short"},
        {"workspace_id": "short"},
        {"bot_id": "short"},
        {"session_id": "short"},
        {"card_key": "a" * 63},
        pytest.param({"card_key": "A" * 64}, id="card_key_case"),
        {"ref": ""},
        {"ref": "x" * 201},
        {"kind": "bogus"},
        {"state": "bogus"},
        {"started_at": _STAMP[:-1]},
        pytest.param({"kind": "thread", "thread_id": None}, id="thread_needs_thread_id"),
        pytest.param({"thread_id": _id(3)}, id="only_thread_names_one"),
        pytest.param({"kind": "check", "review_key": None}, id="check_needs_review_key"),
        pytest.param({"review_key": "b" * 64}, id="only_check_or_fix_names_one"),
        pytest.param({"review_key": "B" * 64, "kind": "check"}, id="review_key_case"),
        pytest.param({"review_key": "b" * 63, "kind": "check"}, id="review_key_short"),
        pytest.param({"state": "ended", "ended_at": None}, id="ended_needs_a_stamp"),
        pytest.param({"ended_at": _STAMP}, id="only_ended_stamps_one"),
        pytest.param({"ended_at": _STAMP[:-1], "state": "ended"}, id="ended_at_short"),
    ],
)
def test_card_run_checks_refuse_bad_rows(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            _insert(connection, "card_runs", _run(**changes))
        _insert(connection, "card_runs", _run())


def test_workspace_removal_deletes_its_card_runs(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    store.update_workspace(SID, lambda current, rows: _workspace(SID))
    store.update_workspace(OTHER, lambda current, rows: _workspace(OTHER))
    with store._connection(write=True) as connection:
        _insert(connection, "card_runs", _run(run_id=_id(1), session_id=_id(10), workspace_id=SID))
        _insert(
            connection,
            "card_runs",
            _run(run_id=_id(2), session_id=_id(11), workspace_id=OTHER, card_key="b" * 64),
        )
    assert store.update_workspace(SID, lambda current, rows: None) is None
    with store._connection() as connection:
        assert connection.execute("SELECT run_id FROM card_runs ORDER BY run_id").fetchall() == [
            (_id(2),)
        ]
