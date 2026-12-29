"""Format 61 keeps each chat with its agent and scopes native thread ids to that agent."""

from __future__ import annotations

import contextlib
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _OTHER_SCOPE,
    _SCOPE,
    _STAMP,
    OTHER,
    SID,
    _downgrade_provider_sessions,
)
from tests.persistence.test_storage_schema50 import _every_row, _read
from viki_agent import storage
from viki_agent.conversations.chat_parts import _alone
from viki_agent.state import AppState, Prefs

_V60_BUILD = tuple(range(1, 61))


def _v60_store(tmp_path: Path) -> Path:
    state = AppState(tmp_path / "state.json", Prefs())
    store = state.store
    store.create_provider_session(
        "codex", SID, _SCOPE, "gpt-example", _STAMP, effort="high", mode="ask"
    )
    store.bind_provider_thread("codex", SID, "thread-1", app_tools=True)
    store.create_provider_session("codex", OTHER, _OTHER_SCOPE, None, _STAMP, mode="full_access")
    with contextlib.closing(sqlite3.connect(state.database_path)) as old:
        _downgrade_provider_sessions(old)
        old.execute(
            "UPDATE codex_sessions SET vault_write_identity=? WHERE session_id=?", ("b" * 64, SID)
        )
        old.execute("UPDATE codex_sessions SET rooted=1 WHERE session_id=?", (OTHER,))
        old.execute("PRAGMA user_version=60")
        old.commit()
        store._validate(old, (60,))
    return state.database_path


def test_a_format_60_store_keeps_every_codex_chat_and_leaves_a_checked_backup(
    tmp_path: Path,
) -> None:
    database = _v60_store(tmp_path)
    before = _read(database)
    assert before["codex_sessions"] == [
        (SID, _SCOPE, 0, _STAMP, "thread-1", "b" * 64, 1),
        (OTHER, _OTHER_SCOPE, 1, _STAMP, None, None, 0),
    ]
    store = AppState(tmp_path / "state.json", Prefs()).store
    fresh = AppState(tmp_path / "fresh" / "state.json", Prefs()).store
    assert storage.SCHEMA_VERSION == storage.PROVIDER_SESSIONS_SCHEMA_STEP == 61
    schema = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"
    with store._connection() as current, fresh._connection() as empty:
        assert current.execute("PRAGMA user_version").fetchone() == (61,)
        assert current.execute(schema).fetchall() == empty.execute(schema).fetchall()
        expected = before.copy()
        del expected["codex_sessions"]
        expected["provider_sessions"] = [
            (SID, "codex", _SCOPE, 0, _STAMP, "thread-1", 1),
            (OTHER, "codex", _OTHER_SCOPE, 1, _STAMP, None, 0),
        ]
        assert _every_row(current) == expected
    assert store.get(SID) == {"model": "gpt-example", "mode": "ask", "effort": "codex:high"}
    assert store.provider_of(SID) == store.provider_of(OTHER) == "codex"

    (backup,) = tmp_path.glob("app.sqlite3.v*-backup-*.sqlite3")
    assert backup.name.startswith("app.sqlite3.v60-backup-")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (60,))
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before
    upgraded = database.read_bytes()
    with pytest.raises(storage.StateError) as failure, store._connection(versions=_V60_BUILD):
        pytest.fail("A v60 build opened the upgraded store")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded
    shutil.copyfile(backup, database)
    with store._connection(versions=_V60_BUILD) as restored:
        assert restored.execute("PRAGMA user_version").fetchone() == (60,)
        assert _every_row(restored) == before


@pytest.mark.parametrize("fault", ["interruption", "miscount"])
def test_a_step_that_fails_or_miscounts_leaves_format_60_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    database = _v60_store(tmp_path)
    before = database.read_bytes()
    connect = sqlite3.connect
    injected = False

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            nonlocal injected
            cursor = super().execute(sql, parameters)
            if sql == "DROP TABLE codex_sessions":
                injected = True
                if fault == "interruption":
                    raise sqlite3.OperationalError("synthetic interrupted migration")
                super().execute("DELETE FROM provider_sessions WHERE session_id=?", (OTHER,))
            return cursor

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Connection, **kw))
        with pytest.raises(storage.StateError) as failure:
            AppState(tmp_path / "state.json", Prefs())
    assert injected
    assert failure.value.code == ("corrupt" if fault == "miscount" else "unavailable")
    assert database.read_bytes() == before
    store = AppState(tmp_path / "state.json", Prefs()).store
    assert store.provider_of(SID) == store.provider_of(OTHER) == "codex"


def test_the_table_refuses_a_bad_row(tmp_path: Path) -> None:
    _v60_store(tmp_path)
    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection(write=True) as db:
        with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
            db.execute("UPDATE provider_sessions SET provider='' WHERE session_id=?", (OTHER,))
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
            db.execute(
                "UPDATE provider_sessions SET thread_id='thread-1' WHERE session_id=?", (OTHER,)
            )
        db.execute(
            "UPDATE provider_sessions SET provider='other',thread_id='thread-1' WHERE session_id=?",
            (OTHER,),
        )
    assert store.provider_session(OTHER, "codex") is None
    assert store.reserved_session(OTHER)


def test_update_refuses_a_provider_chat_without_a_profile_binding(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    store.create_provider_session("codex", SID, _SCOPE, "gpt-example", _STAMP, mode="ask")
    before = store.get(SID)
    with pytest.raises(storage.StateError) as failure:
        store.update(SID, lambda _row: {"mode": "auto", "model": None, "effort": "low"})
    assert failure.value.code == "conflict"
    assert store.get(SID) == before


def test_a_chat_of_an_agent_this_app_does_not_have_is_refused(tmp_path: Path) -> None:
    store = AppState(tmp_path / "state.json", Prefs()).store
    store.create_provider_session("codex", SID, _SCOPE, None, _STAMP, mode="full_access")
    with store._connection(write=True) as db:
        db.execute("UPDATE provider_sessions SET provider='unknown'")
    with pytest.raises(storage.StateError) as failure:
        store.provider_of(SID)
    assert failure.value.code == "corrupt"
    with pytest.raises(storage.StateError) as failure:
        store.session_origin(SID)
    assert failure.value.code == "corrupt"
    with store._connection() as db, pytest.raises(storage.StateError) as failure:
        _alone(db, SID)
    assert failure.value.code == "corrupt"
