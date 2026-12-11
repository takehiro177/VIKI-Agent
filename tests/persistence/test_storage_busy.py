"""Opening the store, and each statement after it, waits out another connection's lock off the
event loop, and only there.

T1 to T8 and T11 are single-threaded and deterministic: the blocking connection is released from
inside the recording connection's `execute`, at a counted statement, so they never sleep. T9 and
T10 cannot: SQLite's own busy handler does the waiting, so a real lock is held for a short real
time while the store waits in another thread.
"""

from __future__ import annotations

import contextlib
import itertools
import sqlite3
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from viki_agent import storage
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError

SID = "00000000-0000-4000-8000-000000000001"
# On the fake clock below a 3.5 s budget allows 4 attempts: the 4th failure reads 4.0.
WAIT_S, ATTEMPTS = 3.5, 4
# T9 and T10: the store's own wait is cut to 1 ms; a held lock outlasts it many times over and
# stays far inside the waiter's budget, HANG_GUARD_S, so a loaded machine cannot fail them.
HOLD_S, HANG_GUARD_S = 0.25, 30


@pytest.fixture
def state(tmp_path: Path) -> AppState:
    state = AppState(tmp_path / "state.json", Prefs())
    state.remember(SID, mode="plan")
    return state


@pytest.fixture
def blocker(state: AppState) -> Iterator[sqlite3.Connection]:
    """A second connection to the store; timeout 0, so it never waits for the store itself."""
    with contextlib.closing(
        sqlite3.connect(state.database_path, isolation_level=None, timeout=0)
    ) as connection:
        yield connection


def fast(monkeypatch: pytest.MonkeyPatch, wait_s: float) -> None:
    """SQLite waits 1 ms per attempt, and the store's clock moves one second per reading: the
    start reads 0 and the k-th failed attempt reads k, so the count of attempts is exact."""
    ticks = itertools.count()
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 0.001)
    monkeypatch.setattr(storage, "BUSY_WAIT_S", wait_s)
    monkeypatch.setattr(storage, "time", SimpleNamespace(monotonic=lambda: float(next(ticks))))


def record(
    monkeypatch: pytest.MonkeyPatch, before: Callable[[sqlite3.Connection, str], None]
) -> list[sqlite3.Connection]:
    """Route every later connection through a recording class: `before` sees each statement
    first; the returned list holds every connection made, in order."""
    made: list[sqlite3.Connection] = []
    original = sqlite3.connect

    class Recording(sqlite3.Connection):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            made.append(self)

        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            before(self, sql)
            return super().execute(sql, parameters)

    monkeypatch.setattr(sqlite3, "connect", lambda *a, **kw: original(*a, factory=Recording, **kw))
    return made


def closed(connection: sqlite3.Connection) -> bool:
    try:
        connection.cursor()
    except sqlite3.ProgrammingError:
        return True
    return False


def count_and_release(
    blocker: sqlite3.Connection, statement: str, release_at: int | None
) -> tuple[list[int], Callable[[sqlite3.Connection, str], None]]:
    """Count `statement`; just before its `release_at`-th run, roll back the blocker's lock."""
    seen = [0]

    def before(_: sqlite3.Connection, sql: str) -> None:
        if sql == statement:
            seen[0] += 1
            if seen[0] == release_at:
                blocker.execute("ROLLBACK")

    return seen, before


def test_t1_write_waits_out_a_held_reservation(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    fast(monkeypatch, WAIT_S)
    blocker.execute("BEGIN IMMEDIATE")
    begins, before = count_and_release(blocker, "BEGIN IMMEDIATE", release_at=3)
    record(monkeypatch, before)
    state.remember(SID, effort="max")
    assert begins == [3]
    assert state.prefs(SID) == Prefs(mode="plan", effort="max")


def test_t2_busy_after_the_whole_budget_with_every_connection_closed(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    fast(monkeypatch, WAIT_S)
    blocker.execute("BEGIN IMMEDIATE")
    left_open: list[int] = []

    def before(connection: sqlite3.Connection, sql: str) -> None:
        if sql == "BEGIN IMMEDIATE":
            # Every connection of an earlier attempt is closed before this one reserves.
            left_open.append(sum(not closed(c) for c in made if c is not connection))

    made = record(monkeypatch, before)
    with pytest.raises(StateError) as failure:
        state.remember(SID, effort="max")
    assert failure.value.code == "busy"
    assert left_open == [0] * ATTEMPTS
    assert len(made) == 2 * ATTEMPTS  # each write attempt: a read-only check, then read-write
    assert all(closed(connection) for connection in made)
    blocker.execute("ROLLBACK")
    assert state.prefs(SID) == Prefs(mode="plan")


def test_t3_read_waits_out_a_committing_writer(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    fast(monkeypatch, WAIT_S)
    blocker.execute("BEGIN EXCLUSIVE")  # what a commit holds for its fsyncs
    # The first statement on a fresh connection takes the shared lock the writer excludes.
    reads, before = count_and_release(blocker, "PRAGMA application_id", release_at=3)
    record(monkeypatch, before)
    assert state.prefs(SID) == Prefs(mode="plan")
    assert reads == [3]


async def test_t4_on_the_event_loop_a_call_tries_once(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    fast(monkeypatch, WAIT_S)
    blocker.execute("BEGIN IMMEDIATE")
    begins, before = count_and_release(blocker, "BEGIN IMMEDIATE", release_at=None)
    record(monkeypatch, before)
    with pytest.raises(StateError) as failure:
        state.remember(SID, effort="max")  # on purpose straight on the loop's thread
    assert failure.value.code == "busy"
    assert begins == [1]


def test_t5_the_body_runs_once_after_a_retried_opening(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    fast(monkeypatch, WAIT_S)
    blocker.execute("BEGIN IMMEDIATE")
    begins, before = count_and_release(blocker, "BEGIN IMMEDIATE", release_at=3)
    record(monkeypatch, before)
    runs = 0
    with (
        pytest.raises(StateError) as failure,
        state.store._connection(write=True) as connection,
    ):
        runs += 1
        connection.execute("UPDATE sessions SET effort='max' WHERE session_id=?", (SID,))
        # A busy error inside the body is the caller's outcome, never a reason to reopen.
        blocker.execute("BEGIN IMMEDIATE")
    assert failure.value.code == "busy"
    assert (runs, begins) == (1, [3])
    assert state.prefs(SID) == Prefs(mode="plan")


def test_t6_no_wait_budget_is_one_attempt(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    # On the real clock: the rollback setting is today's single attempt.
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 0.001)
    monkeypatch.setattr(storage, "BUSY_WAIT_S", 0)
    blocker.execute("BEGIN IMMEDIATE")
    begins, before = count_and_release(blocker, "BEGIN IMMEDIATE", release_at=None)
    record(monkeypatch, before)
    with pytest.raises(StateError) as failure:
        state.remember(SID, effort="max")
    assert failure.value.code == "busy"
    assert begins == [1]


def test_t8_validation_reads_one_snapshot(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A schema change committed between the check's reads must not pair one version's number
    with another's schema: a waiter retrying through a migration would answer `incompatible`."""
    landed: list[bool] = []

    def before(_: sqlite3.Connection, sql: str) -> None:
        if sql == "PRAGMA user_version" and not landed:
            blocker.execute("BEGIN IMMEDIATE")
            blocker.execute("CREATE TABLE landed_mid_check (x)")
            try:
                blocker.execute("COMMIT")
                landed.append(True)
            except sqlite3.OperationalError:  # the check's snapshot holds its shared lock
                blocker.execute("ROLLBACK")
                landed.append(False)

    record(monkeypatch, before)
    assert state.prefs(SID) == Prefs(mode="plan")
    assert landed == [False]


def test_t7_an_error_other_than_busy_is_not_retried(
    state: AppState, monkeypatch: pytest.MonkeyPatch
) -> None:
    fast(monkeypatch, WAIT_S)
    tries = [0]

    def before(_: sqlite3.Connection, sql: str) -> None:
        if sql == "PRAGMA synchronous=FULL":
            tries[0] += 1
            raise sqlite3.OperationalError("synthetic disk fault")

    record(monkeypatch, before)
    with pytest.raises(StateError) as failure:
        state.remember(SID, effort="max")
    assert failure.value.code == "unavailable"
    assert tries == [1]


def test_t9_a_read_in_a_thread_waits_out_a_commit_in_its_body(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 0.001)
    monkeypatch.setattr(storage, "BUSY_WAIT_S", HANG_GUARD_S)
    body = "SELECT mode FROM sessions WHERE session_id=?"
    reached, locked = threading.Event(), threading.Event()

    def before(_: sqlite3.Connection, sql: str) -> None:
        if sql == body:  # The opening is done: lock the store before its first body statement.
            reached.set()
            assert locked.wait(HANG_GUARD_S)

    record(monkeypatch, before)

    def read() -> Any:
        with state.store._connection() as connection:
            return connection.execute(body, (SID,)).fetchone()

    with ThreadPoolExecutor(1) as pool:
        result = pool.submit(read)
        assert reached.wait(HANG_GUARD_S)
        blocker.execute("BEGIN EXCLUSIVE")  # what a commit holds for its fsyncs
        locked.set()
        # The hold is real OS state, a file lock the read meets, not a sleep for timing: the read
        # passes only if SQLite's busy handler waits on its connection longer than BUSY_TIMEOUT_S.
        time.sleep(HOLD_S)
        blocker.execute("ROLLBACK")
        assert result.result(HANG_GUARD_S) == ("plan",)


def test_t10_a_commit_in_a_thread_waits_out_a_reader_that_keeps_its_read_open(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 0.001)
    monkeypatch.setattr(storage, "BUSY_WAIT_S", HANG_GUARD_S)
    blocker.execute("BEGIN")
    blocker.execute("SELECT count(*) FROM sessions").fetchone()  # a shared lock until ROLLBACK
    committing = threading.Event()

    def before(_: sqlite3.Connection, sql: str) -> None:
        if sql == "COMMIT":
            committing.set()

    record(monkeypatch, before)
    with ThreadPoolExecutor(1) as pool:
        result = pool.submit(state.remember, SID, effort="max")
        assert committing.wait(HANG_GUARD_S)
        # The hold is real OS state, a shared lock the commit meets, not a sleep for timing: the
        # write passes only if SQLite's busy handler waits at COMMIT longer than BUSY_TIMEOUT_S.
        time.sleep(HOLD_S)
        blocker.execute("ROLLBACK")
        result.result(HANG_GUARD_S)
    assert state.prefs(SID) == Prefs(mode="plan", effort="max")


def body_gives_up_after_the_connection_timeout(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 0.001)
    body = "SELECT mode FROM sessions WHERE session_id=?"
    sent: list[str] = []

    def before(_: sqlite3.Connection, sql: str) -> None:
        sent.append(sql)
        if sql == body:
            blocker.execute("BEGIN EXCLUSIVE")

    record(monkeypatch, before)
    with pytest.raises(StateError) as failure, state.store._connection() as connection:
        connection.execute(body, (SID,))
    assert failure.value.code == "busy"
    assert [sql for sql in sent if "busy_timeout" in sql] == []
    blocker.execute("ROLLBACK")


async def test_t11_on_the_event_loop_a_body_statement_keeps_the_short_wait(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    body_gives_up_after_the_connection_timeout(state, blocker, monkeypatch)  # on the loop's thread


def test_t11_no_wait_budget_keeps_the_short_wait_in_the_body(
    state: AppState, blocker: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage, "BUSY_WAIT_S", 0)
    body_gives_up_after_the_connection_timeout(state, blocker, monkeypatch)


def test_t12_the_budget_lengthens_a_statements_wait_and_never_shortens_it(
    state: AppState, monkeypatch: pytest.MonkeyPatch
) -> None:
    body = "SELECT mode FROM sessions WHERE session_id=?"
    sent: list[str] = []

    def before(_: sqlite3.Connection, sql: str) -> None:
        sent.append(sql)

    record(monkeypatch, before)

    def read() -> None:
        with state.store._connection() as connection:
            connection.execute(body, (SID,)).fetchone()

    monkeypatch.setattr(storage, "BUSY_WAIT_S", 1.0)
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 0.001)
    read()
    assert [sql for sql in sent if "busy_timeout" in sql] == ["PRAGMA busy_timeout=1000"]
    assert sent.index("PRAGMA busy_timeout=1000") < sent.index(body)
    # Some tests raise the connect timeout far above the budget to ride out a slow disk; the
    # budget must not cut that back to a second.
    sent.clear()
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", 30)
    read()
    assert [sql for sql in sent if "busy_timeout" in sql] == []
