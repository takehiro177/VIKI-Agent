"""Schema step 51: a fence only, no table change. A store at 51 may hold Decision items named for
an action (`act_...`), which a build through 50 reads as corrupt; that build refuses the store by
its header instead."""

from __future__ import annotations

import contextlib
import hashlib
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _STAMP,
    _downgrade_codex_sessions,
    _upgrade_stopping_at,
)
from tests.persistence.test_storage_schema46 import _id
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v50 build recognises: its header check refuses any other before SQLite opens.
_V50_BUILD = tuple(range(1, 51))
SCOPE = _id(4000)
_ITEM = (
    "INSERT INTO decision_items (scope,item_key,candidate,state,level,timing,episode_id,body,"
    "revision,created_at,updated_at) VALUES (?,?,?,'open','badge','now',?,x'7b7d',1,?,?)"
)


def _v50_store(tmp_path: Path) -> Path:
    """A v50 schema with an action item, to test the version fence without changing its rows."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_codex_sessions(connection)
        connection.execute(
            _ITEM,
            (
                SCOPE,
                hashlib.sha256(b"action item").hexdigest(),
                "act_chat_left_unopened",
                _id(1),
                _STAMP,
                _STAMP,
            ),
        )
        connection.execute("PRAGMA user_version=50")
        connection.commit()
        state.store._validate(connection, (50,))
    return state.database_path


def test_the_decision_action_fence_is_step_51() -> None:
    assert storage.DECISION_ACTIONS_SCHEMA_STEP == 51
    assert storage.BOT_LESSON_SCORE_SCHEMA_STEP == 50
    assert storage.DECISION_ACTIONS_SCHEMA_STEP in storage._RECOGNISED_VERSIONS
    assert storage.BOT_LESSON_SCORE_SCHEMA_STEP in storage._RECOGNISED_VERSIONS


def test_v50_store_upgrades_with_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Step 51 moves no row and adds no table, beside a v50 backup that validates."""
    database = _v50_store(tmp_path)
    before = _read(database)
    # A first run stopped at 51 leaves a v51 backup: the store as step 51 made it.
    _upgrade_stopping_at(tmp_path, monkeypatch, 51)
    assert [row[2] for row in before["decision_items"]] == ["act_chat_left_unopened"]

    store = AppState(tmp_path / "state.json", Prefs()).store
    (after_step_51,) = tmp_path.glob("app.sqlite3.v51-backup-*.sqlite3")
    uri = f"{after_step_51.as_uri()}?mode=ro"
    with contextlib.closing(sqlite3.connect(uri, uri=True)) as saved:
        store._validate(saved, (51,))
        assert _every_row(saved) == before
    (backup,) = tmp_path.glob("app.sqlite3.v50-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (50,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert saved.execute("PRAGMA user_version").fetchone() == (50,)
        assert _every_row(saved) == before


def test_a_v50_build_refuses_v51_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v50 build and the v50 backup: that build refuses the v51 store by its
    header, before SQLite opens it, and leaves it unchanged; the backup opens under it."""
    database = _v50_store(tmp_path)
    before = _read(database)
    _upgrade_stopping_at(tmp_path, monkeypatch, 51)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v50-backup-*.sqlite3")
    (after_step_51,) = tmp_path.glob("app.sqlite3.v51-backup-*.sqlite3")
    shutil.copyfile(after_step_51, database)
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v50 build reached SQLite for v51")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V50_BUILD):
            pytest.fail("The v51 store was admitted under v50")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V50_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (50,)
        assert _every_row(connection) == before
