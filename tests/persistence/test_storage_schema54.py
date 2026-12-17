"""Migration keeps old marks restrictive, including for card runs."""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path

import pytest

from tests.persistence.test_storage import _STAMP, OTHER, SID, _downgrade_taint_origin
from viki_agent import storage
from viki_agent.state import AppState, Prefs


def test_step_54_preserves_unknown_marks_and_fences_older_builds(tmp_path: Path) -> None:
    path = tmp_path / "state.json"
    state = AppState(path, Prefs())
    database = state.database_path
    row = (SID, OTHER, SID, "web", _STAMP)
    with contextlib.closing(sqlite3.connect(database)) as old:
        old.execute("DROP TABLE decision_saved_actions")
        _downgrade_taint_origin(old)
        old.execute("INSERT INTO bot_session_taint VALUES (?,?,?,?,?)", row)
        old.execute("PRAGMA user_version=53")
        old.commit()
        state.store._validate(old, (53,))
    store = AppState(path, Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (55,)
        assert connection.execute("SELECT * FROM bot_session_taint").fetchall() == [(*row, 0)]
    with pytest.raises(storage.StateError) as error, store._connection(versions=(53,)):
        pytest.fail("An older build cannot safely use this store")
    assert error.value.code == "incompatible"
    (backup,) = tmp_path.glob("app.sqlite3.v53-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (53,))
        assert saved.execute("SELECT * FROM bot_session_taint").fetchall() == [row]
