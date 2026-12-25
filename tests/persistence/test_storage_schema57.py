"""Proof migration keeps prior runs as history. It cannot bless a pre-upgrade check."""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import _STAMP, _downgrade_card_proof
from tests.persistence.test_storage_schema45 import _insert, _run
from viki_agent import storage
from viki_agent.state import AppState, Prefs


def _v56_store(tmp_path: Path) -> tuple[Path, dict[str, Any]]:
    """A v56 store with a check that a note once passed, and the card's approval."""
    state = AppState(tmp_path / "state.json", Prefs())
    run = _run(kind="check", state="ended", review_key="e" * 64, ended_at=_STAMP)
    with contextlib.closing(sqlite3.connect(state.database_path)) as old:
        _downgrade_card_proof(old)
        old.execute("PRAGMA user_version=56")
        _insert(old, "card_runs", run)
        old.execute(
            "INSERT INTO card_approvals VALUES (?,?,?)",
            (run["workspace_id"], run["card_key"], _STAMP),
        )
        old.commit()
        state.store._validate(old, (56,))
    return state.database_path, run


def test_step_57_preserves_card_rows_approvals_and_the_verified_56_backup(tmp_path: Path) -> None:
    _database, run = _v56_store(tmp_path)
    approval = (run["workspace_id"], run["card_key"], _STAMP)
    store = AppState(tmp_path / "state.json", Prefs()).store
    assert storage.SCHEMA_VERSION == storage.CARD_PROOF_SCHEMA_STEP == 57
    assert storage.CARD_APPROVAL_SCHEMA_STEP == 56
    with store._connection() as current:
        assert current.execute("SELECT * FROM card_runs").fetchall() == [
            (*run.values(), *(None for _ in storage.CARD_PROOF_COLUMNS))
        ]
        assert current.execute("SELECT count(*) FROM card_send_backs").fetchone() == (0,)
        assert current.execute("SELECT * FROM card_approvals").fetchall() == [approval]
        assert current.execute(
            "SELECT sql FROM sqlite_schema WHERE name='card_runs_review'"
        ).fetchone() == (storage.CARD_RUN_INDEXES["card_runs_review"],)
    with pytest.raises(storage.StateError) as failed, store._connection(versions=(56,)):
        pytest.fail("The previous build accepted the new proof database")
    assert failed.value.code == "incompatible"
    (backup,) = tmp_path.glob("app.sqlite3.v56-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as old:
        store._validate(old, (56,))
        assert old.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert old.execute("SELECT * FROM card_runs").fetchall() == [tuple(run.values())]
        assert old.execute("SELECT * FROM card_approvals").fetchall() == [approval]


@pytest.mark.parametrize("table", ["card_runs", "card_approvals"])
def test_step_57_rolls_back_a_count_mismatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, table: str
) -> None:
    database, _run_row = _v56_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            cursor = super().execute(sql, parameters)
            if sql == storage.CARD_SEND_BACK_SCHEMA:
                super().execute(f"DELETE FROM {table}")
            return cursor

    monkeypatch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
    with pytest.raises(storage.StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "corrupt"
    assert database.read_bytes() == before


@pytest.mark.parametrize(
    "column,value",
    [
        ("proof_key", "f" * 65),
        ("head_oid", "X" * 40),
        ("base_oid", ""),
        ("verdict", "PASS"),
        ("landing_pr", -1),
        ("landing_context", "X" * 64),
        ("landing_at", "bad"),
        ("completion_at", "bad"),
        ("restored_oid", "Z" * 40),
        ("landing_detail", "x" * 161),
        ("revert_head", "X" * 40),
        ("revert_creating", 0),
        ("revert_pr", 0),
        ("interrupted", 2),
        ("owner_stopped", 2),
        ("auto_kind", "request"),
    ],
)
def test_step_57_rejects_invalid_proof_fields(tmp_path: Path, column: str, value: object) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection(write=True) as connection, pytest.raises(sqlite3.IntegrityError):
        _insert(connection, "card_runs", _run(**{column: value}))
