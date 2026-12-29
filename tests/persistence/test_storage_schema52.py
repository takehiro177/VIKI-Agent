"""Schema step 52 binds Codex sessions before a CLI process can create their threads."""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _SCOPE,
    _STAMP,
    OTHER,
    SID,
    _downgrade_codex_sessions,
    _downgrade_taint_origin,
)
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
    assert storage.CODEX_SESSIONS_SCHEMA_STEP == 52
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        assert _every_row(connection) == {
            **before,
            "provider_sessions": [],
            "decision_saved_actions": [],
            "card_send_backs": [],
            "card_approvals": [],
            "handovers": [],
            "chat_parts": [],
        }
    assert migrated.prefs(SID) == Prefs(mode="plan", effort="high", model="preserved-claude-model")
    assert store.provider_session(SID, "codex") is None
    store.create_provider_session("codex", OTHER, _SCOPE, "gpt-example", _STAMP, mode="full_access")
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


def test_step_53_preserves_existing_codex_threads_with_edits_off(tmp_path: Path) -> None:
    state = AppState(tmp_path / "state.json", Prefs())
    store = state.store
    store.create_provider_session(
        "codex", SID, _SCOPE, "gpt-example", _STAMP, effort="high", mode="full_access"
    )
    store.bind_provider_thread("codex", SID, OTHER)
    with contextlib.closing(sqlite3.connect(state.database_path)) as old:
        _downgrade_taint_origin(old)
        old.execute("ALTER TABLE codex_sessions DROP COLUMN vault_write_identity")
        old.execute("PRAGMA user_version=52")
        old.commit()
        store._validate(old, (52,))

    upgraded = AppState(tmp_path / "state.json", Prefs()).store
    row = upgraded.provider_session(SID, "codex")
    assert row is not None
    assert row["thread_id"] == OTHER
    with contextlib.closing(sqlite3.connect(state.database_path)) as db:
        assert db.execute("SELECT provider,app_tools FROM provider_sessions").fetchone() == (
            "codex",
            0,
        )
    assert upgraded.provider_preferences("codex", SID) == ("gpt-example", "high")
    assert len(list(tmp_path.glob("app.sqlite3.v52-backup-*.sqlite3"))) == 1
