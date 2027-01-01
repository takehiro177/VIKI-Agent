"""A real interrupted SQLite transaction, using synthetic files and a windowless helper."""

from __future__ import annotations

import contextlib
import shutil
import sqlite3
import sys
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_commands_legacy import CID, GEN, OWNER, SID, STAMP, _v5_store
from tests.persistence.test_storage import (
    _after_step_46,
    _after_step_48,
    _after_step_49,
    _after_steps_50_to_60,
    _backup_versions,
    _downgrade_bot_code,
)
from tests.persistence.test_storage_bot_code import _id, _legacy_rows, version_39
from viki_agent import protection, storage, winproc
from viki_agent.conversations.commands import CommandError, CommandInput, CommandService
from viki_agent.conversations.drafts import DraftService, draft_scope
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError


def _posix_key_input() -> str | None:
    """The parent's key, hex-encoded on one line, for a child that seals or unseals.

    None on Windows: DPAPI needs no key, and `winproc.run` then leaves the child's stdin at
    the null device. On POSIX the child installs this key before any store work, since its
    own process gets no key source (only the pytest process does, via a fixture).
    """
    if sys.platform == "win32":
        return None
    return protection._key().hex() + "\n"


_CRASH = """
import os
import sqlite3
import sys
connection = sqlite3.connect(sys.argv[1], isolation_level=None)
connection.execute('PRAGMA cache_size=4')
connection.execute('BEGIN IMMEDIATE')
connection.execute("UPDATE sessions SET model=replace(model, 'x', 'y')")
os._exit(73)
"""

_MIGRATION_CRASH = """
import os
import sqlite3
import sys
sys.path.insert(0, sys.argv[2])
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore
checkpoint = sys.argv[3]
original_connect = sqlite3.connect
class Connection(sqlite3.Connection):
    def execute(self, sql, parameters=(), /):
        if (checkpoint == 'code_before_alter'
            and sql.startswith('ALTER TABLE session_profile_bindings ADD COLUMN')) or (
            checkpoint == 'code_before_commit' and sql == 'COMMIT'
        ):
            os._exit(73)
        if checkpoint == 'drop_v5' and sql == 'BEGIN IMMEDIATE':
            # Spill the rebuilt pages into the file, so only the journal can undo them.
            super().execute('PRAGMA cache_size=4')
        result = super().execute(sql, parameters)
        if (checkpoint == 'ddl' and sql.startswith('CREATE TABLE approvals')) or (
            checkpoint == 'p1_ddl' and sql.startswith('CREATE TABLE workspaces')
        ) or (
            checkpoint == 'drop_v5' and sql == 'DROP TABLE commands_v5'
        ) or (
            checkpoint == 'routine_ddl' and sql.startswith('CREATE TABLE routines ')
        ) or (
            checkpoint == 'receipt_ddl' and sql.startswith('CREATE TABLE routine_commands ')
        ) or (
            checkpoint == 'active_index_ddl'
            and sql.startswith('CREATE INDEX task_attempts_active ')
        ) or (
            checkpoint == 'code_alter'
            and sql.startswith('ALTER TABLE session_profile_bindings ADD COLUMN')
        ) or (
            checkpoint == 'code_routine'
            and sql.startswith("UPDATE session_profile_bindings SET launch_origin='routine'")
        ) or (
            checkpoint == 'code_interactive'
            and sql.startswith("UPDATE session_profile_bindings SET launch_origin='interactive'")
        ) or (
            checkpoint in ('bot_code_folders', 'bot_code_copies', 'bot_code_baselines')
            and sql.startswith('CREATE TABLE ' + checkpoint + ' ')
        ) or (
            checkpoint == 'code_index' and sql.startswith('CREATE UNIQUE INDEX bot_code_')
        ) or (
            checkpoint == 'commit' and sql == 'COMMIT'
        ):
            os._exit(73)
        return result
sqlite3.connect = lambda *a, **kw: original_connect(*a, factory=Connection, **kw)
original_backup = SessionStore._backup
def backup(self, version):
    original_backup(self, version)
    if checkpoint == 'backup':
        os._exit(73)
SessionStore._backup = backup
AppState(__import__('pathlib').Path(sys.argv[1]), Prefs())
os._exit(74)
"""

_DRAFT_CRASH = """
import os
import sqlite3
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
if sys.platform != 'win32':
    from viki_agent import protection
    key = bytes.fromhex(sys.stdin.readline().strip())
    protection.set_key_source(lambda: key)
from viki_agent.state import AppState, Prefs
from viki_agent.conversations.drafts import DraftService
state = AppState(Path(sys.argv[1]), Prefs())
service = DraftService(state, Path(sys.argv[1]).parent / 'vault')
original_connect = sqlite3.connect
class Connection(sqlite3.Connection):
    def execute(self, sql, parameters=(), /):
        if sql == 'BEGIN IMMEDIATE':
            super().execute('PRAGMA cache_size=4')
        result = super().execute(sql, parameters)
        if (sys.argv[3] == 'write' and sql.startswith('INSERT INTO drafts')) or (
            sys.argv[3] == 'commit' and sql == 'COMMIT'
        ):
            os._exit(73)
        return result
sqlite3.connect = lambda *a, **kw: original_connect(*a, factory=Connection, **kw)
service.save('new', 1, 'synthetic-next-draft-7fbe4b21' * 20000)
os._exit(74)
"""

_COMMAND_CRASH = """
import os
import sqlite3
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
if sys.platform != 'win32':
    from viki_agent import protection
    key = bytes.fromhex(sys.stdin.readline().strip())
    protection.set_key_source(lambda: key)
from viki_agent.state import AppState, Prefs
from viki_agent.conversations.commands import CommandInput, CommandService
state = AppState(Path(sys.argv[1]), Prefs())
service = CommandService(state, Path(sys.argv[1]).parent / 'vault', owner=sys.argv[3])
value = CommandInput(sys.argv[4], sys.argv[5], sys.argv[6], 1)
phase, boundary = sys.argv[7:9]
if phase != 'accept':
    service.accept(value, agent="claude")
if phase == 'finish':
    service.mark_dispatching(value.command_id)
original_connect = sqlite3.connect
class Connection(sqlite3.Connection):
    def execute(self, sql, parameters=(), /):
        if sql == 'BEGIN IMMEDIATE':
            super().execute('PRAGMA cache_size=4')
        result = super().execute(sql, parameters)
        mutation = sql.startswith('INSERT INTO commands') or sql.startswith('UPDATE commands')
        if (boundary == 'write' and mutation) or (boundary == 'commit' and sql == 'COMMIT'):
            os._exit(73)
        return result
sqlite3.connect = lambda *a, **kw: original_connect(*a, factory=Connection, **kw)
if phase == 'accept':
    service.accept(value, agent="claude")
elif phase == 'intent':
    service.mark_dispatching(value.command_id)
else:
    service.finish(value.command_id, 'unknown', 'native_unconfirmed')
os._exit(74)
"""


# One start of the app in a child process, killed at a named point: `spill` inside upgrade step
# `step` after SQLite wrote that step's pages to the file; the others inside a start's own
# recovery (`checked`: once the full check has started) and sweep, or inside an upgrade's backup
# copy.
_START_KILL = """
import os
import sqlite3
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
from viki_agent import storage
from viki_agent.state import AppState, Prefs
point, step = sys.argv[3], int(sys.argv[4])
store = storage.SessionStore
real_step = store._migrate_step
def _migrate_step(self, connection, version, *args, **options):
    if point == 'spill' and version == step:
        connection.execute('PRAGMA cache_size=1')
    real_step(self, connection, version, *args, **options)
    if point == 'spill' and version == step:
        connection.execute('CREATE TABLE spill_pad (x BLOB)')
        connection.execute('INSERT INTO spill_pad VALUES (zeroblob(400000))')
        os._exit(73)
store._migrate_step = _migrate_step
original_connect = sqlite3.connect
class Connection(sqlite3.Connection):
    def backup(self, target, **options):
        super().backup(target, **options)
        if point == 'backup_copied':
            os._exit(73)
    def execute(self, sql, parameters=(), /):
        result = super().execute(sql, parameters)
        if point == 'checked' and sql == 'PRAGMA integrity_check':
            os._exit(73)
        return result
sqlite3.connect = lambda *a, **kw: original_connect(*a, factory=Connection, **kw)
real_rename = storage.osfs.rename_no_replace
published = []
def rename(source, destination):
    aside = '.hot-journal-' in os.fspath(destination)
    if aside and point == 'copied':
        os._exit(73)
    real_rename(source, destination)
    if aside:
        published.append(destination)
        if (point, len(published)) in (('published_journal', 1), ('published', 2)):
            os._exit(73)
storage.osfs.rename_no_replace = rename
if point == 'rolled_back':
    real_roll_back = store._roll_back_hot_journal
    def roll_back(self):
        real_roll_back(self)
        os._exit(73)
    store._roll_back_hot_journal = roll_back
if point == 'swept_one':
    real_unlink = Path.unlink
    def unlink(self, missing_ok=False):
        stage = self.name.startswith('.viki-migration-') and self.exists()
        real_unlink(self, missing_ok=missing_ok)
        if stage:
            os._exit(73)
    Path.unlink = unlink
AppState(Path(sys.argv[1]), Prefs())
os._exit(74)
"""


def _killed_start(tmp_path: Path, point: str, step: int = 0) -> None:
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _START_KILL,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            point,
            str(step),
        ],
        # A migration can take several disk syncs before it reaches the requested crash.
        timeout=90,
        cwd=tmp_path,
    )
    assert result.returncode == 73, result.stderr


def _crashed_upgrade(tmp_path: Path, step: int) -> tuple[dict[str, list[Any]], bytes, bytes]:
    """A v39 store whose upgrade died inside step `step` after its pages reached the file:
    the rows before the upgrade, and the store's and its journal's bytes as the crash left them."""
    database = version_39(tmp_path)
    with contextlib.closing(sqlite3.connect(database)) as connection:
        before = _legacy_rows(connection)
    _killed_start(tmp_path, "spill", step)
    journal = Path(f"{database}-journal")
    assert journal.stat().st_size > 0
    return before, database.read_bytes(), journal.read_bytes()


def _upgraded_rows(before: dict[str, list[Any]]) -> dict[str, list[Any]]:
    return _after_steps_50_to_60(_after_step_49(_after_step_48(_after_step_46(before))))


def _aside_pairs(folder: Path) -> list[tuple[bytes, bytes | None]]:
    """Every store copy a start kept aside, with its journal copy (None when it has none)."""
    pairs: list[tuple[bytes, bytes | None]] = []
    for copy in sorted(folder.glob("app.sqlite3.hot-journal-*.sqlite3")):
        journal = Path(f"{copy}-journal")
        pairs.append((copy.read_bytes(), journal.read_bytes() if journal.exists() else None))
    return pairs


def _rolled_back_copy(folder: Path, store: bytes, journal: bytes) -> sqlite3.Connection:
    """Open a copy of a kept pair the way SQLite finds it: the store and its hot journal."""
    folder.mkdir()
    (folder / "app.sqlite3").write_bytes(store)
    (folder / "app.sqlite3-journal").write_bytes(journal)
    return sqlite3.connect((folder / "app.sqlite3").as_uri() + "?mode=rw", uri=True)


def _listing(folder: Path) -> dict[str, bytes]:
    return {path.name: path.read_bytes() for path in folder.iterdir() if path.is_file()}


@pytest.mark.parametrize("step", [39, 46, 54])
def test_an_upgrade_killed_after_its_pages_reached_the_file_finishes_on_the_next_start(
    tmp_path: Path, step: int
) -> None:
    before, store, journal = _crashed_upgrade(tmp_path, step)
    recovered = AppState(tmp_path / "state.json", Prefs())
    with recovered.store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (storage.SCHEMA_VERSION,)
        assert _legacy_rows(connection) == _upgraded_rows(before)
    assert not Path(f"{recovered.database_path}-journal").exists()
    assert not list(tmp_path.glob(".viki-migration-*"))
    # The killed run backed up v39; the next run starts at the killed step and backs that up.
    assert _backup_versions(tmp_path) == sorted([39, step])
    # The store and journal as the crash left them are kept aside, as a pair SQLite can open:
    # it rolls a copy of them back to the start of the killed step.
    assert _aside_pairs(tmp_path) == [(store, journal)]
    with contextlib.closing(_rolled_back_copy(tmp_path / "copy", store, journal)) as copy:
        assert copy.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert copy.execute("PRAGMA user_version").fetchone() == (step,)
    files = _listing(tmp_path)
    AppState(tmp_path / "state.json", Prefs())
    assert _listing(tmp_path) == files


@pytest.mark.parametrize("point", ["copied", "published_journal", "published", "rolled_back"])
def test_a_start_killed_while_it_rolls_back_a_hot_journal_finishes_next_time(
    tmp_path: Path, point: str
) -> None:
    before, store, journal = _crashed_upgrade(tmp_path, 46)
    _killed_start(tmp_path, point)
    recovered = AppState(tmp_path / "state.json", Prefs())
    with recovered.store._connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (storage.SCHEMA_VERSION,)
        assert _legacy_rows(connection) == _upgraded_rows(before)
    assert not Path(f"{recovered.database_path}-journal").exists()
    assert not list(tmp_path.glob(".viki-migration-*"))
    assert _backup_versions(tmp_path) == [39, 46]
    # A whole pair is kept, and every file kept aside is a whole copy, never part of one.
    pairs = _aside_pairs(tmp_path)
    assert (store, journal) in pairs
    assert all(copy == store and kept in (journal, None) for copy, kept in pairs)
    for kept in tmp_path.glob("app.sqlite3.hot-journal-*.sqlite3-journal"):
        assert kept.read_bytes() == journal


def test_a_backup_stage_left_by_a_killed_upgrade_is_swept_on_the_next_start(
    tmp_path: Path,
) -> None:
    database = version_39(tmp_path)
    _killed_start(tmp_path, "backup_copied")
    assert list(tmp_path.glob(".viki-migration-*.sqlite3"))
    assert not list(tmp_path.glob("app.sqlite3.v*-backup-*"))
    AppState(tmp_path / "state.json", Prefs())
    assert not list(tmp_path.glob(".viki-migration-*"))
    assert _backup_versions(tmp_path) == [39]
    with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as done:
        assert done.execute("PRAGMA user_version").fetchone() == (storage.SCHEMA_VERSION,)


def test_a_start_killed_while_it_sweeps_finishes_the_sweep_next_time(tmp_path: Path) -> None:
    AppState(tmp_path / "state.json", Prefs())
    stages = [
        tmp_path / name
        for name in (
            ".viki-migration-aaaa1111.sqlite3",
            ".viki-migration-aaaa1111.sqlite3-journal",
            ".viki-migration-bbbb2222.sqlite3",
        )
    ]
    for stage in stages:
        stage.write_bytes(b"synthetic stage")
    _killed_start(tmp_path, "swept_one")
    assert sum(stage.exists() for stage in stages) == len(stages) - 1
    AppState(tmp_path / "state.json", Prefs())
    assert not any(stage.exists() for stage in stages)


def _hot_journal(tmp_path: Path) -> Path:
    """A current store whose interrupted write left a hot journal, in the folder `tmp_path`."""
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        connection.executemany(
            "INSERT INTO sessions (session_id, mode, effort, model) VALUES (?, ?, ?, ?)",
            [(f"synthetic-{i}", "default", "high", "x" * 1024) for i in range(1000)],
        )
        connection.commit()
    # Forcing a real journal spill with a four-page cache can require many
    # disk syncs when several workers share a volume.
    result = winproc.run(
        [sys.executable, "-I", "-c", _CRASH, str(state.database_path)], cwd=tmp_path, timeout=90
    )
    assert result.returncode == 73, result.stderr
    assert Path(f"{state.database_path}-journal").stat().st_size > 0
    return state.database_path


@pytest.mark.parametrize(
    ("offset", "value"),
    [
        (68, b"ABCD"),  # another application's id
        (60, (storage.SCHEMA_VERSION + 1).to_bytes(4, "big")),  # a version this build lacks
        (18, b"\x02\x02"),  # a WAL store
    ],
)
def test_a_hot_journal_beside_a_store_whose_header_does_not_validate_is_left_untouched(
    tmp_path: Path, offset: int, value: bytes
) -> None:
    database = _hot_journal(tmp_path)
    with database.open("r+b") as header:
        header.seek(offset)
        header.write(value)
    before = _listing(tmp_path)
    with pytest.raises(StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "incompatible"
    assert _listing(tmp_path) == before


def test_the_rollback_checks_the_header_again_before_it_copies_anything(tmp_path: Path) -> None:
    database = _hot_journal(tmp_path)
    with database.open("r+b") as header:
        header.seek(68)
        header.write(b"ABCD")
    before = _listing(tmp_path)
    store = object.__new__(storage.SessionStore)
    store.path = database
    store._roll_back_hot_journal()
    assert _listing(tmp_path) == before


def test_a_journal_sqlite_did_not_write_is_left_alone(tmp_path: Path) -> None:
    state = AppState(tmp_path / "state.json", Prefs())
    Path(f"{state.database_path}-journal").write_bytes(b"synthetic, not a journal" * 64)
    before = _listing(tmp_path)
    with pytest.raises(StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "recovery_required"
    assert _listing(tmp_path) == before


def test_a_rollback_that_cannot_take_the_write_lock_changes_nothing_in_the_store(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _hot_journal(tmp_path)
    store, journal = database.read_bytes(), Path(f"{database}-journal").read_bytes()
    connect = sqlite3.connect

    class Busy(sqlite3.Connection):
        """A read-write connection that finds the store locked at its first statement."""

        def __init__(self, database: str, *args: Any, **kwargs: Any) -> None:
            super().__init__(database, *args, **kwargs)
            self.writer = "mode=rw" in str(database)

        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if self.writer:
                raise sqlite3.OperationalError("database is locked")
            return super().execute(sql, parameters)

    monkeypatch.setattr(
        storage.sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Busy, **kw)
    )
    with pytest.raises(StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "recovery_required"
    assert database.read_bytes() == store
    assert Path(f"{database}-journal").read_bytes() == journal
    # The copy taken before the attempt stays: it cannot be told apart from the only one.
    assert _aside_pairs(tmp_path) == [(store, journal)]


def test_a_copy_that_cannot_be_made_leaves_everything_as_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _hot_journal(tmp_path)
    before = _listing(tmp_path)

    def disk_full(_fd: int) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(storage.os, "fsync", disk_full)
    with pytest.raises(StateError) as failure:
        AppState(tmp_path / "state.json", Prefs())
    assert failure.value.code == "recovery_required"
    assert _listing(tmp_path) == before
    monkeypatch.undo()
    assert AppState(tmp_path / "state.json", Prefs()).ours("synthetic-0")
    assert len(_aside_pairs(database.parent)) == 1


@pytest.mark.parametrize("spilled", [False, True])
def test_a_live_writer_journal_is_never_copied_or_rolled_back(
    tmp_path: Path, spilled: bool
) -> None:
    state = AppState(tmp_path / "state.json", Prefs())
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        connection.executemany(
            "INSERT INTO sessions (session_id, mode, effort, model) VALUES (?, ?, ?, ?)",
            [(f"synthetic-{i}", "default", "high", "x" * 1024) for i in range(1000)],
        )
        connection.commit()
    with contextlib.closing(sqlite3.connect(state.database_path, isolation_level=None)) as writer:
        if spilled:
            writer.execute("PRAGMA cache_size=4")
        writer.execute("BEGIN IMMEDIATE")
        writer.execute("UPDATE sessions SET model=replace(model, 'x', 'y')")
        assert Path(f"{state.database_path}-journal").stat().st_size > 0
        before = _listing(tmp_path)
        if spilled:
            # The writer holds the file exclusively: the start waits its turn, as any start does.
            with pytest.raises(StateError) as failure:
                AppState(tmp_path / "state.json", Prefs())
            assert failure.value.code == "busy"
        else:
            reader = AppState(tmp_path / "state.json", Prefs())
            assert reader.prefs("synthetic-0").model == "x" * 1024
        assert _listing(tmp_path) == before
        writer.execute("ROLLBACK")
    assert not _aside_pairs(tmp_path)


def _older_copy_beside_a_later_journal(tmp_path: Path) -> tuple[bytes, bytes]:
    """A crash leaves a hot journal; an older copy of the same store is then put in place of
    `app.sqlite3` and the journal stays. Rows were re-keyed in between, so the journal holds
    pages the older copy never had. Returns the copy's bytes and the journal's."""
    state = AppState(tmp_path / "state.json", Prefs())
    sizes = (64, 512, 1024)
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        connection.executemany(
            "INSERT INTO sessions (session_id, mode, effort, model) VALUES (?, ?, ?, ?)",
            [(f"synthetic-{i:05}", "default", "high", "x" * sizes[i % 3]) for i in range(1000)],
        )
        connection.commit()
    older = state.database_path.read_bytes()
    with contextlib.closing(sqlite3.connect(state.database_path)) as connection:
        connection.execute(
            "UPDATE sessions SET session_id = session_id || '-r' WHERE rowid % 3 = 1"
        )
        connection.commit()
    result = winproc.run(
        [sys.executable, "-I", "-c", _CRASH, str(state.database_path)], cwd=tmp_path
    )
    assert result.returncode == 73, result.stderr
    journal = Path(f"{state.database_path}-journal").read_bytes()
    state.database_path.write_bytes(older)
    return older, journal


_LEFT_IN_PLACE = (
    "store: an interrupted write was left in place: its rollback failed a check on a copy"
)


def _start_answer(tmp_path: Path) -> str:
    """What one start of the app in `tmp_path` answers: `ok`, or the code it refuses with."""
    try:
        AppState(tmp_path / "state.json", Prefs())
    except StateError as exc:
        return exc.code
    return "ok"


def test_a_journal_that_would_damage_the_store_beside_it_is_refused_on_every_start(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    older, journal = _older_copy_beside_a_later_journal(tmp_path)
    # The shape this pins: SQLite plays the journal back, the quick check still passes, and a
    # full check finds a row the table has but its index does not.
    with contextlib.closing(_rolled_back_copy(tmp_path / "copy", older, journal)) as copy:
        copy.execute("BEGIN IMMEDIATE")
        copy.execute("ROLLBACK")
        assert copy.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
    with caplog.at_level("WARNING", logger="viki_agent.storage"):
        answers = [_start_answer(tmp_path), _start_answer(tmp_path)]
    assert answers == ["recovery_required", "recovery_required"]
    assert caplog.text.count(_LEFT_IN_PLACE) == 2
    assert str(tmp_path) not in caplog.text
    # The store and its journal stay exactly as they were; nothing is kept aside or staged.
    assert (tmp_path / "app.sqlite3").read_bytes() == older
    assert (tmp_path / "app.sqlite3-journal").read_bytes() == journal
    assert not _aside_pairs(tmp_path)
    assert not list(tmp_path.glob(".viki-migration-*"))


@pytest.mark.parametrize("kind", ["own", "foreign"])
def test_a_start_killed_while_it_checks_the_rollback_on_a_copy_leaves_the_store_as_it_was(
    tmp_path: Path, kind: str
) -> None:
    database = tmp_path / "app.sqlite3"
    if kind == "own":
        _hot_journal(tmp_path)
    else:
        _older_copy_beside_a_later_journal(tmp_path)
    journal = Path(f"{database}-journal")
    store, crashed = database.read_bytes(), journal.read_bytes()
    _killed_start(tmp_path, "checked")
    assert database.read_bytes() == store
    assert journal.read_bytes() == crashed
    assert not _aside_pairs(tmp_path)
    assert list(tmp_path.glob(".viki-migration-*"))  # the copy under check
    if kind == "own":
        assert _start_answer(tmp_path) == "ok"
        assert not journal.exists()
        assert _aside_pairs(tmp_path) == [(store, crashed)]
    else:
        assert _start_answer(tmp_path) == "recovery_required"
        assert database.read_bytes() == store
        assert journal.read_bytes() == crashed
        assert not _aside_pairs(tmp_path)
        # The sweep needs the write reservation, which a refused start cannot take: the first
        # start after the journal is moved away clears the copy.
        journal.rename(tmp_path / "moved-away-journal")
        assert _start_answer(tmp_path) == "ok"
    assert not list(tmp_path.glob(".viki-migration-*"))


def test_a_store_whose_own_journal_is_played_back_still_opens(tmp_path: Path) -> None:
    database = _hot_journal(tmp_path)
    store, journal = database.read_bytes(), Path(f"{database}-journal").read_bytes()
    state = AppState(tmp_path / "state.json", Prefs())
    with state.store._connection() as connection:
        assert connection.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert connection.execute("SELECT count(*) FROM sessions").fetchone() == (1000,)
    assert _aside_pairs(tmp_path) == [(store, journal)]


def test_only_a_start_that_rolled_a_journal_back_runs_the_full_integrity_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("hot", "plain", "header", "copy"):
        (tmp_path / name).mkdir()
    _hot_journal(tmp_path / "hot")
    _hot_journal(tmp_path / "copy")
    with _hot_journal(tmp_path / "header").open("r+b") as header:
        header.seek(68)
        header.write(b"ABCD")
    statements: list[str] = []
    connect = sqlite3.connect

    class Recording(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            statements.append(sql)
            return super().execute(sql, parameters)

    monkeypatch.setattr(
        storage.sqlite3, "connect", lambda *a, **kw: connect(*a, factory=Recording, **kw)
    )
    AppState(tmp_path / "plain" / "state.json", Prefs())
    AppState(tmp_path / "plain" / "state.json", Prefs())
    assert "PRAGMA quick_check" in statements
    # Refused rollbacks: a header this build does not accept, and a copy that cannot be made.
    with pytest.raises(StateError):
        AppState(tmp_path / "header" / "state.json", Prefs())

    def disk_full(_fd: int) -> None:
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as failing, pytest.raises(StateError):
        failing.setattr(storage.os, "fsync", disk_full)
        AppState(tmp_path / "copy" / "state.json", Prefs())
    assert "PRAGMA integrity_check" not in statements
    statements.clear()
    AppState(tmp_path / "hot" / "state.json", Prefs())
    assert statements.count("PRAGMA integrity_check") == 1


@pytest.mark.parametrize("step", [46, 54])
def test_an_older_backup_put_beside_the_journal_of_a_killed_upgrade_is_refused_on_every_start(
    tmp_path: Path, step: int
) -> None:
    _before, _store, journal = _crashed_upgrade(tmp_path, step)
    (backup,) = tmp_path.glob("app.sqlite3.v39-backup-*.sqlite3")
    saved = backup.read_bytes()
    shutil.copyfile(backup, tmp_path / "app.sqlite3")  # the journal stays beside it
    assert [_start_answer(tmp_path), _start_answer(tmp_path)] == ["recovery_required"] * 2
    assert (tmp_path / "app.sqlite3").read_bytes() == saved
    assert (tmp_path / "app.sqlite3-journal").read_bytes() == journal
    assert not _aside_pairs(tmp_path)
    assert not list(tmp_path.glob(".viki-migration-*"))
    assert backup.read_bytes() == saved
    assert len(list(tmp_path.glob("app.sqlite3.v39-backup-*.sqlite3"))) == 1


def _stopped_copy(tmp_path: Path) -> Path:
    recovery = tmp_path / "recovered"
    recovery.mkdir()
    for path in tmp_path.iterdir():
        if path.is_file():
            shutil.copyfile(path, recovery / path.name)
    # Recovery is deliberately on a copy; this is never a reset of the stopped source.
    with contextlib.closing(
        sqlite3.connect((recovery / "app.sqlite3").as_uri() + "?mode=rw", uri=True)
    ) as connection:
        assert connection.execute("PRAGMA quick_check").fetchall() == [("ok",)]
    return recovery


@pytest.mark.parametrize("version", [1, 2, 3])
@pytest.mark.parametrize("checkpoint", ["backup", "ddl", "commit"])
def test_schema_upgrade_survives_real_process_death(
    tmp_path: Path, checkpoint: str, version: int
) -> None:
    database = tmp_path / "app.sqlite3"
    with contextlib.closing(sqlite3.connect(database)) as connection:
        connection.execute(f"PRAGMA application_id={storage.APPLICATION_ID}")
        connection.execute(f"PRAGMA user_version={version}")
        connection.execute(storage._SESSION_SCHEMA_V6)
        if version >= 2:
            connection.execute(storage._DRAFT_SCHEMA)
        if version >= 3:
            connection.execute(storage._COMMAND_SCHEMA)
        connection.execute("INSERT INTO sessions VALUES ('original','plan','high','synthetic')")
        connection.commit()
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _MIGRATION_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            checkpoint,
        ],
        cwd=tmp_path,
    )
    assert result.returncode == 73, result.stderr
    backups = list(tmp_path.glob(f"app.sqlite3.v{version}-backup-*.sqlite3"))
    assert len(backups) == 1
    with contextlib.closing(sqlite3.connect(backups[0].as_uri() + "?mode=ro", uri=True)) as backup:
        assert backup.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert backup.execute("PRAGMA user_version").fetchone() == (version,)
        assert backup.execute("SELECT model FROM sessions").fetchone() == ("synthetic",)
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    recovery = _stopped_copy(tmp_path)
    state = AppState(recovery / "state.json", Prefs())
    assert state.prefs("original") == Prefs(mode="plan", effort="high", model="synthetic")
    with contextlib.closing(sqlite3.connect(state.database_path)) as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone() == (storage.SCHEMA_VERSION,)
        assert upgraded.execute("SELECT count(*) FROM drafts").fetchone() == (0,)
        assert upgraded.execute("SELECT count(*) FROM approvals").fetchone() == (0,)
    assert all(path.read_bytes() == contents for path, contents in source.items())


@pytest.mark.parametrize("checkpoint", ["backup", "p1_ddl", "commit"])
def test_process_death_around_the_schema_5_ddl_commit(tmp_path: Path, checkpoint: str) -> None:
    """A stopped v5 upgrade leaves the validated v4 store and its backup, or a valid v5 store."""
    database = tmp_path / "app.sqlite3"
    with contextlib.closing(sqlite3.connect(database)) as connection:
        connection.execute(f"PRAGMA application_id={storage.APPLICATION_ID}")
        connection.execute("PRAGMA user_version=4")
        for ddl in (
            storage._SESSION_SCHEMA_V6,
            storage._DRAFT_SCHEMA,
            storage._COMMAND_SCHEMA,
            storage._APPROVAL_SCHEMA,
        ):
            connection.execute(ddl)
        connection.execute("INSERT INTO sessions VALUES ('original','plan','high','synthetic')")
        connection.commit()
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _MIGRATION_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            checkpoint,
        ],
        cwd=tmp_path,
    )
    assert result.returncode == 73, result.stderr
    (backup,) = tmp_path.glob("app.sqlite3.v4-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)) as saved:
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert saved.execute("PRAGMA user_version").fetchone() == (4,)
        assert saved.execute("SELECT model FROM sessions").fetchone() == ("synthetic",)
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as stopped:
        version = stopped.execute("PRAGMA user_version").fetchone()[0]
        objects = stopped.execute(
            "SELECT count(*) FROM sqlite_schema WHERE name IN "
            "('legacy_binding','setting_commands','settings','workspaces','workspaces_active')"
        ).fetchone()[0]
        assert stopped.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        # The stopped store is never half-migrated: a v4 with no schema-5 object, or a whole v5.
        assert (version, objects) in ((4, 0), (5, 5))
    recovery = _stopped_copy(tmp_path)
    state = AppState(recovery / "state.json", Prefs())
    assert state.prefs("original") == Prefs(mode="plan", effort="high", model="synthetic")
    with contextlib.closing(sqlite3.connect(state.database_path)) as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone() == (storage.SCHEMA_VERSION,)
        for table in ("workspaces", "settings", "setting_commands", "legacy_binding"):
            assert upgraded.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)
    assert all(path.read_bytes() == contents for path, contents in source.items())


@pytest.mark.parametrize(
    "checkpoint", ["backup", "routine_ddl", "receipt_ddl", "active_index_ddl", "commit"]
)
def test_process_death_around_the_schema_8_ddl_commit(tmp_path: Path, checkpoint: str) -> None:
    """A stopped routine upgrade leaves the validated v7 store and its backup, or a valid v8."""
    database = AppState(tmp_path / "state.json", Prefs()).database_path
    with contextlib.closing(sqlite3.connect(database)) as connection:
        _downgrade_bot_code(connection)
        for table in (
            *storage.DECISION_PROPOSAL_SCHEMAS,
            *storage.MESSAGING_SCHEMAS,
            *storage.BOT_SCHEMAS,
            *storage.BOT_MEMORY_SCHEMAS,
            *storage.BOT_THREAD_SCHEMAS,
            *storage.ROUTINE_SCHEMAS,
            *storage.BOOKMARK_SCHEMAS,
            *storage.DECISION_SCHEMAS,
            *storage.OPERATION_SCHEMAS,
            *storage.MEMORY_SCHEMAS,
            *storage.ROOT_SCHEMAS,
            *storage.CHECK_SCHEMAS,
            *storage.SKILL_SCHEMAS,
            *storage.TASK_SCHEMAS,
            *storage.DECISION_LOOP_SCHEMAS,
        ):
            connection.execute(f"DROP TABLE {table}")
        for table, ddl in (
            ("drafts", storage._DRAFT_SCHEMA_V6),
            ("commands", storage._COMMAND_SCHEMA_V6),
            ("queued_turns", storage._QUEUED_TURN_SCHEMA),
            ("vault_publications", storage.SCHEMAS_BEFORE_13["vault_publications"]),
            ("workspaces", storage._WORKSPACE_SCHEMA),
            ("session_metadata", storage._SESSION_METADATA_SCHEMA_V20),
        ):  # empty tables: pre-10, pre-13 and pre-14 DDL, as test_storage's downgrade helpers
            connection.execute(f"DROP TABLE {table}")
            connection.execute(ddl)
        connection.execute(storage._WORKSPACE_ACTIVE_INDEX)  # dropped with workspaces
        connection.execute("PRAGMA user_version=7")
        connection.execute(
            "INSERT INTO sessions VALUES ('original','plan','high','synthetic','app')"
        )
        connection.commit()
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _MIGRATION_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            checkpoint,
        ],
        cwd=tmp_path,
    )
    assert result.returncode == 73, result.stderr
    (backup,) = tmp_path.glob("app.sqlite3.v7-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)) as saved:
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert saved.execute("PRAGMA user_version").fetchone() == (7,)
        assert saved.execute("SELECT model FROM sessions").fetchone() == ("synthetic",)
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    routine_tables = ",".join(f"'{name}'" for name in storage.ROUTINE_SCHEMAS)
    with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as stopped:
        version = stopped.execute("PRAGMA user_version").fetchone()[0]
        tables = stopped.execute(
            f"SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ({routine_tables})"
        ).fetchone()[0]
        assert stopped.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        indexes = stopped.execute(
            "SELECT count(*) FROM sqlite_schema WHERE type='index' AND name='task_attempts_active'"
        ).fetchone()[0]
        # A v7 has neither routine tables nor index; a v8 has all six objects.
        assert (version, tables, indexes) in ((7, 0, 0), (8, 5, 1))
    recovery = _stopped_copy(tmp_path)
    state = AppState(recovery / "state.json", Prefs())
    assert state.prefs("original") == Prefs(mode="plan", effort="high", model="synthetic")
    with contextlib.closing(sqlite3.connect(state.database_path)) as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone() == (storage.SCHEMA_VERSION,)
        for table in storage.ROUTINE_SCHEMAS:
            assert upgraded.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)
        assert upgraded.execute(
            "SELECT sql FROM sqlite_schema WHERE name='task_attempts_active'"
        ).fetchone() == (storage.TASK_ATTEMPTS_ACTIVE_INDEX,)
    assert all(path.read_bytes() == contents for path, contents in source.items())


@pytest.mark.parametrize(
    "checkpoint",
    [
        "backup",
        "code_before_alter",
        "code_alter",
        "code_routine",
        "code_interactive",
        "bot_code_folders",
        "bot_code_copies",
        "bot_code_baselines",
        "code_index",
        "code_before_commit",
        "commit",
    ],
)
def test_v40_migration_survives_real_process_death(tmp_path: Path, checkpoint: str) -> None:
    database = version_39(tmp_path)
    with contextlib.closing(sqlite3.connect(database)) as connection:
        before = _legacy_rows(connection)
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _MIGRATION_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            checkpoint,
        ],
        cwd=tmp_path,
    )
    assert result.returncode == 73, result.stderr
    (backup,) = tmp_path.glob("app.sqlite3.v39-backup-*.sqlite3")
    with contextlib.closing(sqlite3.connect(backup)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (39,)
        assert _legacy_rows(connection) == before
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    recovery = _stopped_copy(tmp_path)
    with contextlib.closing(sqlite3.connect(recovery / "app.sqlite3")) as connection:
        version = 40 if checkpoint == "commit" else 39
        assert connection.execute("PRAGMA user_version").fetchone() == (version,)
        verifier = object.__new__(storage.SessionStore)
        verifier._validate(connection, (version,))
        assert _legacy_rows(connection) == before
        columns = [
            row[1] for row in connection.execute("PRAGMA table_info(session_profile_bindings)")
        ]
        assert ("launch_origin" in columns) == (version == 40)
    recovered = AppState(recovery / "state.json", Prefs())
    with recovered.store._connection() as connection:
        assert _legacy_rows(connection) == _after_steps_50_to_60(
            _after_step_49(_after_step_48(_after_step_46(before)))
        )
        assert connection.execute(
            "SELECT launch_origin FROM session_profile_bindings WHERE session_id=?", (_id(1),)
        ).fetchone() == ("interactive",)
    assert all(path.read_bytes() == contents for path, contents in source.items())


@pytest.mark.parametrize("checkpoint", ["drop_v5", "commit"])
def test_process_death_in_the_schema_6_rebuild_keeps_both_v5_rows_decodable(
    tmp_path: Path, checkpoint: str
) -> None:
    """The 5->6 step rebuilds drafts and commands. Dying inside it (after the pages reached the
    file) or at its COMMIT leaves one validated v5 backup and loses neither encrypted row."""
    vault = tmp_path / "vault"
    vault.mkdir()
    scope = draft_scope(vault)
    value = CommandInput(CID, SID, GEN, 1)
    submitted, unsent = "synthetic-v5-command-6c1d", "synthetic-v5-draft-94be"
    database = tmp_path / "app.sqlite3"
    _v5_store(database, scope, value, submitted)
    draft_context = f"VIKI draft v1\0{scope}\0{SID}\0{value.draft_revision}".encode("ascii")
    draft_cipher = protection.protect(unsent.encode("utf-8"), context=draft_context)
    with contextlib.closing(sqlite3.connect(database)) as connection:
        connection.execute(
            "INSERT INTO drafts VALUES (?,?,1,?,?,?)",
            (scope, SID, draft_cipher, len(unsent.encode("utf-8")), STAMP),
        )
        connection.commit()
        (command_cipher,) = connection.execute("SELECT body FROM commands").fetchone()
    pre_migration = database.read_bytes()
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _MIGRATION_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            checkpoint,
        ],
        cwd=tmp_path,
    )
    assert result.returncode == 73, result.stderr
    (backup,) = tmp_path.glob("app.sqlite3.v5-backup-*.sqlite3")
    assert not list(tmp_path.glob("app.sqlite3.v6-backup-*.sqlite3"))
    with contextlib.closing(sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)) as saved:
        assert saved.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert saved.execute("PRAGMA user_version").fetchone() == (5,)
        assert saved.execute("SELECT body FROM drafts").fetchone() == (draft_cipher,)
        assert saved.execute("SELECT body FROM commands").fetchone() == (command_cipher,)
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    if checkpoint == "drop_v5":
        # The half-rebuilt pages are in the file; only the journal can undo them.
        assert database.read_bytes() != pre_migration
    recovery = _stopped_copy(tmp_path)
    if checkpoint == "drop_v5":
        assert (recovery / "app.sqlite3").read_bytes() == pre_migration
    with contextlib.closing(
        sqlite3.connect((recovery / "app.sqlite3").as_uri() + "?mode=ro", uri=True)
    ) as stopped:
        # Never half-migrated: the whole v5 store, or the whole committed v6 step.
        assert stopped.execute("PRAGMA user_version").fetchone() == (
            (5,) if checkpoint == "drop_v5" else (6,)
        )
    recovered = AppState(recovery / "state.json", Prefs())
    assert DraftService(recovered, vault).get(SID).text == unsent
    assert CommandService(recovered, vault, owner=OWNER).get(CID).text == submitted
    assert all(path.read_bytes() == contents for path, contents in source.items())
    # The stopped store itself finishes on its next start; a hot journal is rolled back there,
    # with the store and journal as the crash left them kept aside.
    in_place = AppState(tmp_path / "state.json", Prefs())
    assert DraftService(in_place, vault).get(SID).text == unsent
    assert CommandService(in_place, vault, owner=OWNER).get(CID).text == submitted
    if checkpoint == "drop_v5":
        assert _aside_pairs(tmp_path) == [
            (source[database], source[tmp_path / "app.sqlite3-journal"])
        ]
    else:
        assert not _aside_pairs(tmp_path)


@pytest.mark.parametrize("checkpoint", ["write", "commit"])
def test_encrypted_draft_commit_boundary_survives_process_death(
    tmp_path: Path,
    checkpoint: str,
) -> None:
    state = AppState(tmp_path / "state.json", Prefs())
    vault = tmp_path / "vault"
    original = "synthetic-old-draft-aa8279e3"
    DraftService(state, vault).save("new", 0, original)
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _DRAFT_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            checkpoint,
        ],
        cwd=tmp_path,
        input=_posix_key_input(),
    )
    assert result.returncode == 73, result.stderr
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    for contents in source.values():
        assert original.encode() not in contents
        assert b"synthetic-next-draft-7fbe4b21" not in contents
    recovery = _stopped_copy(tmp_path)
    # Keep the original logical vault scope even when app-owned state is recovered elsewhere.
    recovered = DraftService(AppState(recovery / "state.json", Prefs()), vault).get("new")
    assert recovered.revision == (2 if checkpoint == "commit" else 1)
    assert recovered.text == (
        "synthetic-next-draft-7fbe4b21" * 20000 if checkpoint == "commit" else original
    )
    assert all(path.read_bytes() == contents for path, contents in source.items())


def test_an_interrupted_write_is_rolled_back_at_the_next_start_with_a_copy_kept_aside(
    tmp_path: Path,
) -> None:
    legacy = tmp_path / "state.json"
    legacy.write_text('{"version": 1, "sessions": {}}', encoding="utf-8")
    original = legacy.read_bytes()
    # A small SQLite cache forces uncommitted pages to disk. This tests OS process death,
    # not an injected Python exception or a provider process. No test sleeps or live data.
    database = _hot_journal(tmp_path)
    journal = Path(f"{database}-journal")
    store, journaled = database.read_bytes(), journal.read_bytes()
    recovered = AppState(legacy, Prefs())
    assert recovered.prefs("synthetic-0").model == "x" * 1024
    with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as done:
        assert done.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        assert done.execute(
            "SELECT count(*) FROM sessions WHERE model=?", ("x" * 1024,)
        ).fetchone() == (1000,)
    assert not journal.exists()
    assert legacy.read_bytes() == original
    assert _aside_pairs(tmp_path) == [(store, journaled)]
    with contextlib.closing(_rolled_back_copy(tmp_path / "copy", store, journaled)) as copy:
        assert copy.execute(
            "SELECT count(*) FROM sessions WHERE model=?", ("x" * 1024,)
        ).fetchone() == (1000,)
    files = _listing(tmp_path)
    AppState(legacy, Prefs())
    assert _listing(tmp_path) == files


@pytest.mark.parametrize("phase", ["accept", "intent", "finish"])
@pytest.mark.parametrize("boundary", ["write", "commit"])
def test_command_acceptance_and_intent_survive_real_process_death(
    tmp_path: Path, phase: str, boundary: str
) -> None:
    owner, cid, sid, generation, next_owner = (
        f"00000000-0000-4000-8000-{i:012d}" for i in range(1, 6)
    )
    state = AppState(tmp_path / "state.json", Prefs())
    vault = tmp_path / "vault"
    text = "synthetic-immutable-submission-519cb935" * 20000
    DraftService(state, vault).save(sid, 0, text)
    result = winproc.run(
        [
            sys.executable,
            "-I",
            "-c",
            _COMMAND_CRASH,
            str(tmp_path / "state.json"),
            str(Path(storage.__file__).parents[1]),
            owner,
            cid,
            sid,
            generation,
            phase,
            boundary,
        ],
        cwd=tmp_path,
        input=_posix_key_input(),
    )
    assert result.returncode == 73, result.stderr
    source = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    assert all(b"synthetic-immutable-submission-519cb935" not in data for data in source.values())
    recovery = _stopped_copy(tmp_path)
    recovered = AppState(recovery / "state.json", Prefs())
    service = CommandService(recovered, vault, owner=next_owner)
    if phase == "accept" and boundary == "write":
        with pytest.raises(CommandError) as failure:
            service.get(cid)
        assert failure.value.code == "not_found"
    else:
        command = service.get(cid)
        assert command.state == "unknown" and command.text == text
        assert service.accept(CommandInput(cid, sid, generation, 1), agent="claude") == (
            command,
            False,
        )
        durable = (
            "unknown"
            if phase == "finish" and boundary == "commit"
            else "dispatching"
            if phase == "finish" or (phase == "intent" and boundary == "commit")
            else "accepted"
        )
        with contextlib.closing(sqlite3.connect(recovered.database_path)) as connection:
            assert connection.execute("SELECT state FROM commands").fetchone() == (durable,)
    assert DraftService(recovered, vault).get(sid).text == text
    assert all(path.read_bytes() == data for path, data in source.items())
