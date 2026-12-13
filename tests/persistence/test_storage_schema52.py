"""Schema step 52 binds Codex sessions before a CLI process can create their threads."""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import _SCOPE, _STAMP, OTHER, SID, _downgrade_codex_sessions
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.state import AppState, Prefs


def test_step_52_preserves_claude_sessions_and_fences_v51_readers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = AppState(tmp_path / "state.json", Prefs())
    state.remember(SID, mode="plan", effort="high", model="preserved-claude-model")
    database = state.database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        _downgrade_codex_sessions(connection)
        connection.execute("PRAGMA user_version=51")
        connection.commit()
        state.store._validate(connection, (51,))
    before = _read(database)

    migrated = AppState(tmp_path / "state.json", Prefs())
    store = migrated.store
    assert storage.CODEX_SESSIONS_SCHEMA_STEP == storage.SCHEMA_VERSION == 52
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert _every_row(connection) == {**before, "codex_sessions": []}
    assert migrated.prefs(SID) == Prefs(mode="plan", effort="high", model="preserved-claude-model")
    assert store.codex_session(SID) is None
    store.create_codex_session(OTHER, _SCOPE, "gpt-example", _STAMP)
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v51 build reached SQLite for v52")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=(51,)):
            pytest.fail("The v52 store was admitted under v51")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    (backup,) = tmp_path.glob("app.sqlite3.v51-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (51,))
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before
