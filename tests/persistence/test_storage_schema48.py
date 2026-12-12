"""Schema step 48: a worktree may serve one Kanban card (`worktree_cards`), recorded in the same
write as the worktree row and dropped with that row or with either workspace."""

from __future__ import annotations

import contextlib
import shutil
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage import (
    _STAMP,
    OTHER,
    SID,
    _after_step_48,
    _after_step_49,
    _after_step_50,
    _after_step_52,
    _downgrade_card_link,
    _workspace,
)
from tests.persistence.test_storage_schema46 import _id, _worktree
from viki_agent import storage
from viki_agent.state import AppState, Prefs

# The versions a v47 build recognises: its header check refuses any other before SQLite opens.
_V47_BUILD = tuple(range(1, 48))
VAULT = _id(4000)
OTHER_VAULT = _id(4001)
_DDL = """CREATE TABLE worktree_cards (
    worktree_id TEXT PRIMARY KEY NOT NULL CHECK(length(worktree_id) = 36),
    vault_id TEXT NOT NULL CHECK(length(vault_id) = 36),
    card_ref TEXT NOT NULL CHECK(length(card_ref) BETWEEN 1 AND 200),
    card_key TEXT NOT NULL CHECK(length(card_key) = 64 AND card_key NOT GLOB '*[^0-9a-f]*'),
    linked_at TEXT NOT NULL CHECK(length(linked_at) = 24),
    FOREIGN KEY (worktree_id) REFERENCES worktrees(worktree_id),
    FOREIGN KEY (vault_id) REFERENCES workspaces(workspace_id)
) STRICT"""


def _card(ref: str = "kanban/Fix login loop.md", vault_id: Any = VAULT, **changes: Any) -> Any:
    return {"vault_id": vault_id, "card_ref": ref, "card_key": "b" * 64, **changes}


def _named(name: str) -> storage.WorktreeDetailRow:
    return {"name": name, "origin": "cli", "owner_session": OTHER, "purpose": "", "pinned": False}


def _every_row(connection: sqlite3.Connection) -> dict[str, list[Any]]:
    names = connection.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    ).fetchall()
    return {
        name: connection.execute(f"SELECT * FROM {name} ORDER BY 1").fetchall() for (name,) in names
    }


def _links(store: storage.SessionStore) -> list[tuple[Any, ...]]:
    with store._connection() as connection:
        return connection.execute("SELECT * FROM worktree_cards ORDER BY worktree_id").fetchall()


def _worktree_ids(store: storage.SessionStore) -> list[str]:
    with store._connection() as connection:
        return [row[0] for row in connection.execute("SELECT worktree_id FROM worktrees")]


def _store(tmp_path: Path) -> storage.SessionStore:
    """A store with the vault VAULT, a second vault and two code folders, SID and OTHER."""
    store = AppState(tmp_path / "state.json", Prefs()).store
    for workspace_id, kind in ((VAULT, "vault"), (OTHER_VAULT, "vault"), (SID, "code")):
        store.update_workspace(
            workspace_id, lambda current, rows, w=workspace_id, k=kind: _workspace(w, kind=k)
        )
    store.update_workspace(OTHER, lambda current, rows: _workspace(OTHER, kind="code"))
    return store


def _v47_store(tmp_path: Path, *, populated: bool = False) -> Path:
    """A v47 store as that build left it: no worktree_cards."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        _downgrade_card_link(connection)
        connection.execute("PRAGMA user_version=47")
        if populated:
            for workspace_id, kind in ((VAULT, "vault"), (SID, "code")):
                row = _workspace(workspace_id, kind=kind)
                connection.execute(
                    f"INSERT INTO workspaces ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
                    tuple(row.values()),
                )
            for number, state_name in ((1, "ready"), (2, "removed")):
                row = {**_worktree(number, state_name), **_named(f"fix-{number}")}
                connection.execute(
                    f"INSERT INTO worktrees ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
                    tuple(row.values()),
                )
        connection.commit()
        state.store._validate(connection, (47,))
    return state.database_path


def _read(database: Path) -> dict[str, list[Any]]:
    with contextlib.closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        return _every_row(source)


def test_fresh_store_is_48(tmp_path: Path) -> None:
    assert storage.SCHEMA_VERSION == 52 and storage.CARD_LINK_SCHEMA_STEP == 48
    assert storage.SETUP_SCHEMA_STEP == 47
    assert storage.CARD_LINK_SCHEMAS == {"worktree_cards": _DDL}
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        rows = connection.execute(
            "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='worktree_cards' "
            "ORDER BY type,name"
        ).fetchall()
        assert connection.execute("SELECT count(*) FROM worktree_cards").fetchone() == (0,)
    # The primary key's autoindex and the table, no other index.
    assert rows == [
        ("index", "sqlite_autoindex_worktree_cards_1", None),
        ("table", "worktree_cards", _DDL),
    ]


def test_v47_store_upgrades_with_backup(tmp_path: Path) -> None:
    """Step 48 adds the empty table beside a v47 backup that validates; every other row stays."""
    database = _v47_store(tmp_path, populated=True)
    before = _read(database)
    assert len(before["worktrees"]) == 2 and "worktree_cards" not in before

    store = AppState(tmp_path / "state.json", Prefs()).store
    with store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (52,)
        assert _every_row(connection) == _after_step_52(
            _after_step_50(_after_step_49(_after_step_48(before)))
        )
    assert store.worktree_cards([_id(1), _id(2)]) == {}
    (backup,) = tmp_path.glob("app.sqlite3.v47-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(f"{backup.as_uri()}?mode=ro", uri=True)) as saved:
        store._validate(saved, (47,))  # the store's own check, at the version it names
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert _every_row(saved) == before


def test_a_v47_build_refuses_v48_and_restores_from_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Rollback is the v47 build and the v47 backup: that build refuses the v48 store by its
    header, before SQLite opens it, and leaves it unchanged; the backup opens under it."""
    database = _v47_store(tmp_path, populated=True)
    before = _read(database)
    store = AppState(tmp_path / "state.json", Prefs()).store
    (backup,) = tmp_path.glob("app.sqlite3.v47-backup-*.sqlite3")
    upgraded = database.read_bytes()

    def refuse(*_args: Any, **_kwargs: Any) -> sqlite3.Connection:
        pytest.fail("The v47 build reached SQLite for v48")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", refuse)
        with pytest.raises(storage.StateError) as failure, store._connection(versions=_V47_BUILD):
            pytest.fail("The v48 store was admitted under v47")
    assert failure.value.code == "incompatible"
    assert database.read_bytes() == upgraded

    shutil.copyfile(backup, database)
    with store._connection(versions=_V47_BUILD) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (47,)
        assert _every_row(connection) == before


@pytest.mark.parametrize(
    "boundary",
    [
        pytest.param("CREATE TABLE worktree_cards", id="create"),
        pytest.param("COMMIT", id="commit"),
    ],
)
def test_an_interrupted_migration_leaves_v47_untouched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, boundary: str
) -> None:
    database = _v47_store(tmp_path, populated=True)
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
    (backup,) = tmp_path.glob("app.sqlite3.v47-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (47,)
    assert not list(tmp_path.glob(".viki-migration-*"))
    AppState(tmp_path / "state.json", Prefs())  # the next open migrates cleanly
    assert _read(database) == _after_step_52(_after_step_50(_after_step_49(_after_step_48(rows))))


@pytest.mark.parametrize(
    ("column", "value"),
    [
        pytest.param("worktree_id", "short", id="worktree-id"),
        pytest.param("vault_id", "short", id="vault-id"),
        pytest.param("card_ref", "", id="ref-empty"),
        pytest.param("card_ref", "k" * 201, id="ref-long"),
        pytest.param("card_key", "B" * 64, id="key-upper"),
        pytest.param("card_key", "b" * 63, id="key-short"),
        pytest.param("card_key", "g" * 64, id="key-not-hex"),
        pytest.param("linked_at", "2026", id="linked-at"),
        pytest.param("card_ref", None, id="ref-null"),
    ],
)
def test_the_table_checks_refuse_bad_values(tmp_path: Path, column: str, value: object) -> None:
    row = {
        "worktree_id": _id(1),
        "vault_id": VAULT,
        "card_ref": "kanban/Fix login loop.md",
        "card_key": "b" * 64,
        "linked_at": _STAMP,
    }
    insert = f"INSERT INTO worktree_cards ({','.join(row)}) VALUES ({','.join('?' * len(row))})"
    with AppState(tmp_path / "state.json", Prefs()).store._connection(write=True) as connection:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(insert, tuple({**row, column: value}.values()))
        connection.execute(insert, tuple({**row, "card_ref": "k" * 200}.values()))
        assert connection.execute("SELECT count(*) FROM worktree_cards").fetchone() == (1,)


def test_insert_worktree_writes_the_row_and_its_link_together(tmp_path: Path) -> None:
    store = _store(tmp_path)
    created = "2026-12-04T01:02:03.000Z"
    store.insert_worktree(
        {**_worktree(1, "creating"), "created_at": created},
        limit=8,
        detail=_named("fix-login"),
        card=_card(),
    )
    store.insert_worktree(_worktree(2, "creating"), limit=8, detail=_named("docs"))
    store.insert_worktree(_worktree(3, "creating"), limit=8, card=_card("kanban/Other.md"))
    assert _links(store) == [
        (_id(1), VAULT, "kanban/Fix login loop.md", "b" * 64, created),
        (_id(3), VAULT, "kanban/Other.md", "b" * 64, _STAMP),
    ]
    assert store.worktree_cards([_id(3), _id(1), _id(2), _id(9), _id(1)]) == {
        _id(1): {"vault_id": VAULT, "card_ref": "kanban/Fix login loop.md", "card_key": "b" * 64},
        _id(3): {"vault_id": VAULT, "card_ref": "kanban/Other.md", "card_key": "b" * 64},
    }


def test_a_refused_insert_writes_neither_row_nor_link(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=2, detail=_named("fix"), card=_card())
    with pytest.raises(storage.StateError) as taken:
        store.insert_worktree(_worktree(2, "creating"), limit=2, detail=_named("fix"), card=_card())
    assert taken.value.code == "name_taken"
    store.insert_worktree(_worktree(3, "creating"), limit=2)
    with pytest.raises(storage.StateError) as full:
        store.insert_worktree(_worktree(4, "creating"), limit=2, card=_card())
    assert full.value.code == "capacity"
    assert sorted(_worktree_ids(store)) == [_id(1), _id(3)]
    assert [link[0] for link in _links(store)] == [_id(1)]


@pytest.mark.parametrize(
    "card",
    [
        pytest.param({"vault_id": VAULT, "card_ref": "kanban/A.md"}, id="missing-key"),
        pytest.param({**_card(), "linked_at": _STAMP}, id="extra-key"),
        pytest.param(_card(card_ref=7), id="ref-integer"),
        pytest.param(_card(vault_id=None), id="vault-null"),
        pytest.param(_card(card_key="B" * 64), id="key-upper"),
        pytest.param(_card(card_ref="k" * 201), id="ref-long"),
        pytest.param(_card(vault_id="short"), id="vault-short"),
        pytest.param("kanban/A.md", id="not-a-dict"),
    ],
)
def test_a_bad_card_shape_is_invalid_input_and_writes_nothing(tmp_path: Path, card: Any) -> None:
    store = _store(tmp_path)
    with pytest.raises(storage.StateError) as failure:
        store.insert_worktree(_worktree(1, "creating"), limit=8, card=card)
    assert failure.value.code == "invalid_input"
    assert _worktree_ids(store) == []
    assert _links(store) == []


def test_delete_worktree_drops_its_link_and_a_removed_row_keeps_it(tmp_path: Path) -> None:
    store = _store(tmp_path)
    for number in (1, 2, 3):
        store.insert_worktree(
            _worktree(number, "creating"), limit=8, card=_card(f"kanban/{number}.md")
        )
    store.delete_worktree(_id(1), expected_state="creating")  # a failed create's discard
    store.update_worktree_state(_id(2), "creating", "removed", _STAMP)
    store.update_worktree_state(_id(3), "creating", "removed", _STAMP)
    store.delete_worktree(_id(3), expected_state="removed")  # a finished removal
    # A missed delete leaves the link as it was.
    with pytest.raises(storage.StateError):
        store.delete_worktree(_id(2), expected_state="creating")
    assert [link[0] for link in _links(store)] == [_id(2)]  # history, while its row stays
    assert set(store.worktree_cards([_id(1), _id(2), _id(3)])) == {_id(2)}


def test_removing_a_workspace_drops_links_by_vault_and_by_its_trees(tmp_path: Path) -> None:
    store = _store(tmp_path)
    store.insert_worktree(_worktree(1, "creating"), limit=8, card=_card())
    store.insert_worktree(
        _worktree(2, "creating", OTHER), limit=8, card=_card(vault_id=OTHER_VAULT)
    )
    store.insert_worktree(_worktree(3, "creating", OTHER), limit=8, card=_card())
    store.update_worktree_state(_id(1), "creating", "removed", _STAMP)
    store.update_workspace(SID, lambda current, rows: None)  # the code folder of tree 1
    assert [link[0] for link in _links(store)] == [_id(2), _id(3)]
    store.update_workspace(VAULT, lambda current, rows: None)  # the vault of card 3
    assert [link[0] for link in _links(store)] == [_id(2)]
    # The worktree rows themselves stay, as before step 48.
    assert sorted(_worktree_ids(store)) == [_id(1), _id(2), _id(3)]


def test_worktree_cards_reads_one_statement_per_chunk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "ROOT_LOOKUP_CHUNK", 2)
    store = _store(tmp_path)
    for number in (1, 2, 3):
        store.insert_worktree(
            _worktree(number, "creating"), limit=8, card=_card(f"kanban/{number}.md")
        )
    statements: list[int] = []
    opened = store._connection

    @contextlib.contextmanager
    def counted(**kwargs: Any) -> Iterator[Any]:
        statements.append(1)
        with opened(**kwargs) as connection:
            yield connection

    monkeypatch.setattr(store, "_connection", counted)
    found = store.worktree_cards([_id(3), _id(1), _id(9), _id(2), _id(1)])
    assert sorted(found) == [_id(1), _id(2), _id(3)]
    assert found[_id(2)]["card_ref"] == "kanban/2.md"
    assert len(statements) == 2  # four distinct ids, two a statement
    statements.clear()
    assert store.worktree_cards([]) == {}
    assert statements == []
