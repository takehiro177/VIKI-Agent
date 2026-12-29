"""Schema step 55: the saved actions table (`decision_saved_actions`), one row per idea the owner
saved as an action, codes and stamps only. A build through 54 refuses the store by its header."""

from __future__ import annotations

import contextlib
import hashlib
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _SCOPE,
    _STAMP,
    OTHER,
    SID,
    _after_provider_sessions,
    _downgrade_handovers,
    _upgrade_stopping_at,
)
from tests.persistence.test_storage_schema46 import _id
from tests.persistence.test_storage_schema50 import _every_row, _read
from tests.persistence.test_storage_schema51 import _ITEM
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v54 build recognises: its header check refuses any other before SQLite opens.
_V54_BUILD = tuple(range(1, 55))
SCOPE = _id(4000)
_DDL = """CREATE TABLE decision_saved_actions (
    name TEXT PRIMARY KEY NOT NULL CHECK(length(name) BETWEEN 8 AND 32 AND name GLOB 'act_my_*'
        AND name NOT GLOB '*[^a-z_]*' AND name NOT GLOB '*__*' AND name NOT GLOB '*_'),
    scope TEXT NOT NULL CHECK(length(scope) = 36 AND scope NOT GLOB '*[^0-9a-f-]*'
        AND length(replace(scope,'-','')) = 32 AND substr(scope,9,1) = '-'
        AND substr(scope,14,1) = '-' AND substr(scope,19,1) = '-' AND substr(scope,24,1) = '-'),
    proposal_id TEXT NOT NULL UNIQUE CHECK(length(proposal_id) = 36
        AND proposal_id NOT GLOB '*[^0-9a-f-]*' AND length(replace(proposal_id,'-','')) = 32
        AND substr(proposal_id,9,1) = '-' AND substr(proposal_id,14,1) = '-'
        AND substr(proposal_id,19,1) = '-' AND substr(proposal_id,24,1) = '-'),
    shape TEXT NOT NULL CHECK(length(shape) = 64 AND shape NOT GLOB '*[^0-9a-f]*'),
    line_kind TEXT NOT NULL CHECK(line_kind IN
        ('chat','terminal','limit','card','pull','worktree','check','task')),
    flag TEXT NOT NULL CHECK(length(flag) BETWEEN 1 AND 24 AND flag NOT GLOB '*[^a-z_]*'),
    steps TEXT NOT NULL CHECK(steps IN
        ('open','draft','plan','open draft','open plan','draft plan','open draft plan')),
    draft TEXT CHECK(draft IS NULL OR draft IN ('carry_on','handoff','step_back','status')),
    state TEXT NOT NULL CHECK(state IN ('shadow','on','retired')),
    by_itself INTEGER NOT NULL CHECK(by_itself IN (0,1)),
    created_at TEXT NOT NULL CHECK(length(created_at) = 24),
    shadow_until TEXT NOT NULL CHECK(length(shadow_until) = 24),
    updated_at TEXT NOT NULL CHECK(length(updated_at) = 24),
    turned_on_at TEXT CHECK(turned_on_at IS NULL OR length(turned_on_at) = 24),
    retired_at TEXT CHECK(retired_at IS NULL OR length(retired_at) = 24),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 1000000),
    UNIQUE(scope, shape),
    CHECK((draft IS NULL) = (instr(steps,'draft') = 0)),
    CHECK(draft IS NULL OR line_kind = 'chat'),
    CHECK(by_itself = 0 OR instr(steps,'plan') > 0),
    CHECK(state <> 'on' OR turned_on_at IS NOT NULL),
    CHECK((state = 'retired') = (retired_at IS NOT NULL))
) STRICT"""
_INSERT = f"INSERT INTO decision_saved_actions VALUES ({','.join('?' * 16)})"
_SHAPE = hashlib.sha256(b"saved shape").hexdigest()
# Each id below breaks exactly one of the five id checks, so each check is pinned on its own.
_BAD_IDS = {
    "length": "00000000-0000-4000-8000-0000000040-00",
    "upper-case": "00000000-0000-4000-8000-00000000400A",
    "not-hex": "00000000-0000-4000-8000-00000000400g",
    "five-dashes": "00000000-0000-4000-8000-00000000-000",
    "dash-9": "0000000-00000-4000-8000-000000004000",
    "dash-14": "00000000-000-04000-8000-000000004000",
    "dash-19": "00000000-0000-400-08000-000000004000",
    "dash-24": "00000000-0000-4000-800-0000000004000",
}


def _row(**changes: Any) -> tuple[Any, ...]:
    """A valid row in column order, `saved_actions.SavedRow`'s, with `changes` applied."""
    row = {
        "name": "act_my_chat_failed",
        "scope": SCOPE,
        "proposal_id": _id(4100),
        "shape": _SHAPE,
        "line_kind": "chat",
        "flag": "failed",
        "steps": "open draft plan",
        "draft": "carry_on",
        "state": "shadow",
        "by_itself": 1,
        "created_at": _STAMP,
        "shadow_until": _STAMP,
        "updated_at": _STAMP,
        "turned_on_at": None,
        "retired_at": None,
        "revision": 1,
    }
    assert set(changes) <= set(row)
    return tuple({**row, **changes}.values())


def _v54_store(tmp_path: Path) -> Path:
    """A populated v54 store with an action's item row and no later tables."""
    state = AppState(tmp_path / "state.json", Prefs())
    state.store.create_provider_session(
        "codex", SID, _SCOPE, "gpt-example", _STAMP, effort="high", mode="full_access"
    )
    state.store.bind_provider_thread("codex", SID, OTHER)
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_handovers(connection)
        connection.execute("DROP TABLE card_approvals")
        connection.execute("DROP TABLE decision_saved_actions")
        # The old write identity is still stored, though the current API no longer sets it.
        connection.execute(
            "UPDATE codex_sessions SET vault_write_identity=? WHERE session_id=?", ("b" * 64, SID)
        )
        assert connection.execute("SELECT vault_write_identity FROM codex_sessions").fetchone() == (
            "b" * 64,
        )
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
        connection.execute("PRAGMA user_version=54")
        connection.commit()
        state.store._validate(connection, (54,))
    return state.database_path


def test_fresh_store_has_step_55_saved_actions(tmp_path: Path) -> None:
    assert storage.SCHEMA_VERSION == 61 and storage.DECISION_SAVED_SCHEMA_STEP == 55
    assert storage.CODEX_VAULT_ACCESS_SCHEMA_STEP == 53
    assert storage.CODEX_VAULT_ACCESS_SCHEMA_STEP in storage._RECOGNISED_VERSIONS
    assert storage.BOT_TAINT_ORIGIN_SCHEMA_STEP == 54
    assert storage.BOT_TAINT_ORIGIN_SCHEMA_STEP in storage._RECOGNISED_VERSIONS
    assert storage.DECISION_SAVED_SCHEMAS == {"decision_saved_actions": _DDL}
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        rows = connection.execute(
            "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='decision_saved_actions' "
            "ORDER BY type,name"
        ).fetchall()
        assert connection.execute("SELECT count(*) FROM decision_saved_actions").fetchone() == (0,)
    # The autoindexes of the primary key, proposal_id and (scope, shape), and the table.
    assert rows == [
        ("index", "sqlite_autoindex_decision_saved_actions_1", None),
        ("index", "sqlite_autoindex_decision_saved_actions_2", None),
        ("index", "sqlite_autoindex_decision_saved_actions_3", None),
        ("table", "decision_saved_actions", _DDL),
    ]


def test_v54_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 55 adds the empty table beside a v54 backup that validates; every row stays."""
    database = _v54_store(tmp_path)
    before = _read(database)
    assert [row[2] for row in before["decision_items"]] == ["act_chat_left_unopened"]
    assert "decision_saved_actions" not in before

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (61,)
        assert _every_row(connection) == {
            **_after_provider_sessions(before),
            "decision_saved_actions": [],
            "card_send_backs": [],
            "card_approvals": [],
            "handovers": [],
            "chat_parts": [],
        }
    (backup,) = tmp_path.glob("app.sqlite3.v54-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (54,))
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert saved.execute("PRAGMA user_version").fetchone() == (54,)
        assert _every_row(saved) == before


def test_a_v54_build_refuses_v55_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v54 build and the v54 backup: that build refuses the v55 store by its
    header, before SQLite opens it, and leaves it unchanged; the backup opens under it."""
    store = AppState(tmp_path / "state.json", Prefs()).store
    database = _v54_store(tmp_path)
    before = _read(database)
    _upgrade_stopping_at(tmp_path, monkeypatch, 55)
    (backup,) = tmp_path.glob("app.sqlite3.v54-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v54 build reached SQLite for v55")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V54_BUILD):
            pytest.fail("The v55 store was admitted under v54")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V54_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (54,)
        assert _every_row(connection) == before


@pytest.mark.parametrize(
    "changes",
    [
        pytest.param({"name": "act_my_"}, id="name-short"),
        pytest.param({"name": "act_my_" + "a" * 26}, id="name-long"),
        pytest.param({"name": "act_chat_failed"}, id="name-not-saved"),
        pytest.param({"name": "act_my_Chat"}, id="name-upper-case"),
        pytest.param({"name": "act_my_chat1"}, id="name-digit"),
        pytest.param({"name": "act_my_chat__failed"}, id="name-double-underscore"),
        pytest.param({"name": "act_my_chat_"}, id="name-trailing-underscore"),
        pytest.param({"name": b"act_my_chat_failed"}, id="name-blob"),
        pytest.param({"name": None}, id="name-null"),
        *(
            pytest.param({column: value}, id=f"{column}-{label}")
            for column in ("scope", "proposal_id")
            for label, value in _BAD_IDS.items()
        ),
        pytest.param({"scope": None}, id="scope-null"),
        pytest.param({"proposal_id": None}, id="proposal-null"),
        pytest.param({"shape": _SHAPE[:63]}, id="shape-short"),
        pytest.param({"shape": _SHAPE.upper()}, id="shape-upper-case"),
        pytest.param({"shape": "g" * 64}, id="shape-not-hex"),
        pytest.param({"line_kind": "chats"}, id="line-kind"),
        pytest.param({"flag": ""}, id="flag-empty"),
        pytest.param({"flag": "a" * 25}, id="flag-long"),
        pytest.param({"flag": "Failed"}, id="flag-upper-case"),
        pytest.param({"steps": "plan open"}, id="steps-order"),
        pytest.param({"steps": ""}, id="steps-empty"),
        pytest.param({"draft": "carry"}, id="draft-unknown"),
        pytest.param({"steps": "open plan"}, id="draft-without-step"),
        pytest.param({"draft": None}, id="draft-step-without-draft"),
        pytest.param({"line_kind": "terminal", "flag": "failed"}, id="draft-off-chat"),
        pytest.param({"state": "active"}, id="state"),
        pytest.param({"by_itself": 2}, id="by-itself-two"),
        pytest.param({"by_itself": "yes"}, id="by-itself-text"),
        pytest.param({"steps": "open draft", "by_itself": 1}, id="by-itself-without-plan"),
        *(
            pytest.param({name: value}, id=f"{name}-{label}")
            for name in ("created_at", "shadow_until", "updated_at")
            for label, value in (("short", "2026"), ("null", None))
        ),
        pytest.param({"state": "on", "turned_on_at": "2026"}, id="turned-on-at"),
        pytest.param({"state": "retired", "retired_at": "2026"}, id="retired-at"),
        pytest.param({"state": "on"}, id="on-without-stamp"),
        pytest.param({"state": "retired"}, id="retired-without-stamp"),
        pytest.param({"retired_at": _STAMP}, id="stamp-without-retired"),
        pytest.param({"revision": 0}, id="revision-zero"),
        pytest.param({"revision": 1_000_001}, id="revision-high"),
        pytest.param({"revision": "one"}, id="revision-text"),
    ],
)
def test_the_table_checks_refuse_bad_values(tmp_path: Path, changes: dict[str, Any]) -> None:
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(_INSERT, _row(**changes))
        connection.execute(_INSERT, _row())


def test_the_table_takes_every_edge_and_keeps_names_offers_and_shapes_unique(
    tmp_path: Path,
) -> None:
    accepted = [
        _row(),
        _row(name="act_my_a", proposal_id=_id(4101), shape="0" * 64),
        _row(name="act_my_" + "a" * 25, proposal_id=_id(4102), shape="1" * 64),
        _row(
            name="act_my_check_failed",
            proposal_id=_id(4103),
            shape="2" * 64,
            line_kind="check",
            steps="open",
            draft=None,
            by_itself=0,
            state="on",
            turned_on_at=_STAMP,
            revision=1_000_000,
        ),
        _row(
            name="act_my_worktree_behind",
            proposal_id=_id(4104),
            shape="3" * 64,
            line_kind="worktree",
            flag="a" * 24,
            steps="plan",
            draft=None,
            state="retired",
            retired_at=_STAMP,
        ),
        _row(name="act_my_other_scope", scope=_id(4001), proposal_id=_id(4105)),
    ]
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        connection.executemany(_INSERT, accepted)
        for duplicate in (
            _row(proposal_id=_id(4106), shape="4" * 64),  # the name again
            _row(name="act_my_offer_again", shape="4" * 64),  # the offer again
            _row(name="act_my_shape_again", proposal_id=_id(4106)),  # the scope's shape again
        ):
            with pytest.raises(sqlite3.IntegrityError):
                connection.execute(_INSERT, duplicate)
        rows = connection.execute("SELECT * FROM decision_saved_actions ORDER BY name").fetchall()
    assert sorted(rows) == sorted(accepted)
